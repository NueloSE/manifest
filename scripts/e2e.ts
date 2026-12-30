// npm run e2e: runs the three stories against the app (npm run dev) on Stellar
// testnet, checks each result on-chain, and saves the transaction hashes to
// docs/testnet-run.json.
//
// Story 1, a withdrawal to a self-hosted wallet:
//   Demo wallet: Ana withdraws €1,500, proves control on-chain with
//                prove_control, and receives DEMOEUR.
//   Own wallet:  a new wallet (made and funded here, signing as a wallet
//                would) withdraws €1,500, proves control with a signed
//                message, and receives test XLM.
//   Passkey wallet: a new passkey (made here in software, signing as a
//                browser would) gets a contract wallet from the app. Another
//                passkey can't prove control of it; its own passkey proves
//                control on-chain, and the wallet receives DEMOEUR through
//                DEMOEUR's token contract.
//
// Story 2, a transfer between exchanges:
//   Accepted:    Ana sends €2,000 to Lucas at Exchange B. The record goes
//                sealed to Exchange B, its salted hash is committed, Exchange
//                B accepts on-chain, and Exchange A pays through the demo
//                token (TREUR), with the transfer ID as the muxed ID of the
//                destination. The token checks the registry itself: it
//                refuses the payment before the decision, a second time,
//                and without a transfer ID.
//   Rejected:    Javier sends €750 to Mariana; Exchange B rejects it, and
//                neither Exchange A nor the token will pay.
//
// Story 3, a payout proof, with no exchange and no app server:
//   On Stellar:  a payer asks a new payee wallet to prove control before it
//                pays 25 XLM. The payee sends prove_control from its own
//                account; the payer finds the proof from the request alone,
//                finds no earlier payment of the payout on Horizon, then pays
//                with the payout ID as the memo ID; its next look finds that
//                payment, so it won't pay twice. The proof doesn't count for
//                another request.
//   Message:     a wallet not on testnet yet proves with a signed message, a
//                stranger's signature doesn't count, and the payment opens
//                the wallet's account; the payer's next look finds it.
//
// Usage: npm run e2e [-- http://localhost:3000]

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Address,
  BASE_FEE,
  Contract,
  FeeBumpTransaction,
  Keypair,
  TransactionBuilder,
  rpc,
  scValToNative,
} from "@stellar/stellar-sdk";
import {
  DEMO_TOKEN_ERRORS,
  RegistryClient,
  accountExists,
  bytesToBase64,
  bytesToHex,
  challengeMessage,
  challengeNonce,
  checkPayoutProof,
  createPayoutRequest,
  decodePayoutRequest,
  encodePayoutRequest,
  findEarlierPayouts,
  payoutMemo,
  payoutOperation,
  proveControlOperation,
  sendSigned,
  createSoftwarePasskey,
  demoTokenPaid,
  demoTokenTransfer,
  getTransfer,
  hasOnchainProof,
  hexToBytes,
  isCleared,
  parseMuxedAddress,
  passkeyChallenge,
  payloadHash,
  personalDetails,
  signSep53Message,
  testnet,
  vaspOf,
  whileBusy,
  type OwnershipChallenge,
  type SoftwarePasskey,
  type TravelRuleRecord,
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
  exchangeB: { id: string; account: string };
  demoWallet: { address: string } | null;
  demoeur: { code: string; issuer: string; contract: string };
  passkeyWalletWasmHash: string;
  demoToken: { code: string; contract: string; wasmHash: string };
}
/** What a wallet sends to prove control: a signature, or a passkey's answer (each field base64). */
type Signed =
  | { signature: string }
  | { passkey: { authenticatorData: string; clientDataJson: string; signature: string } };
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
interface VaspTransfer {
  id: string;
  status: string;
  to: string;
  payout: { asset: string; amount: string };
  counterparty: { id: string; name: string | null; tomlUrl: string };
  record: TravelRuleRecord;
  sealed?: { payloadHash: string; salt: string };
  commit?: { txHash: string; ledger: number };
  decision?: { accepted: boolean; txHash: string | null };
  payment?: { txHash: string; ledger: number };
  paymentNotice?: { delivered: boolean; error?: string };
}
interface InboxEntry {
  transferId: string;
  status: string;
  payloadHash: string;
  checks: {
    hashMatches: boolean | null;
    requirements: { label: string; met: boolean }[];
    customer: { known: boolean; name: string | null };
  };
  decision?: { accepted: boolean; txHash: string };
  payment?: { txHash: string };
}

