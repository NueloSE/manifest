// npm run setup: makes everything the demo needs on Stellar testnet and
// writes the keys to apps/web/.env.local, which git ignores.
//
//   1. Keys for five testnet accounts: the registry admin, Exchange A,
//      Exchange B, the DEMOEUR issuer and Ana, the demo customer.
//   2. Friendbot funds each account with test XLM.
//   3. A fresh registry contract with this setup's admin, deployed from the
//      code already on testnet, so no Rust is needed.
//   4. Exchange A and Exchange B join the registry, each linking its account.
//   5. DEMOEUR, a demo euro: trustlines for both exchanges and Ana,
//      100,000,000 DEMOEUR for Exchange A to pay with, and its token
//      contract, which pays contract (C...) wallets.
//   6. The passkey wallet's code, which each passkey wallet is deployed
//      from. It's usually on testnet already, built by CI.
//   7. The demo token (TREUR), which pays one exchange from another only
//      for a transfer the registry shows as accepted: deployed for this
//      registry from the DEMOEUR issuer's account, with 100,000,000 TREUR
//      for Exchange A to pay with.
//
// Run it again to finish an interrupted setup, or to refill Exchange A's
// DEMOEUR and TREUR: it checks the chain and skips whatever is done. `npm run setup --
// --fresh` starts over with new accounts and a new registry, and
// `--settings=PATH` writes the settings to PATH instead. It prints public
// addresses and transaction hashes, never a secret key.

