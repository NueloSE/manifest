// npm run e2e: runs story 1 against the app (npm run dev) on Stellar testnet,
// checks each result on-chain, and saves the transaction hashes to
// docs/testnet-run.json.
//
//   Demo wallet: Ana withdraws €1,500, proves control on-chain with
//                prove_control, and receives DEMOEUR.
//   Own wallet:  a new wallet (made and funded here, signing as a wallet
//                would) withdraws €1,500, proves control with a signed
//                message, and receives test XLM.
//
// Usage: npm run e2e [-- http://localhost:3000]

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, rpc } from "@stellar/stellar-sdk";
import {
  RegistryClient,
  hasOnchainProof,
  signSep53Message,
  testnet,
  type OwnershipChallenge,
} from "@manifest/sdk";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(root, "docs/testnet-run.json");
const base = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");
const server = new rpc.Server(testnet.rpcUrl);

interface Config {
  ready: boolean;
  error?: string;
  registryId: string;
  networkPassphrase: string;
  exchange: { id: string; account: string };
  demoWallet: { address: string } | null;
}
interface Withdrawal {
  id: string;
  status: string;
  destination: string;
  payout: { asset: string; amount: string };
  proof?: { method: string; txHash?: string };
  payment?: { txHash: string; ledger: number };
}
interface Challenge {
  challenge: OwnershipChallenge;
  nonce: string;
  message: string | null;
  authEntry: { preimageXdr: string };
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${base}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(`${path} answered ${res.status}: ${json.error ?? JSON.stringify(json)}`);
  return json;
}

function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Check failed: ${what}`);
  console.log(`  ✓ ${what}`);
}

/** Reads a payment from the chain: its memo ID, source and first operation. */
async function paymentOnChain(hash: string) {
  const tx = await server.getTransaction(hash);
  if (tx.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`Payment ${hash} isn't on-chain: ${tx.status}`);
  const envelope = tx.envelopeXdr;
  if (envelope.type !== "envelopeTypeTx") throw new Error("Unexpected envelope type");
  const memo = envelope.value.tx.memo;
  return { memoId: memo.type === "memoId" ? memo.value.toString() : null, ledger: tx.ledger };
}

async function story1(
  label: string,
  config: Config,
  registry: RegistryClient,
  destination: string,
  method: "onchain" | "message",
  sign: (challenge: Challenge) => Promise<string>,
) {
  console.log(`\n${label}: withdraw €1,500 to ${destination}`);
  const started = await api<Withdrawal>("/api/withdrawals", { amount: "1500", destination });
  check(started.status === "waiting_for_proof", "above €1,000 to a self-hosted wallet, so a proof is required");

  const issued = await api<Challenge>("/api/proofs/challenge", { transferId: started.id });
  check(issued.challenge.transfer_id === started.id && issued.challenge.owner === destination, "the challenge names this withdrawal and wallet");

  const signature = await sign(issued);
  const proved = await api<Withdrawal>(method === "onchain" ? "/api/proofs/submit" : "/api/proofs/verify", {
    transferId: started.id,
    signature,
  });
  check(proved.status === "proved", `proved with the ${method === "onchain" ? "on-chain" : "signed-message"} method`);
  if (method === "onchain") {
    check(await hasOnchainProof(registry, issued.challenge), "has_proof(owner, nonce) is true on-chain, from the challenge alone");
  }

  const paid = await api<Withdrawal>(`/api/transfers/${started.id}/pay`, {});
  const onChain = await paymentOnChain(paid.payment!.txHash);
  check(paid.status === "paid", `paid ${paid.payout.amount} ${paid.payout.asset}`);
  check(onChain.memoId === started.id, "the payment's memo ID is the transfer ID");

  return {
    transferId: started.id,
    wallet: destination,
    method,
    proofTx: proved.proof?.txHash ?? null,
    paymentTx: paid.payment!.txHash,
    payout: `${paid.payout.amount} ${paid.payout.asset}`,
    exchangeAccount: config.exchange.account,
  };
}

async function main() {
  const config = await api<Config>("/api/config").catch((error: unknown) => {
    throw new Error(`Couldn't reach the app at ${base}. Start it with \`npm run dev\` first. (${String(error)})`);
  });
  if (!config.ready) throw new Error(config.error ?? "The app isn't set up. Run `npm run setup`.");
  if (!config.demoWallet) throw new Error("The demo wallet isn't set up. Run `npm run setup`.");
  const registry = new RegistryClient({
    contractId: config.registryId,
    rpcUrl: testnet.rpcUrl,
    networkPassphrase: config.networkPassphrase,
  });
  console.log(`App ${base}, registry ${config.registryId}`);

  // Ana's key stays on the server, which signs as her demo wallet.
  const demoWallet = config.demoWallet.address;
  const demo = await story1("Demo wallet", config, registry, demoWallet, "onchain", async (issued) => {
    const { signature } = await api<{ signature: string }>("/api/demo/wallet/sign", {
      transferId: issued.challenge.transfer_id,
      method: "onchain",
    });
    return signature;
  });

  // A visitor's own wallet: a new key that signs here, as a wallet app would.
  const own = Keypair.random();
  await server.fundAddress(own.publicKey());
  const ownWallet = await story1("Own wallet", config, registry, own.publicKey(), "message", async (issued) =>
    signSep53Message(own, issued.message!),
  );

  const run = {
    ranAt: new Date().toISOString(),
    network: "testnet",
    registry: config.registryId,
    story1: { demoWallet: demo, ownWallet },
  };
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(run, null, 2) + "\n");
  console.log(`\nAll checks passed. Transaction hashes saved to ${relative(root, output)}.`);
}

await main().catch((error: unknown) => {
  console.error(`\nEnd-to-end run failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