/** How many times a call is sent while the site answers that Stellar testnet is busy. */
const BUSY_ATTEMPTS = 4;

/**
 * Sends a request and reads its JSON answer. When the site answers 503
 * network_busy (testnet's RPC stayed busy), it waits and asks again, as a
 * person would press Retry, and says so in the log.
 */
async function request(path: string, body?: unknown): Promise<{ res: Response; json: Record<string, unknown> }> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json()) as Record<string, unknown>;
    if (res.status !== 503 || json.code !== "network_busy" || attempt >= BUSY_ATTEMPTS) return { res, json };
    console.log(`  … ${path} answered that Stellar testnet is busy; asking again`);
    await new Promise((resolve) => setTimeout(resolve, 5000 * attempt));
  }
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  const { res, json } = await request(path, body);
  if (!res.ok) throw new Error(`${path} answered ${res.status}: ${String(json.error ?? JSON.stringify(json))}`);
  return json as T;
}

/** A call that should fail: its status and error code. */
async function apiRefusal(path: string, body: unknown): Promise<{ status: number; code: string; error: string }> {
  const { res, json } = await request(path, body) as { res: Response; json: { code?: string; error?: string } };
  if (res.ok) throw new Error(`${path} should have refused, but answered ${res.status}`);
  return { status: res.status, code: json.code ?? "", error: json.error ?? "" };
}

function check(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(`Check failed: ${what}`);
  console.log(`  ✓ ${what}`);
}

/** A successful transaction, read from the chain. */
async function transactionOnChain(hash: string) {
  const tx = await whileBusy(() => server.getTransaction(hash));
  if (tx.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`Transaction ${hash} isn't on-chain: ${tx.status}`);
  return tx;
}

/** Reads a payment from the chain: its memo ID, source and first operation, a payment or a contract call. */
async function paymentOnChain(hash: string, networkPassphrase: string) {
  const tx = await transactionOnChain(hash);
  const parsed = TransactionBuilder.fromXDR(tx.envelopeXdr, networkPassphrase);
  const inner = parsed instanceof FeeBumpTransaction ? parsed.innerTransaction : parsed;
  const op = inner.operations[0];
  const call =
    op?.type === "invokeHostFunction" && op.func.type === "hostFunctionTypeInvokeContract" ? op.func.invokeContract : null;
  return {
    memoId: inner.memo.type === "id" ? String(inner.memo.value) : null,
    source: inner.source,
    payment: op?.type === "payment" ? { to: op.destination, asset: op.asset.code, amount: op.amount } : null,
    call: call && {
      contract: Address.fromScAddress(call.contractAddress).toString(),
      fn: call.functionName.toString(),
      args: call.args.map((arg) => scValToNative(arg) as unknown),
    },
    ledger: tx.ledger,
  };
}

/** The code a contract runs, as its wasm hash in hex; null when there's no such contract. */
async function contractCode(address: string): Promise<string | null> {
  const { entries } = await whileBusy(() => server.getLedgerEntries(new Contract(address).getFootprint()));
  const data = entries[0]?.val;
  if (data?.type !== "contractData") return null;
  const value = data.contractData.val;
  const executable = value.type === "scvContractInstance" ? value.instance.executable : null;
  return executable?.type === "contractExecutableWasm" ? bytesToHex(executable.wasmHash.toBytes()) : null;
}

/** A token balance in stroops, read by simulating balance(holder); `source` only has to exist. */
async function tokenBalance(token: string, holder: string, source: string, networkPassphrase: string): Promise<bigint> {
  const account = await whileBusy(() => server.getAccount(source));
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase })
    .addOperation(new Contract(token).call("balance", new Address(holder).toScVal()))
    .setTimeout(30)
    .build();
  const simulated = await whileBusy(() => server.simulateTransaction(tx));
  if (!rpc.Api.isSimulationSuccess(simulated) || !simulated.result) {
    throw new Error(`Couldn't read the balance of ${holder}: ${JSON.stringify(simulated)}`);
  }
  return scValToNative(simulated.result.retval) as bigint;
}