import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import { Asset, Contract, Keypair, Operation, StrKey, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import { basicNodeSigner } from "@stellar/stellar-sdk/contract";
import {
  DEMO_TOKEN,
  RegistryClient,
  bytesToBase64,
  bytesToHex,
  demoTokenAddress,
  deployDemoToken,
  sha256,
  submitTransaction,
  testnet,
  tokenBalance,
  whileBusy,
} from "@manifest/sdk";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// --settings=PATH writes the settings elsewhere, such as for a deployment
// that needs its own accounts and registry. (Not --env-file: Node takes that
// flag for itself, wherever it appears.)
const settingsArg = process.argv.find((arg) => arg.startsWith("--settings="))?.slice("--settings=".length);
const envFile = settingsArg ? resolve(settingsArg) : resolve(root, "apps/web/.env.local");
const localWasm = resolve(root, "target/wasm32v1-none/release/manifest_registry.wasm");
const localPasskeyWasm = resolve(root, "target/wasm32v1-none/release/manifest_passkey_wallet.wasm");
const localTokenWasm = resolve(root, "target/wasm32v1-none/release/manifest_demo_token.wasm");
const fresh = process.argv.includes("--fresh");

const { networkPassphrase, rpcUrl } = testnet;
const server = new rpc.Server(rpcUrl);
/**
 * Exchange A's DEMOEUR float, and its TREUR float. Setup refills each
 * whenever it falls below a tenth, so a busy demo can't drain it for good.
 */
const DEMOEUR_FLOAT = 100_000_000n;
const STROOPS_PER_UNIT = 10_000_000n;

const accounts = {
  admin: { env: "REGISTRY_ADMIN_SECRET_KEY", label: "Registry admin" },
  exchangeA: { env: "EXCHANGE_A_SECRET_KEY", label: "Exchange A" },
  exchangeB: { env: "EXCHANGE_B_SECRET_KEY", label: "Exchange B" },
  issuer: { env: "DEMOEUR_ISSUER_SECRET_KEY", label: "DEMOEUR issuer" },
  ana: { env: "DEMO_ANA_SECRET_KEY", label: "Ana (demo customer)" },
} as const;
type Role = keyof typeof accounts;

// Encryption keys (X25519) the exchanges use for Travel Rule records.
const boxKeys = ["EXCHANGE_A_BOX_SECRET_KEY", "EXCHANGE_B_BOX_SECRET_KEY"];

const exchanges = [
  { role: "exchangeA", id: "exchange_a", homeEnv: "EXCHANGE_A_HOME_DOMAIN", home: "localhost:3000/exchange-a" },
  { role: "exchangeB", id: "exchange_b", homeEnv: "EXCHANGE_B_HOME_DOMAIN", home: "localhost:3000/exchange-b" },
] as const;

async function main(): Promise<void> {
  console.log("Manifest setup on Stellar testnet\n");
  const env = loadEnv();

  // 1. Keys. They're saved before anything is funded, so no funded account is lost.
  const keys = {} as Record<Role, Keypair>;
  for (const [role, { env: name }] of Object.entries(accounts) as [Role, (typeof accounts)[Role]][]) {
    const saved = env.get(name);
    keys[role] = saved && StrKey.isValidEd25519SecretSeed(saved) ? Keypair.fromSecret(saved) : Keypair.random();
    env.set(name, keys[role].secret());
  }
  for (const name of boxKeys) {
    if (!env.get(name)) env.set(name, bytesToBase64(crypto.getRandomValues(new Uint8Array(32))));
  }
  for (const exchange of exchanges) {
    // A deployment passes its own, such as EXCHANGE_A_HOME_DOMAIN=example.com/exchange-a.
    if (!env.get(exchange.homeEnv)) env.set(exchange.homeEnv, process.env[exchange.homeEnv]?.trim() || exchange.home);
  }
  env.set("DEMOEUR_ISSUER", keys.issuer.publicKey());
  env.save();
  step(1, `Keys for ${Object.keys(accounts).length} accounts in ${relative(root, envFile)}`);

  // 2. Funding.
  const funded = await Promise.all(
    (Object.keys(accounts) as Role[]).map(async (role) => ((await fund(keys[role])) ? 1 : 0)),
  );
  const newlyFunded = funded.reduce<number>((sum, n) => sum + n, 0);
  step(2, newlyFunded ? `Friendbot funded ${newlyFunded} account(s)` : "All accounts already funded");
  for (const role of Object.keys(accounts) as Role[]) {
    console.log(`     ${accounts[role].label.padEnd(20)} ${keys[role].publicKey()}`);
  }

  // 3. The registry.
  const registryId = await retrying("Registry", () => ensureRegistry(env, keys.admin));
  env.set("MANIFEST_REGISTRY_CONTRACT_ID", registryId);
  env.save();

  // 4. The exchanges.
  const admin = client(registryId, keys.admin);
  for (const exchange of exchanges) {
    // One at a time: both transactions come from the admin's account.
    await retrying(exchange.id, () => ensureVasp(admin, exchange.id, keys[exchange.role], env.get(exchange.homeEnv)!));
  }
  await Promise.all(
    exchanges.map((exchange) => retrying(exchange.id, () => ensureLinked(registryId, exchange.id, keys[exchange.role]))),
  );
  step(4, "exchange_a and exchange_b are in the registry, each with its account linked");

  // 5. DEMOEUR.
  await retrying("DEMOEUR", () => ensureDemoeur(keys));
  await retrying("DEMOEUR's token contract", () => ensureDemoeurContract(keys.issuer));

  // 6. Passkey wallets.
  await retrying("Passkey wallets", () => ensurePasskeyWalletCode(env, keys.admin));
  env.save();

  // 7. The demo token.
  await retrying("The demo token", () => ensureDemoToken(env, keys, registryId));
  env.save();

  console.log(`\nDone. Keys are in ${relative(root, envFile)}: git ignores it; never commit or share it.`);
  if (!settingsArg) console.log("Next: npm run dev, then open http://localhost:3000; the guided demo is at /demo");
}

/** A problem setup can't fix by trying again. */
class SetupError extends Error {}

/**
 * Runs a step, and runs it again after a passing network error, up to three
 * times. Each step checks the chain before it writes, so a rerun never
 * repeats finished work.
 */
async function retrying<T>(what: string, run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= 3 || error instanceof SetupError) throw error;
      console.log(`     ${what}: ${message(error).slice(0, 160)}; trying again`);
      await sleep(2_000 * attempt);
    }
  }
}

function step(n: number, text: string): void {
  console.log(`${n}/7  ${text}`);
}

function explorer(kind: "tx" | "contract", id: string): string {
  return `https://stellar.expert/explorer/testnet/${kind}/${id}`;
}

// --- 2. Funding ---------------------------------------------------------------

async function accountExists(address: string): Promise<boolean> {
  const key = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(address).xdrAccountId() }));
  return (await whileBusy(() => server.getLedgerEntries(key))).entries.length > 0;
}

