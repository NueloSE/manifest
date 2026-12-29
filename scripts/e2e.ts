// npm run e2e: runs both stories against the app (npm run dev) on Stellar
// testnet, checks each result on-chain, and saves the transaction hashes to
// docs/testnet-run.json.
//
// Story 1, a withdrawal to a self-hosted wallet:
//   Demo wallet: Ana withdraws €1,500, proves control on-chain with
//                prove_control, and receives DEMOEUR.
//   Own wallet:  a new wallet (made and funded here, signing as a wallet
//                would) withdraws €1,500, proves control with a signed
//                message, and receives test XLM.
//
// Story 2, a transfer between exchanges:
//   Accepted:    Ana sends €2,000 to Lucas at Exchange B. The record goes
//                sealed to Exchange B, its salted hash is committed, Exchange
//                B accepts on-chain, and Exchange A pays with the transfer ID
//                as memo ID.
//   Rejected:    Javier sends €750 to Mariana; Exchange B rejects it, and
//                Exchange A won't pay.
//
// Usage: npm run e2e [-- http://localhost:3000]

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FeeBumpTransaction, Keypair, StrKey, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import {
  RegistryClient,
  bytesToHex,
  getTransfer,
  hasOnchainProof,
  hexToBytes,
  isCleared,
  payloadHash,
  signSep53Message,
  testnet,
  vaspOf,
  type OwnershipChallenge,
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

function check(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(`Check failed: ${what}`);
  console.log(`  ✓ ${what}`);
}

/** A successful transaction, read from the chain. */
async function transactionOnChain(hash: string) {
  const tx = await server.getTransaction(hash);
  if (tx.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`Transaction ${hash} isn't on-chain: ${tx.status}`);
  return tx;
}

/** Reads a payment from the chain: its memo ID, source and first operation. */
async function paymentOnChain(hash: string, networkPassphrase: string) {
  const tx = await transactionOnChain(hash);
  const parsed = TransactionBuilder.fromXDR(tx.envelopeXdr, networkPassphrase);
  const inner = parsed instanceof FeeBumpTransaction ? parsed.innerTransaction : parsed;
  const op = inner.operations[0];
  return {
    memoId: inner.memo.type === "id" ? String(inner.memo.value) : null,
    source: inner.source,
    payment: op?.type === "payment" ? { to: op.destination, asset: op.asset.code, amount: op.amount } : null,
    ledger: tx.ledger,
  };
}

/**
 * The record's personal data and amount, as text a transaction could carry:
 * names, ID and account numbers, addresses, dates. Stellar addresses are left
 * out, since the commit is signed by Exchange A's account.
 */
function recordStrings(record: TravelRuleRecord): string[] {
  const found: string[] = [record.transfer.amount];
  const walk = (value: unknown): void => {
    if (typeof value === "string") {
      if (value.length >= 6 && !StrKey.isValidEd25519PublicKey(value)) found.push(value);
    } else if (Array.isArray(value)) {
      value.forEach(walk);
    } else if (typeof value === "object" && value !== null) {
      Object.values(value).forEach(walk);
    }
  };
  walk(record.ivms101.originator);
  walk(record.ivms101.beneficiary);
  return found;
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
  const onChain = await paymentOnChain(paid.payment!.txHash, config.networkPassphrase);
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
  const leaked = recordStrings(created.record).filter((text) => stored.includes(Buffer.from(text, "utf8")));
  check(leaked.length === 0, "the commit transaction carries no names, ID numbers, addresses or amount");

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
    const refused = await fetch(`${base}/api/transfers/${created.id}/pay`, { method: "POST" });
    check(refused.status === 409, `${a.id} refuses to pay a rejected transfer`);
    return result;
  }

  const paid = await api<VaspTransfer>(`/api/transfers/${created.id}/pay`, {});
  const payment = await paymentOnChain(paid.payment!.txHash, config.networkPassphrase);
  check(payment.memoId === created.id, "the payment's memo ID is the transfer ID");
  check(
    payment.source === a.account &&
      payment.payment?.to === b.account &&
      payment.payment.asset === paid.payout.asset &&
      payment.payment.amount === paid.payout.amount,
    `paid ${paid.payout.amount} ${paid.payout.asset} from ${a.id}'s account to ${b.id}'s`,
  );
  check(paid.paymentNotice?.delivered === true, `${a.id} told ${b.id} which transaction paid`);
  const credited = (await api<InboxEntry[]>(`/api/vasps/${b.id}/inbox`)).find((e) => e.transferId === created.id);
  check(
    credited?.status === "paid" && credited.payment?.txHash === paid.payment!.txHash,
    `${b.id} checked the payment on Stellar and credits ${entry.checks.customer.name}`,
  );
  return { ...result, paymentTx: paid.payment!.txHash, payout: `${paid.payout.amount} ${paid.payout.asset}` };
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

  const run = {
    ranAt: new Date().toISOString(),
    network: "testnet",
    registry: config.registryId,
    story1: { demoWallet: demo, ownWallet },
    story2: { accepted, rejected },
  };
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(run, null, 2) + "\n");
  console.log(`\nAll checks passed. Transaction hashes saved to ${relative(root, output)}.`);
}

await main().catch((error: unknown) => {
  console.error(`\nEnd-to-end run failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