/**
 * What the demo token says to a payment from Exchange A to Exchange B: the
 * number of the error it refuses with, or null when it would pay. Simulated
 * only, so nothing is sent.
 */
async function tokenRefusal(config: Config, transferId: string | undefined, amount: bigint): Promise<number | null> {
  const account = await whileBusy(() => server.getAccount(config.exchange.account));
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: config.networkPassphrase })
    .addOperation(
      demoTokenTransfer({
        token: config.demoToken.contract,
        from: config.exchange.account,
        to: config.exchangeB.account,
        transferId,
        amount,
      }),
    )
    .setTimeout(30)
    .build();
  const simulated = await whileBusy(() => server.simulateTransaction(tx));
  if (!rpc.Api.isSimulationError(simulated)) return null;
  const code = /Error\(Contract, #(\d+)\)/.exec(simulated.error)?.[1];
  if (!code) throw new Error(`Simulating the token payment failed for another reason: ${simulated.error}`);
  return Number(code);
}

/** An amount such as "1500.0000000" in stroops. */
function stroops(amount: string): bigint {
  const [whole, fraction = ""] = amount.split(".");
  return BigInt(whole!) * 10_000_000n + BigInt(fraction.padEnd(7, "0"));
}

/** Signs a challenge's authorization with a passkey, as the browser does: the passkey signs SHA-256 of the preimage. */
async function passkeySigned(passkey: SoftwarePasskey, issued: Challenge): Promise<Signed> {
  const assertion = await passkey.sign(passkeyChallenge(issued.authEntry.preimageXdr), base);
  return {
    passkey: {
      authenticatorData: bytesToBase64(assertion.authenticatorData),
      clientDataJson: bytesToBase64(assertion.clientDataJson),
      signature: bytesToBase64(assertion.signature),
    },
  };
}