/** Funds an account with Friendbot unless it exists. Returns whether it funded it. */
async function fund(keypair: Keypair): Promise<boolean> {
  for (let attempt = 1; ; attempt++) {
    if (await accountExists(keypair.publicKey())) return attempt > 1;
    try {
      await server.fundAddress(keypair.publicKey());
      return true;
    } catch (error) {
      // Friendbot may answer before RPC sees the account; the check above sorts that out.
      if (attempt >= 4) throw new SetupError(`Friendbot couldn't fund ${keypair.publicKey()}: ${message(error)}`);
      await sleep(2_000 * attempt);
    }
  }
}

// --- 3. The registry -------------------------------------------------------

async function ensureRegistry(env: EnvFile, admin: Keypair): Promise<string> {
  const saved = env.get("MANIFEST_REGISTRY_CONTRACT_ID");
  if (saved && StrKey.isValidContract(saved) && (await contractExists(saved))) {
    const { result: registryAdmin } = await whileBusy(() => client(saved).admin());
    if (registryAdmin !== admin.publicKey()) {
      throw new SetupError(`Registry ${saved} has another admin. Run \`npm run setup -- --fresh\` to start over.`);
    }
    step(3, `Registry ${saved} is already deployed`);
    return saved;
  }

  let wasmHash: string = testnet.registry.wasmHash;
  if (!(await codeExists(wasmHash))) {
    // Testnet resets now and then, and the uploaded code goes with them.
    if (!existsSync(localWasm)) {
      throw new SetupError(
        `The registry's code (${wasmHash}) isn't on testnet, which may have been reset. ` +
          "Build it with `stellar contract build` (needs Rust), then run setup again to upload it.",
      );
    }
    const wasm = readFileSync(localWasm);
    const upload = await submitTransaction({
      server,
      source: admin,
      networkPassphrase,
      operations: [Operation.uploadContractWasm({ wasm })],
    });
    wasmHash = bytesToHex(sha256(wasm));
    console.log(`     Uploaded the code from ${relative(root, localWasm)}: ${explorer("tx", upload.hash)}`);
  }

  const deploy = await RegistryClient.deploy(
    { admin: admin.publicKey() },
    { wasmHash, rpcUrl, networkPassphrase, publicKey: admin.publicKey(), signTransaction: signer(admin) },
  );
  const sent = await deploy.signAndSend();
  const contractId = sent.result.options.contractId;
  env.set("MANIFEST_REGISTRY_WASM_HASH", wasmHash);
  step(3, `Registry deployed: ${contractId}`);
  console.log(`     ${explorer("contract", contractId)}`);
  if (sent.sendTransactionResponse) console.log(`     ${explorer("tx", sent.sendTransactionResponse.hash)}`);
  return contractId;
}

async function contractExists(contractId: string): Promise<boolean> {
  return (await whileBusy(() => server.getLedgerEntries(new Contract(contractId).getFootprint()))).entries.length > 0;
}

/** The hash of the wasm a deployed contract runs, from its instance entry; null for a missing contract or other code. */
async function contractWasmHash(contractId: string): Promise<string | null> {
  const [entry] = (await whileBusy(() => server.getLedgerEntries(new Contract(contractId).getFootprint()))).entries;
  const data = entry?.val;
  if (data?.type !== "contractData") return null;
  const value = data.contractData.val;
  const executable = value.type === "scvContractInstance" ? value.instance.executable : null;
  return executable?.type === "contractExecutableWasm" ? bytesToHex(executable.wasmHash.toBytes()) : null;
}

async function codeExists(wasmHashHex: string): Promise<boolean> {
  const hash = Uint8Array.from(wasmHashHex.match(/../g)!.map((byte) => parseInt(byte, 16)));
  const key = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash }));
  return (await whileBusy(() => server.getLedgerEntries(key))).entries.length > 0;
}

function signer(keypair: Keypair) {
  return basicNodeSigner(keypair, networkPassphrase).signTransaction;
}

/** A registry client; with a keypair, it can sign and send as that account. */
function client(contractId: string, keypair?: Keypair): RegistryClient {
  return new RegistryClient({
    contractId,
    rpcUrl,
    networkPassphrase,
    ...(keypair ? { publicKey: keypair.publicKey(), signTransaction: signer(keypair) } : {}),
  });
}

// --- 4. The exchanges --------------------------------------------------------