async function story1(
  label: string,
  config: Config,
  registry: RegistryClient,
  destination: string,
  method: "onchain" | "message",
  sign: (challenge: Challenge) => Promise<Signed>,
) {
  console.log(`\n${label}: withdraw €1,500 to ${destination}`);
  const started = await api<Withdrawal>("/api/withdrawals", { amount: "1500", destination });
  check(started.status === "waiting_for_proof", "above €1,000 to a self-hosted wallet, so a proof is required");

  const issued = await api<Challenge>("/api/proofs/challenge", { transferId: started.id });
  check(issued.challenge.transfer_id === started.id && issued.challenge.owner === destination, "the challenge names this withdrawal and wallet");

  const signed = await sign(issued);
  const proved = await api<Withdrawal>(method === "onchain" ? "/api/proofs/submit" : "/api/proofs/verify", {
    transferId: started.id,
    ...signed,
  });
  check(proved.status === "proved", `proved with the ${method === "onchain" ? "on-chain" : "signed-message"} method`);
  if (method === "onchain") {
    check(await hasOnchainProof(registry, issued.challenge), "has_proof(owner, nonce) is true on-chain, from the challenge alone");
  }

  const paid = await api<Withdrawal>(`/api/transfers/${started.id}/pay`, {});
  const onChain = await paymentOnChain(paid.payment!.txHash, config.networkPassphrase);
  check(paid.status === "paid", `paid ${paid.payout.amount} ${paid.payout.asset}`);
  if (destination.startsWith("C")) {
    // A contract wallet is paid by a call to the token's contract, which can't carry a memo.
    const call = onChain.call;
    check(
      call?.contract === config.demoeur.contract && call.fn === "transfer",
      "the payment calls transfer on DEMOEUR's token contract",
    );
    const [from, to, amount] = call.args;
    check(
      from === config.exchange.account && to === destination && amount === stroops(paid.payout.amount),
      `it moves ${paid.payout.amount} DEMOEUR from Exchange A to the wallet`,
    );
    const balance = await tokenBalance(config.demoeur.contract, destination, config.exchange.account, config.networkPassphrase);
    check(balance === stroops(paid.payout.amount), `the wallet holds ${paid.payout.amount} DEMOEUR`);
  } else {
    check(onChain.memoId === started.id, "the payment's memo ID is the transfer ID");
  }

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

async function story2(
  label: string,
  config: Config,
  registry: RegistryClient,
  transfer: { originator: string; beneficiary: string; amount: string; accept: boolean },
) {
  const a = config.exchange;
  const b = config.exchangeB;
  console.log(`\n${label}: ${transfer.originator} at ${a.id} sends €${transfer.amount} to ${transfer.beneficiary} at ${b.id}`);
  check((await vaspOf(registry, b.account)) === b.id, `vasp_of links the destination account to ${b.id}`);

  const created = await api<VaspTransfer>("/api/transfers", transfer);
  check(
    created.to === b.id && created.counterparty.tomlUrl.endsWith("/.well-known/stellar.toml"),
    `found ${b.id} through the registry and its stellar.toml`,
  );

  const sent = await api<VaspTransfer>(`/api/transfers/${created.id}/send`, {});
  check(sent.status === "committed" && sent.sealed !== undefined, `delivered the sealed record to ${b.id} and committed its hash`);
  const { payloadHash: committed, salt } = sent.sealed!;
  check(
    bytesToHex(payloadHash(created.record, hexToBytes(salt)!)) === committed,
    "the hash is SHA-256 of the salt and the record, recomputed here",
  );
  const onchain = await getTransfer(registry, created.id);
  check(
    onchain !== null &&
      bytesToHex(onchain.payload_hash) === committed &&
      onchain.from_vasp === a.id &&
      onchain.to_vasp === b.id &&
      onchain.status.tag === "Committed",
    `get_transfer holds that hash, from ${a.id} to ${b.id}, committed`,
  );
  const commitTx = await transactionOnChain(sent.commit!.txHash);
  const stored = Buffer.concat([commitTx.envelopeXdr.toXDR(), commitTx.resultMetaXdr.toXDR()]);
  const leaked = [created.record.transfer.amount, ...personalDetails(created.record)].filter((text) =>
    stored.includes(Buffer.from(text, "utf8")),
  );
  check(leaked.length === 0, "the commit transaction carries no names, ID numbers, addresses or amount");
  const amount = stroops(created.payout.amount);
  check(
    created.payout.asset === config.demoToken.code && created.record.transfer.asset === `${config.demoToken.code}:${config.demoToken.contract}`,
    `the record and the payout are in ${config.demoToken.code}, the demo token`,
  );
  check(
    (await tokenRefusal(config, created.id, amount)) === DEMO_TOKEN_ERRORS.NotCleared,
    "the demo token refuses to pay before the decision (NotCleared), if Exchange A tried",
  );

  const inbox = await api<InboxEntry[]>(`/api/vasps/${b.id}/inbox`);
  const entry = inbox.find((e) => e.transferId === created.id);
  check(entry?.checks.hashMatches === true && entry.payloadHash === committed, `${b.id} opened the record, and its hash matches Stellar`);
  check(
    entry.checks.requirements.every((r) => r.met) && entry.checks.customer.known,
    `the record meets Brazil's rules, and ${entry.checks.customer.name} is a customer of ${b.id}`,
  );

  const decided = await api<InboxEntry>(`/api/vasps/${b.id}/decide`, { transferId: created.id, accept: transfer.accept });
  const outcome = transfer.accept ? "Accepted" : "Rejected";
  check((await getTransfer(registry, created.id))?.status.tag === outcome, `get_transfer shows ${outcome}, decided by ${b.id}`);
  check((await isCleared(registry, created.id)) === transfer.accept, `is_cleared is ${transfer.accept}`);
  const seen = await api<VaspTransfer>(`/api/transfers/${created.id}`);
  check(seen.decision?.accepted === transfer.accept, `${a.id} read the decision from Stellar`);

  const result = {
    transferId: created.id,
    from: a.id,
    to: b.id,
    payloadHash: committed,
    commitTx: sent.commit!.txHash,
    decisionTx: decided.decision!.txHash,
    accepted: transfer.accept,
    paymentTx: null as string | null,
    payout: null as string | null,
  };
  if (!transfer.accept) {
    const refused = await apiRefusal(`/api/transfers/${created.id}/pay`, {});
    check(refused.status === 409, `${a.id} refuses to pay a rejected transfer`);
    check(
      (await tokenRefusal(config, created.id, amount)) === DEMO_TOKEN_ERRORS.NotCleared,
      "the demo token refuses to pay a rejected transfer too (NotCleared)",
    );
    return result;
  }

  const holds = () => tokenBalance(config.demoToken.contract, b.account, a.account, config.networkPassphrase);
  const before = await holds();
  const paid = await api<VaspTransfer>(`/api/transfers/${created.id}/pay`, {});
  const payment = await paymentOnChain(paid.payment!.txHash, config.networkPassphrase);
  const call = payment.call;
  check(
    payment.source === a.account && call?.contract === config.demoToken.contract && call.fn === "transfer",
    `${a.id} paid by calling transfer on the demo token`,
  );
  const [from, to, moved] = call.args;
  const muxed = typeof to === "string" ? parseMuxedAddress(to) : null;
  check(
    from === a.account && muxed?.account === b.account && muxed.id === created.id && moved === amount,
    `it moves ${paid.payout.amount} ${paid.payout.asset} from ${a.id}'s account to ${b.id}'s, whose muxed ID is the transfer ID`,
  );
  check(
    await demoTokenPaid(server, config.networkPassphrase, config.demoToken.contract, created.id),
    "the token's paid(transfer ID) is true",
  );
  check((await holds()) >= before + amount, `${b.id}'s ${paid.payout.asset} balance went up by at least ${paid.payout.amount}`);
  check(
    (await tokenRefusal(config, created.id, amount)) === DEMO_TOKEN_ERRORS.AlreadyPaid,
    "the demo token refuses to pay the same transfer twice (AlreadyPaid)",
  );
  check(
    (await tokenRefusal(config, undefined, amount)) === DEMO_TOKEN_ERRORS.NoTransferId,
    "the demo token refuses a payment between exchanges that names no transfer (NoTransferId)",
  );
  check(paid.paymentNotice?.delivered === true, `${a.id} told ${b.id} which transaction paid`);
  const credited = (await api<InboxEntry[]>(`/api/vasps/${b.id}/inbox`)).find((e) => e.transferId === created.id);
  check(
    credited?.status === "paid" && credited.payment?.txHash === paid.payment!.txHash,
    `${b.id} checked the payment on Stellar and credits ${entry.checks.customer.name}`,
  );
  return { ...result, paymentTx: paid.payment!.txHash, payout: `${paid.payout.amount} ${paid.payout.asset}` };
}

/** Signs a transaction's XDR with a key, as a wallet app would. */
function keySigner(keypair: Keypair, networkPassphrase: string) {
  return async (transactionXdr: string) => {
    const transaction = TransactionBuilder.fromXDR(transactionXdr, networkPassphrase);
    transaction.sign(keypair);
    return transaction.toXDR();
  };
}

/**
 * The earlier payments of a payout on Horizon, which lists a payment a few
 * seconds after it lands: asks again until it lists `count`, for up to 30 seconds.
 */
async function earlierPayouts(challenge: OwnershipChallenge, count: number) {
  for (let attempt = 1; ; attempt++) {
    const found = await findEarlierPayouts({ horizonUrl: testnet.horizonUrl, challenge });
    if (found.payouts.length >= count || attempt === 15) return found;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

async function story3(config: Config, registry: RegistryClient) {
  const { registryId, networkPassphrase } = config;
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;

  console.log("\nStory 3, on Stellar: a payer asks a new wallet to prove control before it pays 25 XLM");
  const payer = Keypair.random();
  const payee = Keypair.random();
  await Promise.all([payer, payee].map((key) => whileBusy(() => server.fundAddress(key.publicKey()))));
  const request = createPayoutRequest({ payer: "demo_prize_fund", owner: payee.publicKey(), amount: "25", expiresAt });
  check(
    JSON.stringify(decodePayoutRequest(encodePayoutRequest(request))) === JSON.stringify(request),
    "the request survives its link",
  );
  const before = await checkPayoutProof({ server, registryId, challenge: request });
  check(!before.ok && before.reason === "no_proof", "before the proof, the payer's check finds none");

  const proof = await sendSigned({
    server,
    source: payee.publicKey(),
    networkPassphrase,
    operations: [proveControlOperation(registryId, payee.publicKey(), challengeNonce(request))],
    sign: keySigner(payee, networkPassphrase),
  });
  const proofOnChain = await paymentOnChain(proof.hash, networkPassphrase);
  check(
    proofOnChain.source === payee.publicKey() && proofOnChain.call?.fn === "prove_control" && proofOnChain.call.contract === registryId,
    "the payee sent prove_control to the registry from its own account, and paid the fee",
  );
  const found = await checkPayoutProof({ server, registryId, challenge: request });
  check(
    found.ok && found.method === "onchain" && found.provedAt < request.expires_at,
    "the payer found the proof from the request alone, made before it expired",
  );
  check(await hasOnchainProof(registry, request), "has_proof(owner, nonce) is true on-chain");
  const other = await checkPayoutProof({ server, registryId, challenge: { ...request, amount: "26" } });
  check(!other.ok && other.reason === "no_proof", "the proof doesn't count for another request");

  const unpaid = await findEarlierPayouts({ horizonUrl: testnet.horizonUrl, challenge: request });
  check(unpaid.complete && unpaid.payouts.length === 0, "the payer finds no earlier payment of this payout on Horizon");
  const { operation, opensAccount } = await payoutOperation(server, request);
  check(!opensAccount, "the payee's account is on testnet, so the payout is a plain payment");
  const paid = await sendSigned({
    server,
    source: payer.publicKey(),
    networkPassphrase,
    operations: [operation],
    memo: payoutMemo(request),
    sign: keySigner(payer, networkPassphrase),
  });
  const paidOnChain = await paymentOnChain(paid.hash, networkPassphrase);
  check(
    paidOnChain.source === payer.publicKey() &&
      paidOnChain.payment?.to === payee.publicKey() &&
      paidOnChain.payment.asset === "XLM" &&
      stroops(paidOnChain.payment.amount) === stroops("25"),
    "the payer paid 25 XLM to the payee",
  );
  check(paidOnChain.memoId === request.transfer_id, "the payment's memo ID is the payout ID");
  const repeat = await earlierPayouts(request, 1);
  check(
    repeat.payouts.length === 1 &&
      repeat.payouts[0]?.hash === paid.hash &&
      repeat.payouts[0].from === payer.publicKey() &&
      stroops(repeat.payouts[0].amount) === stroops("25"),
    "the payer's next look finds this payment, so it won't pay twice",
  );
  const next = createPayoutRequest({ payer: "demo_prize_fund", owner: payee.publicKey(), amount: "25", expiresAt });
  const nextFound = await findEarlierPayouts({ horizonUrl: testnet.horizonUrl, challenge: next });
  check(nextFound.payouts.length === 0, "another payout to the same wallet, with its own ID, finds none");

  console.log("\nStory 3, signed message: a wallet not on testnet yet proves control for 5 XLM");
  const newcomer = Keypair.random();
  const offChain = createPayoutRequest({ payer: "demo_prize_fund", owner: newcomer.publicKey(), amount: "5", expiresAt });
  const signature = signSep53Message(newcomer, challengeMessage(offChain));
  const signed = await checkPayoutProof({ server, registryId, challenge: offChain, signature });
  check(signed.ok && signed.method === "message", "the payee's signed message checks out, with no transaction");
  const forged = await checkPayoutProof({
    server,
    registryId,
    challenge: offChain,
    signature: signSep53Message(Keypair.random(), challengeMessage(offChain)),
  });
  check(!forged.ok && forged.reason === "bad_signature", "a stranger's signature doesn't");
  const opening = await payoutOperation(server, offChain);
  check(opening.opensAccount, "the payee's account isn't on testnet yet, so the payout opens it");
  const opened = await sendSigned({
    server,
    source: payer.publicKey(),
    networkPassphrase,
    operations: [opening.operation],
    memo: payoutMemo(offChain),
    sign: keySigner(payer, networkPassphrase),
  });
  check(await accountExists(server, newcomer.publicKey()), "the payment opened the payee's account with 5 XLM");
  const openedFound = await earlierPayouts(offChain, 1);
  check(
    openedFound.payouts.length === 1 && openedFound.payouts[0]?.hash === opened.hash && openedFound.payouts[0].opensAccount,
    "the payer's next look finds the payment that opened the account",
  );

  return {
    onchain: { payer: payer.publicKey(), payee: payee.publicKey(), payoutId: request.transfer_id, proofTx: proof.hash, paymentTx: paid.hash },
    message: { payee: newcomer.publicKey(), payoutId: offChain.transfer_id, paymentTx: opened.hash },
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
  const demo = await story1("Demo wallet", config, registry, demoWallet, "onchain", async (issued) =>
    api<{ signature: string }>("/api/demo/wallet/sign", {
      transferId: issued.challenge.transfer_id,
      method: "onchain",
    }),
  );

  // A visitor's own wallet: a new key that signs here, as a wallet app would.
  const own = Keypair.random();
  await whileBusy(() => server.fundAddress(own.publicKey()));
  const ownWallet = await story1("Own wallet", config, registry, own.publicKey(), "message", async (issued) => ({
    signature: signSep53Message(own, issued.message!),
  }));

  // A passkey wallet: a contract account that one passkey controls. The
  // passkey is made here in software and signs as a browser would.
  console.log("\nPasskey wallet: make a passkey and its wallet");
  const passkey = await createSoftwarePasskey();
  const publicKey = bytesToHex(passkey.publicKey);
  const made = await api<{ address: string; txHash: string | null }>("/api/passkey-wallets", { publicKey });
  check(made.txHash !== null, `Exchange A put the wallet on Stellar: ${made.address}`);
  check((await contractCode(made.address)) === config.passkeyWalletWasmHash, "the wallet runs the passkey wallet's code");
  const again = await api<{ address: string; txHash: string | null }>("/api/passkey-wallets", { publicKey });
  check(again.address === made.address && again.txHash === null, "the same passkey always gets the same wallet");

  // Another passkey signs a challenge for this wallet: the wallet's own
  // contract refuses it when the network simulates the proof.
  const attempt = await api<Withdrawal>("/api/withdrawals", { amount: "1500", destination: made.address });
  const attemptChallenge = await api<Challenge>("/api/proofs/challenge", { transferId: attempt.id });
  const stranger = await createSoftwarePasskey();
  const refusal = await apiRefusal("/api/proofs/submit", {
    transferId: attempt.id,
    ...(await passkeySigned(stranger, attemptChallenge)),
  });
  check(
    refusal.status === 422 && refusal.code === "wallet_cannot_authorize",
    "the wallet's contract refuses a signature from another passkey",
  );

  const passkeyWallet = await story1("Passkey wallet", config, registry, made.address, "onchain", (issued) =>
    passkeySigned(passkey, issued),
  );

  console.log(`\nThe demo token: ${config.demoToken.contract}`);
  check((await contractCode(config.demoToken.contract)) === config.demoToken.wasmHash, "the token runs the demo token's code");

  const accepted = await story2("Accepted", config, registry, {
    originator: "ana",
    beneficiary: "lucas",
    amount: "2000",
    accept: true,
  });
  const rejected = await story2("Rejected", config, registry, {
    originator: "javier",
    beneficiary: "mariana",
    amount: "750",
    accept: false,
  });

  const payouts = await story3(config, registry);

  const run = {
    ranAt: new Date().toISOString(),
    network: "testnet",
    registry: config.registryId,
    story1: { demoWallet: demo, ownWallet, passkeyWallet: { ...passkeyWallet, walletTx: made.txHash } },
    story2: { accepted, rejected },
    story3: payouts,
  };
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(run, null, 2) + "\n");
  console.log(`\nAll checks passed. Transaction hashes saved to ${relative(root, output)}.`);
}

await main().catch((error: unknown) => {
  console.error(`\nEnd-to-end run failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