async function ensureVasp(admin: RegistryClient, id: string, exchange: Keypair, homeDomain: string): Promise<void> {
  const existing = await getVasp(admin, id);
  if (existing) {
    if (existing.admin !== exchange.publicKey()) throw new SetupError(`${id} is registered with another admin.`);
    return;
  }
  // Building the call only simulates it, so it can be asked again; the send can't.
  const tx = await whileBusy(() => admin.register_vasp({ id, admin: exchange.publicKey(), home_domain: homeDomain }));
  const sent = await tx.signAndSend();
  sent.result.unwrap();
  console.log(`     Registered ${id} (home domain ${homeDomain}): ${explorer("tx", txHash(sent))}`);
}

async function getVasp(registry: RegistryClient, id: string) {
  try {
    const { result } = await whileBusy(() => registry.get_vasp({ id }));
    return result.isOk() ? result.unwrap() : null;
  } catch (error) {
    // Error #3 is UnknownVasp: nothing is registered under this ID yet.
    if (/Error\(Contract, #3\)/.test(message(error))) return null;
    throw error;
  }
}

async function ensureLinked(registryId: string, id: string, exchange: Keypair): Promise<void> {
  const registry = client(registryId, exchange);
  const { result: linkedTo } = await whileBusy(() => registry.vasp_of({ account: exchange.publicKey() }));
  if (linkedTo === id) return;
  if (linkedTo) throw new SetupError(`${exchange.publicKey()} is already linked to ${linkedTo}.`);
  // The exchange's admin and the account are the same key here, and it's
  // also the transaction's source, so one signature covers both.
  const tx = await whileBusy(() => registry.add_account({ vasp_id: id, account: exchange.publicKey() }));
  const sent = await tx.signAndSend();
  sent.result.unwrap();
  console.log(`     ${id} linked its account: ${explorer("tx", txHash(sent))}`);
}

function txHash(sent: { sendTransactionResponse?: { hash: string } }): string {
  return sent.sendTransactionResponse?.hash ?? "(unknown)";
}

// --- 5. DEMOEUR --------------------------------------------------------------

async function ensureDemoeur(keys: Record<Role, Keypair>): Promise<void> {
  const demoeur = new Asset("DEMOEUR", keys.issuer.publicKey());
  const holders = [keys.exchangeA, keys.exchangeB, keys.ana];
  const balances = await Promise.all(holders.map((holder) => trustlineBalance(holder.publicKey(), demoeur)));

  const operations: xdr.Operation[] = [];
  const signers: Keypair[] = [];
  holders.forEach((holder, i) => {
    if (balances[i] === null) {
      operations.push(Operation.changeTrust({ asset: demoeur, source: holder.publicKey() }));
      signers.push(holder);
    }
  });
  const held = balances[0] ?? 0n;
  const float = DEMOEUR_FLOAT * STROOPS_PER_UNIT;
  const topUp = held < float / 10n ? float - held : 0n;
  if (topUp > 0n) {
    operations.push(Operation.payment({ destination: keys.exchangeA.publicKey(), asset: demoeur, amount: units(topUp) }));
  }
  if (operations.length === 0) {
    step(5, `DEMOEUR is already issued, with trustlines for both exchanges and Ana; Exchange A holds ${whole(held)}`);
    return;
  }
  const sent = await submitTransaction({ server, source: keys.issuer, networkPassphrase, operations, signers });
  const done = [
    signers.length > 0 && `trustlines for ${signers.length} account(s)`,
    topUp > 0n && `Exchange A's float ${held > 0n ? "refilled" : "issued"}: ${whole(held + topUp)} DEMOEUR`,
  ].filter(Boolean);
  step(5, `DEMOEUR: ${done.join("; ")}`);
  console.log(`     ${explorer("tx", sent.hash)}`);
}

/**
 * Deploys DEMOEUR's Stellar Asset Contract unless it's there. A contract
 * (C...) wallet, such as a passkey wallet, holds DEMOEUR through it: it
 * can't have a trustline, so a classic payment can't reach it.
 */
async function ensureDemoeurContract(issuer: Keypair): Promise<void> {
  const demoeur = new Asset("DEMOEUR", issuer.publicKey());
  const contractId = demoeur.contractId(networkPassphrase);
  if (await contractExists(contractId)) return;
  const sent = await submitTransaction({
    server,
    source: issuer,
    networkPassphrase,
    operations: [Operation.createStellarAssetContract({ asset: demoeur })],
  });
  console.log(`     DEMOEUR's token contract: ${contractId}`);
  console.log(`     ${explorer("tx", sent.hash)}`);
}

/** Stroops as whole units, for people: 1000000000000000 → "100,000,000". */
function whole(stroops: bigint): string {
  return (stroops / STROOPS_PER_UNIT).toLocaleString("en");
}

/** Stroops as a Stellar amount: 1000000000000000 → "100000000.0000000". */
function units(stroops: bigint): string {
  return `${stroops / STROOPS_PER_UNIT}.${(stroops % STROOPS_PER_UNIT).toString().padStart(7, "0")}`;
}

/** The account's DEMOEUR balance in stroops, or null without a trustline. */
async function trustlineBalance(address: string, asset: Asset): Promise<bigint | null> {
  const key = xdr.LedgerKey.trustline(
    new xdr.LedgerKeyTrustLine({ accountId: Keypair.fromPublicKey(address).xdrAccountId(), asset: asset.toTrustLineXdrObject() }),
  );
  const [entry] = (await whileBusy(() => server.getLedgerEntries(key))).entries;
  if (!entry) return null;
  if (entry.val.type !== "trustline") throw new SetupError(`Unexpected ledger entry for ${address}'s trustline`);
  return BigInt(entry.val.value.balance);
}

// --- 6. Passkey wallets -----------------------------------------------------

/**
 * Makes sure the passkey wallet's code is on testnet, and records its hash
 * for the app, which deploys a wallet from it for each new passkey. That's
 * CI's build, unless a testnet reset removed it: then setup uploads a local
 * build instead.
 */
async function ensurePasskeyWalletCode(env: EnvFile, payer: Keypair): Promise<void> {
  const code = await ensureCode("The passkey wallet's code", testnet.passkeyWallet.wasmHash, localPasskeyWasm, payer);
  // The app takes the pinned hash unless this setting names another.
  if (code.wasmHash !== testnet.passkeyWallet.wasmHash) env.set("MANIFEST_PASSKEY_WALLET_WASM_HASH", code.wasmHash);
  else env.unset("MANIFEST_PASSKEY_WALLET_WASM_HASH");
  step(
    6,
    code.local
      ? `Passkey wallets deploy from a local build of their code: ${code.wasmHash}`
      : `Passkey wallets deploy from the code already on testnet: ${code.wasmHash}`,
  );
}

/**
 * Makes sure a contract's code is on testnet: CI's build (`pinned`), unless
 * a testnet reset removed it. Then setup uploads the local build at
 * `localWasm` instead, and says so with `local`.
 */
async function ensureCode(
  what: string,
  pinned: string,
  localWasm: string,
  payer: Keypair,
): Promise<{ wasmHash: string; local: boolean }> {
  if (await codeExists(pinned)) return { wasmHash: pinned, local: false };
  if (!existsSync(localWasm)) {
    throw new SetupError(
      `${what} (${pinned}) isn't on testnet, which may have been reset. ` +
        "Build it with `stellar contract build` (needs Rust), then run setup again to upload it.",
    );
  }
  const wasm = readFileSync(localWasm);
  const wasmHash = bytesToHex(sha256(wasm));
  if (!(await codeExists(wasmHash))) {
    const upload = await submitTransaction({
      server,
      source: payer,
      networkPassphrase,
      operations: [Operation.uploadContractWasm({ wasm })],
    });
    console.log(`     Uploaded the code from ${relative(root, localWasm)}: ${explorer("tx", upload.hash)}`);
  }
  return { wasmHash, local: true };
}

// --- 7. The demo token --------------------------------------------------------

/**
 * Deploys the demo token (TREUR) for this registry unless it's there, and
 * tops up Exchange A's TREUR. The DEMOEUR issuer deploys it and is its
 * admin, so the app finds it from the issuer and the registry, with no
 * setting of its own; only the code it runs is recorded, when that isn't
 * CI's build.
 */
async function ensureDemoToken(env: EnvFile, keys: Record<Role, Keypair>, registryId: string): Promise<void> {
  const issuer = keys.issuer;
  const token = demoTokenAddress({ admin: issuer.publicKey(), registryId, networkPassphrase });
  const done: string[] = [];
  // Null until it's deployed.
  let runs = await contractWasmHash(token);
  if (runs === null) {
    const code = await ensureCode("The demo token's code", testnet.demoToken.wasmHash, localTokenWasm, issuer);
    const sent = await deployDemoToken({ server, admin: issuer, registryId, networkPassphrase, wasmHash: code.wasmHash });
    runs = code.wasmHash;
    done.push(`deployed from ${code.local ? "a local build" : "the code already on testnet"}`);
    console.log(`     ${explorer("tx", sent.hash)}`);
  }
  if (runs && runs !== testnet.demoToken.wasmHash) env.set("MANIFEST_DEMO_TOKEN_WASM_HASH", runs);
  else env.unset("MANIFEST_DEMO_TOKEN_WASM_HASH");

  const held = await tokenBalance(server, networkPassphrase, token, keys.exchangeA.publicKey());
  const float = DEMOEUR_FLOAT * STROOPS_PER_UNIT;
  if (held < float / 10n) {
    const sent = await submitTransaction({
      server,
      source: issuer,
      networkPassphrase,
      operations: [
        Operation.invokeContractFunction({
          contract: token,
          function: "mint",
          args: [nativeToScVal(keys.exchangeA.publicKey(), { type: "address" }), nativeToScVal(float - held, { type: "i128" })],
        }),
      ],
    });
    done.push(`Exchange A's float ${held > 0n ? "refilled" : "minted"}: ${whole(float)} ${DEMO_TOKEN.symbol}`);
    console.log(`     ${explorer("tx", sent.hash)}`);
  }
  step(
    7,
    done.length > 0
      ? `The demo token ${token}: ${done.join("; ")}`
      : `The demo token ${token} is already deployed; Exchange A holds ${whole(held)} ${DEMO_TOKEN.symbol}`,
  );
  console.log(`     ${explorer("contract", token)}`);
}

// --- The env file ------------------------------------------------------------

interface EnvFile {
  get(name: string): string | undefined;
  set(name: string, value: string): void;
  unset(name: string): void;
  save(): void;
}

/**
 * The env file (apps/web/.env.local unless --settings says otherwise): keeps
 * the lines it doesn't own and updates the rest. With --fresh, it first
 * copies the old file aside and forgets its values.
 */
function loadEnv(): EnvFile {
  const lines = existsSync(envFile) ? readFileSync(envFile, "utf8").split("\n") : [];
  if (fresh && lines.length > 0) {
    const backup = `${envFile}.backup-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    copyFileSync(envFile, backup);
    console.log(`--fresh: copied the old settings to ${relative(root, backup)}\n`);
  }
  const values = new Map<string, string>();
  const owned = new Set([
    ...Object.values(accounts).map((a) => a.env),
    ...boxKeys,
    ...exchanges.map((e) => e.homeEnv),
    "DEMOEUR_ISSUER",
    "MANIFEST_REGISTRY_CONTRACT_ID",
    "MANIFEST_REGISTRY_WASM_HASH",
    "MANIFEST_PASSKEY_WALLET_WASM_HASH",
    "MANIFEST_DEMO_TOKEN_WASM_HASH",
  ]);
  const kept: string[] = [];
  for (const line of lines) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (match && owned.has(match[1]!)) {
      if (!fresh) values.set(match[1]!, match[2]!.replace(/^["']|["']$/g, "").trim());
    } else if (line.trim() !== "" && !line.startsWith("# Written by npm run setup")) {
      kept.push(line);
    }
  }
  return {
    get: (name) => values.get(name) || undefined,
    set: (name, value) => void values.set(name, value),
    unset: (name) => void values.delete(name),
    save() {
      const written = [
        "# Written by npm run setup. Testnet keys: git ignores this file; never commit or share it.",
        ...[...owned].filter((name) => values.has(name)).map((name) => `${name}=${values.get(name)}`),
      ];
      writeFileSync(envFile, [...kept, ...written].join("\n") + "\n", { mode: 0o600 });
    },
  };
}

/** An error's message. RPC errors arrive as plain objects, so those are shown whole. */
function message(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "object" ? inspect(error, { depth: 4, breakLength: Infinity }) : String(error);
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

// Last, so every declaration above is ready before setup starts.
await main().catch((error: unknown) => {
  console.error(`\nSetup stopped: ${message(error)}`);
  console.error("Run `npm run setup` again to carry on from here.");
  process.exit(1);
});
