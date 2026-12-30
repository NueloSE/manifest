// The re-check: compares a transfer's timeline with what Stellar says. Each
// check asks Stellar through a StellarReader, or recomputes a hash or a
// signature itself, and says in a sentence what it found. In the page it
// runs in the browser, with the reader in recheck-browser.ts, so it doesn't
// take this app's server at its word; the tests give it a stand-in reader.

import {
  bytesToHex,
  challengeMessage,
  challengeNonce,
  hexToBytes,
  parseMuxedAddress,
  payloadHash,
  personalDetails,
  verifySep53Message,
  type OwnershipChallenge,
} from "@manifest/sdk";
import { formatAssetAmount, truncateMiddle } from "./format";
import type { RecheckSubject } from "./timeline";
import { exchangeName, isTokenAsset } from "./transfer";
import { isContractAddress } from "./withdrawal";

export type CheckStatus = "pass" | "fail" | "unknown";

export interface Check {
  key: string;
  title: string;
  /** "unknown" when Stellar couldn't be asked, or doesn't have the transaction yet. */
  status: CheckStatus;
  /** What was asked and what came back. */
  detail: string;
  /** The transaction the check read, for its link. */
  tx?: string;
}

/** One operation of a transaction, decoded from its envelope. */
export type OperationFacts =
  | { type: "payment"; from: string; to: string; asset: string; amount: string }
  | { type: "createAccount"; from: string; to: string; amount: string }
  | { type: "invoke"; contract: string; fn: string; args: unknown[] }
  | { type: "other"; name: string };

/** A transaction as Stellar stored it. */
export interface TransactionFacts {
  hash: string;
  successful: boolean;
  ledger: number;
  /** The account the transaction came from, which signed it and paid its fee. */
  source: string;
  /** The memo ID in decimal, or null when the memo isn't an ID. */
  memoId: string | null;
  operations: OperationFacts[];
  /** The transaction's bytes as stored: its envelope, plus its result meta while RPC still keeps it. */
  bytes: Uint8Array[];
}

/** What the re-check asks Stellar: the registry's state, and transactions by hash. */
export interface StellarReader {
  vaspOf(account: string): Promise<string | null>;
  getVasp(id: string): Promise<{ homeDomain: string; active: boolean } | null>;
  getTransfer(
    id: string,
  ): Promise<{ status: "Committed" | "Accepted" | "Rejected"; payloadHash: string; from: string; to: string } | null>;
  isCleared(id: string): Promise<boolean>;
  hasProof(owner: string, nonce: Uint8Array): Promise<boolean>;
  /** A transaction, or null when Stellar doesn't have it (yet). */
  transaction(hash: string): Promise<TransactionFacts | null>;
  /** Whether a contract is deployed at a C address, and the hash of the wasm it runs. */
  contractCode(address: string): Promise<{ exists: boolean; wasmHash: string | null }>;
  /** The demo token's paid(id): whether the token paid this transfer from one exchange to another. */
  tokenPaid(token: string, id: string): Promise<boolean>;
}

export interface RecheckConfig {
  /** The registry contract (C...). */
  registryId: string;
  /** DEMOEUR, for withdrawals paid in it, and its token contract, which pays contract wallets. */
  demoeur: { code: string; issuer: string; contract: string };
  /** The hash of the code passkey wallets run. */
  passkeyWalletWasmHash: string;
  /** The demo token, which pays between exchanges, and the hash of the code it should run. */
  demoToken: { code: string; contract: string; wasmHash: string };
}

type Outcome = Omit<Check, "key" | "title">;
interface PendingCheck {
  key: string;
  title: string;
  run: () => Promise<Outcome>;
}

/** Runs every check that applies to the transfer so far, at the same time. A check that can't reach Stellar comes back "unknown". */
export async function runChecks(subject: RecheckSubject, reader: StellarReader, config: RecheckConfig): Promise<Check[]> {
  const pending = subject.kind === "withdrawal" ? withdrawalChecks(subject, reader, config) : transferChecks(subject, reader, config);
  return Promise.all(
    pending.map(async ({ key, title, run }) => {
      try {
        return { key, title, ...(await run()) };
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return { key, title, status: "unknown" as const, detail: `Couldn't ask Stellar: ${reason.split("\n")[0]}` };
      }
    }),
  );
}

// --- Story 1: a withdrawal to a self-hosted wallet -----------------------------

type WithdrawalSubject = Extract<RecheckSubject, { kind: "withdrawal" }>;

function withdrawalChecks(w: WithdrawalSubject, reader: StellarReader, config: RecheckConfig): PendingCheck[] {
  const wallet = short(w.destination);
  const checks: PendingCheck[] = [
    {
      key: "self_hosted",
      title: "The wallet is self-hosted",
      run: async () => {
        const vasp = await reader.vaspOf(w.destination);
        return vasp === null
          ? pass(`vasp_of(${wallet}) is empty: no exchange has linked this wallet in the registry.`)
          : fail(`vasp_of(${wallet}) is ${vasp}: the registry links this wallet to an exchange.`);
      },
    },
  ];
  if (isContractAddress(w.destination)) {
    checks.push({
      key: "passkey_wallet",
      title: "The wallet runs the passkey wallet's code",
      run: async () => {
        const code = await reader.contractCode(w.destination);
        if (!code.exists) return fail(`Stellar has no contract at ${wallet}.`);
        const expected = config.passkeyWalletWasmHash;
        return code.wasmHash === expected
          ? pass(
              `The contract at ${wallet} runs code ${short(expected)}, the passkey wallet built from this repo. Its __check_auth lets only one passkey sign for it.`,
            )
          : fail(`The contract at ${wallet} runs code ${code.wasmHash ? short(code.wasmHash) : "that isn't wasm"}, not the passkey wallet's ${short(expected)}.`);
      },
    });
  }

  const { challenge, proof } = w;
  if (challenge && proof?.method === "onchain") {
    checks.push(
      {
        key: "proof",
        title: "Stellar has the wallet's proof",
        run: async () => {
          const problem = challengeProblem(challenge, w);
          if (problem) return fail(problem);
          const nonce = challengeNonce(challenge);
          return (await reader.hasProof(w.destination, nonce))
            ? pass(
                `has_proof(${wallet}, ${short(bytesToHex(nonce))}) is true. Your browser recomputed the nonce from the challenge: the SHA-256 of its canonical JSON.`,
              )
            : fail(`has_proof(${wallet}, nonce) is false: the registry has no proof from this wallet for this challenge.`);
        },
      },
      {
        key: "proof_tx",
        title: "The proof transaction called prove_control",
        run: async () => {
          const tx = await reader.transaction(proof.txHash);
          if (!tx) return notFound(proof.txHash);
          if (!tx.successful) return failedTx(proof.txHash);
          const nonce = bytesToHex(challengeNonce(challenge));
          const call = invocation(tx, config.registryId, "prove_control");
          if (!call || call.args[0] !== w.destination || hexOf(call.args[1]) !== nonce) {
            return fail(`Transaction ${short(proof.txHash)} doesn't call prove_control(${wallet}, nonce) on the registry.`, proof.txHash);
          }
          const sender = await reader.vaspOf(tx.source);
          return pass(
            `It calls prove_control(${wallet}, ${short(nonce)}) on the registry, sent by ${short(tx.source)}${linkedTo(sender)}. That account paid the fee; the wallet only signed the call.`,
            proof.txHash,
          );
        },
      },
    );
  } else if (challenge && proof?.method === "message") {
    checks.push({
      key: "proof",
      title: "The wallet signed the challenge",
      run: async () => {
        const problem = challengeProblem(challenge, w);
        if (problem) return fail(problem);
        const valid = verifySep53Message({
          address: challenge.owner,
          message: challengeMessage(challenge),
          signature: proof.signature,
        });
        return valid
          ? pass(
              "Your browser checked the SEP-53 signature against the wallet's public key and the challenge's text, and it matches. A signed message is free and leaves nothing on Stellar.",
            )
          : fail("The signature doesn't match the wallet's key and the challenge's text.");
      },
    });
  }

  const { paymentTx } = w;
  if (paymentTx && isContractAddress(w.destination)) {
    checks.push({
      key: "payment",
      title: "The payment went to the passkey wallet",
      run: () =>
        tokenPaymentOutcome(reader, paymentTx, {
          destination: w.destination,
          amount: w.payout.amount,
          sender: w.exchange,
          token: config.demoeur,
        }),
    });
  } else if (paymentTx) {
    checks.push({
      key: "payment",
      title: "The payment carries the transfer ID",
      run: () =>
        paymentOutcome(reader, paymentTx, {
          id: w.id,
          destination: w.destination,
          asset: w.payout.asset === "XLM" ? "XLM" : `${config.demoeur.code}:${config.demoeur.issuer}`,
          amount: w.payout.amount,
          sender: w.exchange,
          after: null,
        }),
    });
  }
  return checks;
}

/**
 * Checks a payment to a contract wallet: a call to transfer(from, to,
 * amount) on DEMOEUR's token contract, from the paying exchange's account.
 * A contract call can't carry a memo, so there's no transfer ID to check.
 */
async function tokenPaymentOutcome(
  reader: StellarReader,
  hash: string,
  expected: { destination: string; amount: string; sender: string; token: RecheckConfig["demoeur"] },
): Promise<Outcome> {
  const tx = await reader.transaction(hash);
  if (!tx) return notFound(hash);
  if (!tx.successful) return failedTx(hash);
  const call = tx.operations.find(
    (o): o is Extract<OperationFacts, { type: "invoke" }> =>
      o.type === "invoke" && o.contract === expected.token.contract && o.fn === "transfer",
  );
  if (!call) return fail(`Transaction ${short(hash)} doesn't call transfer on DEMOEUR's token contract.`, hash);

  const [from, to, amount] = call.args;
  const problems: string[] = [];
  if (to !== expected.destination) problems.push(`it pays ${typeof to === "string" ? short(to) : "something else"}, not ${short(expected.destination)}`);
  if (typeof amount !== "bigint" || amount !== toStroops(expected.amount)) {
    problems.push(`it pays ${typeof amount === "bigint" ? stroopsText(amount) : "an unreadable amount"}, not ${expected.amount} ${expected.token.code}`);
  }
  const sender = typeof from === "string" ? await reader.vaspOf(from) : null;
  if (sender !== expected.sender) problems.push(`it comes from ${typeof from === "string" ? short(from) : "an unknown address"}${linkedTo(sender)}, not from ${expected.sender}`);
  if (problems.length > 0) return fail(`Transaction ${short(hash)}: ${problems.join("; ")}.`, hash);
  return pass(
    `It calls transfer on DEMOEUR's token contract ${short(expected.token.contract)}: ${formatAssetAmount(expected.amount, expected.token.code)} from ${short(from as string)}${linkedTo(sender)} to ${short(expected.destination)}. A contract call can't carry a memo, so the withdrawal's record ties this payment to it.`,
    hash,
  );
}

/** Why a challenge doesn't fit the withdrawal, or null when it names this transfer, wallet, amount and exchange. */
function challengeProblem(challenge: OwnershipChallenge, w: WithdrawalSubject): string | null {
  if (challenge.transfer_id !== w.id) return `The challenge names transfer ${challenge.transfer_id}, not ${w.id}.`;
  if (challenge.owner !== w.destination) return `The challenge names wallet ${short(challenge.owner)}, not ${short(w.destination)}.`;
  if (challenge.amount !== w.amount) return `The challenge is for ${challenge.amount}, not ${w.amount}.`;
  if (challenge.exchange !== w.exchange) return `The challenge is from ${challenge.exchange}, not ${w.exchange}.`;
  return null;
}

// --- Story 2: a transfer between exchanges ------------------------------------

type TransferSubject = Extract<RecheckSubject, { kind: "vasp" }>;

function transferChecks(t: TransferSubject, reader: StellarReader, config: RecheckConfig): PendingCheck[] {
  const to = exchangeName(t.to);
  const account = short(t.destination);
  const checks: PendingCheck[] = [
    {
      key: "destination",
      title: `The destination is ${to}'s account`,
      run: async () => {
        const vasp = await reader.vaspOf(t.destination);
        return vasp === t.to
          ? pass(`vasp_of(${account}) is ${t.to}: the money goes to a registered exchange, so a Travel Rule record goes with it.`)
          : fail(`vasp_of(${account}) is ${vasp ?? "empty"}, not ${t.to}.`);
      },
    },
    {
      key: "home_domain",
      title: `The registry gives ${to}'s home domain`,
      run: async () => {
        const vasp = await reader.getVasp(t.to);
        if (!vasp) return fail(`get_vasp(${t.to}) finds no such exchange.`);
        if (vasp.homeDomain !== t.homeDomain) {
          return fail(`get_vasp(${t.to}) gives ${vasp.homeDomain}, but Exchange A looked for its stellar.toml at ${t.homeDomain}.`);
        }
        return vasp.active
          ? pass(`get_vasp(${t.to}) gives ${vasp.homeDomain}, where Exchange A found ${to}'s stellar.toml, and ${to} is active.`)
          : fail(`get_vasp(${t.to}) gives ${vasp.homeDomain}, but ${to} is suspended.`);
      },
    },
  ];

  const { salt, commitTx } = t;
  if (salt && commitTx) {
    const computed = bytesToHex(payloadHash(t.record, hexToBytes(salt)!));
    checks.push(
      {
        key: "hash",
        title: "The hash on Stellar matches this record",
        run: async () => {
          const onchain = await reader.getTransfer(t.id);
          if (!onchain) return fail(`get_transfer(${t.id}) finds nothing: no hash is committed under this transfer ID.`);
          if (onchain.from !== t.from || onchain.to !== t.to) {
            return fail(`get_transfer(${t.id}) is from ${onchain.from} to ${onchain.to}, not from ${t.from} to ${t.to}.`);
          }
          return onchain.payloadHash === computed
            ? pass(
                `Your browser hashed the record with its salt (SHA-256) and got ${short(computed)}, the hash get_transfer(${t.id}) returns, from ${t.from} to ${t.to}.`,
              )
            : fail(`The record hashes to ${short(computed)}, but Stellar holds ${short(onchain.payloadHash)}.`);
        },
      },
      {
        key: "commit_tx",
        title: "The commit holds no personal data",
        run: async () => {
          const tx = await reader.transaction(commitTx);
          if (!tx) return notFound(commitTx);
          if (!tx.successful) return failedTx(commitTx);
          const call = invocation(tx, config.registryId, "commit");
          const [id, from, toVasp, hash] = call?.args ?? [];
          if (!call || call.args.length !== 4 || String(id) !== t.id || from !== t.from || toVasp !== t.to || hexOf(hash) !== computed) {
            return fail(`Transaction ${short(commitTx)} doesn't call commit(${t.id}, ${t.from}, ${t.to}, hash) on the registry.`, commitTx);
          }
          const details = personalDetails(t.record);
          const leaked = details.filter((text) => tx.bytes.some((bytes) => includesBytes(bytes, utf8(text))));
          if (leaked.length > 0) return fail(`The transaction's bytes contain ${leaked.join(", ")}.`, commitTx);
          const sender = await reader.vaspOf(tx.source);
          return pass(
            `It calls commit(${t.id}, ${t.from}, ${t.to}, ${short(computed)}) and nothing else, sent by ${short(tx.source)}${linkedTo(sender)}. None of the record's ${details.length} personal details, such as names, ID numbers and birth dates, appear anywhere in its ${byteCount(tx.bytes)} bytes.`,
            commitTx,
          );
        },
      },
    );
  }

  if (commitTx) {
    checks.push({
      key: "decision",
      title: `Stellar has ${to}'s decision`,
      run: async () => {
        const [onchain, cleared] = await Promise.all([reader.getTransfer(t.id), reader.isCleared(t.id)]);
        if (!onchain) return fail(`get_transfer(${t.id}) finds nothing.`);
        if (onchain.status === "Committed") {
          return t.decision
            ? fail(`The timeline says ${t.decision.accepted ? "accepted" : "rejected"}, but get_transfer(${t.id}) still awaits a decision.`)
            : pass(`get_transfer(${t.id}) awaits ${to}'s decision, and is_cleared is false, so Exchange A can't pay yet.`);
        }
        const accepted = onchain.status === "Accepted";
        if (cleared !== accepted) return fail(`get_transfer(${t.id}) says ${onchain.status}, but is_cleared is ${cleared}.`);
        if (t.decision && t.decision.accepted !== accepted) {
          return fail(`The timeline says ${t.decision.accepted ? "accepted" : "rejected"}, but Stellar says ${onchain.status}.`);
        }
        return pass(
          accepted
            ? `get_transfer(${t.id}) shows it accepted, and is_cleared is true, so Exchange A may pay.`
            : `get_transfer(${t.id}) shows it rejected, and is_cleared is false, so Exchange A may not pay.`,
        );
      },
    });
  }

  const decisionTx = t.decision?.txHash ?? null;
  if (t.decision && decisionTx) {
    const { accepted } = t.decision;
    checks.push({
      key: "decision_tx",
      title: `${to} sent the decision itself`,
      run: async () => {
        const tx = await reader.transaction(decisionTx);
        if (!tx) return notFound(decisionTx);
        if (!tx.successful) return failedTx(decisionTx);
        const call = invocation(tx, config.registryId, "decide");
        if (!call || String(call.args[0]) !== t.id || call.args[1] !== accepted) {
          return fail(`Transaction ${short(decisionTx)} doesn't call decide(${t.id}, ${accepted}) on the registry.`, decisionTx);
        }
        const sender = await reader.vaspOf(tx.source);
        if (sender !== t.to) {
          return fail(`decide(${t.id}, ${accepted}) came from ${short(tx.source)}${linkedTo(sender)}, not from ${to}.`, decisionTx);
        }
        return pass(`decide(${t.id}, ${accepted}) on the registry, sent by ${short(tx.source)}${linkedTo(sender)}.`, decisionTx);
      },
    });
  }

  const { paymentTx } = t;
  if (paymentTx && isTokenAsset(t.record.transfer.asset)) {
    const [code, token] = t.record.transfer.asset.split(":") as [string, string];
    checks.push(
      {
        key: "payment",
        title: "The token's payment carries the transfer ID",
        run: () =>
          tokenTransferOutcome(reader, paymentTx, {
            id: t.id,
            destination: t.destination,
            token: { code, contract: token },
            amount: t.record.transfer.amount,
            sender: t.from,
            after: decisionTx,
          }),
      },
      {
        key: "token_code",
        title: "The token runs the demo token's code",
        run: async () => {
          const found = await reader.contractCode(token);
          if (!found.exists) return fail(`Stellar has no contract at ${short(token)}.`);
          const expected = config.demoToken.wasmHash;
          return found.wasmHash === expected
            ? pass(
                `The contract at ${short(token)} runs code ${short(expected)}, the demo token built from this repo. It pays from one exchange to another only for a transfer the registry shows as accepted, and pays each transfer once.`,
              )
            : fail(`The contract at ${short(token)} runs code ${found.wasmHash ? short(found.wasmHash) : "that isn't wasm"}, not the demo token's ${short(expected)}.`);
        },
      },
    );
  } else if (paymentTx) {
    checks.push({
      key: "payment",
      title: "The payment carries the transfer ID",
      run: () =>
        paymentOutcome(reader, paymentTx, {
          id: t.id,
          destination: t.destination,
          asset: t.record.transfer.asset,
          amount: t.record.transfer.amount,
          sender: t.from,
          after: decisionTx,
        }),
    });
  }
  return checks;
}

/**
 * Checks a payment through the demo token: a call to transfer(from, to,
 * amount) whose destination is the receiving exchange's account with the
 * transfer ID as muxed ID, for the record's amount, from the sending
 * exchange's account, landed after the acceptance; and the token's paid(id)
 * is true, so the token itself found the transfer accepted in the registry.
 */
async function tokenTransferOutcome(
  reader: StellarReader,
  hash: string,
  expected: {
    id: string;
    destination: string;
    token: { code: string; contract: string };
    amount: string;
    sender: string;
    after: string | null;
  },
): Promise<Outcome> {
  const tx = await reader.transaction(hash);
  if (!tx) return notFound(hash);
  if (!tx.successful) return failedTx(hash);
  const call = tx.operations.find(
    (o): o is Extract<OperationFacts, { type: "invoke" }> =>
      o.type === "invoke" && o.contract === expected.token.contract && o.fn === "transfer",
  );
  if (!call) return fail(`Transaction ${short(hash)} doesn't call transfer on the token ${short(expected.token.contract)}.`, hash);

  const [from, to, amount] = call.args;
  const problems: string[] = [];
  const muxed = typeof to === "string" ? parseMuxedAddress(to) : null;
  if (!muxed) {
    problems.push(`it pays ${typeof to === "string" ? short(to) : "something else"}, which names no transfer`);
  } else {
    if (muxed.account !== expected.destination) problems.push(`it pays ${short(muxed.account)}, not ${short(expected.destination)}`);
    if (muxed.id !== expected.id) problems.push(`its destination names transfer ${muxed.id}, not ${expected.id}`);
  }
  if (typeof amount !== "bigint" || amount !== toStroops(expected.amount)) {
    problems.push(`it pays ${typeof amount === "bigint" ? stroopsText(amount) : "an unreadable amount"}, not ${expected.amount} ${expected.token.code}`);
  }
  const sender = typeof from === "string" ? await reader.vaspOf(from) : null;
  if (sender !== expected.sender) problems.push(`it comes from ${typeof from === "string" ? short(from) : "an unknown address"}${linkedTo(sender)}, not from ${expected.sender}`);
  const order = await landedAfter(reader, tx, expected.after, problems);
  const paid = await reader.tokenPaid(expected.token.contract, expected.id);
  if (!paid) problems.push(`the token's paid(${expected.id}) is false`);
  if (problems.length > 0) return fail(`Transaction ${short(hash)}: ${problems.join("; ")}.`, hash);
  return pass(
    `It calls transfer on the token ${short(expected.token.contract)}: ${formatAssetAmount(expected.amount, expected.token.code)} to ${short(to as string)}, that is ${short(expected.destination)} with muxed ID ${expected.id}, the transfer ID. It comes from ${short(from as string)}${linkedTo(sender)}. The token's paid(${expected.id}) is true: it asked the registry before it moved the money, and found the transfer accepted.${order}`,
    hash,
  );
}

// --- Shared ---------------------------------------------------------------------

/**
 * Checks a payment: it succeeded, pays the amount and asset to the
 * destination, carries the transfer ID as memo ID, comes from the paying
 * exchange's account, and (when `after` is given) landed after that
 * transaction.
 */
async function paymentOutcome(
  reader: StellarReader,
  hash: string,
  expected: { id: string; destination: string; asset: string; amount: string; sender: string; after: string | null },
): Promise<Outcome> {
  const tx = await reader.transaction(hash);
  if (!tx) return notFound(hash);
  if (!tx.successful) return failedTx(hash);

  const problems: string[] = [];
  if (tx.memoId !== expected.id) problems.push(tx.memoId ? `its memo ID is ${tx.memoId}, not the transfer ID` : "it has no memo ID");
  const op = tx.operations.find(
    (o): o is Extract<OperationFacts, { type: "payment" | "createAccount" }> =>
      (o.type === "payment" || o.type === "createAccount") && o.to === expected.destination,
  );
  const asset = op ? (op.type === "payment" ? op.asset : "XLM") : null;
  if (!op) {
    problems.push(`it pays nothing to ${short(expected.destination)}`);
  } else if (asset !== expected.asset || toStroops(op.amount) !== toStroops(expected.amount)) {
    problems.push(`it pays ${op.amount} ${assetCode(asset!)}, not ${expected.amount} ${assetCode(expected.asset)}`);
  }
  const from = op?.from ?? tx.source;
  const sender = await reader.vaspOf(from);
  if (sender !== expected.sender) problems.push(`it comes from ${short(from)}${linkedTo(sender)}, not from ${expected.sender}`);

  const order = await landedAfter(reader, tx, expected.after, problems);
  if (problems.length > 0) return fail(`Transaction ${short(hash)}: ${problems.join("; ")}.`, hash);
  return pass(
    `It pays ${formatAssetAmount(op!.amount, assetCode(asset!))} to ${short(expected.destination)}, with memo ID ${expected.id}, the transfer ID. It comes from ${short(from)}${linkedTo(sender)}.${order}`,
    hash,
  );
}

/**
 * Whether `tx` landed after the transaction `after` (the acceptance). Adds a
 * problem when it landed first; returns a sentence saying so when it landed after.
 */
async function landedAfter(reader: StellarReader, tx: TransactionFacts, after: string | null, problems: string[]): Promise<string> {
  if (!after) return "";
  const before = await reader.transaction(after);
  if (!before) return "";
  if (tx.ledger <= before.ledger) {
    problems.push(`it landed in ledger ${tx.ledger}, before the acceptance in ledger ${before.ledger}`);
    return "";
  }
  return ` It landed in ledger ${tx.ledger.toLocaleString("en")}, after the acceptance in ledger ${before.ledger.toLocaleString("en")}.`;
}

/** The transaction's call to `fn` on the registry, if it makes one. */
function invocation(tx: TransactionFacts, registryId: string, fn: string) {
  return tx.operations.find(
    (o): o is Extract<OperationFacts, { type: "invoke" }> => o.type === "invoke" && o.contract === registryId && o.fn === fn,
  );
}

function pass(detail: string, tx?: string): Outcome {
  return tx ? { status: "pass", detail, tx } : { status: "pass", detail };
}

function fail(detail: string, tx?: string): Outcome {
  return tx ? { status: "fail", detail, tx } : { status: "fail", detail };
}

function notFound(hash: string): Outcome {
  return {
    status: "unknown",
    detail: `Stellar doesn't have transaction ${short(hash)} yet. Horizon can take a few seconds to catch up; check again in a moment.`,
    tx: hash,
  };
}

function failedTx(hash: string): Outcome {
  return fail(`Transaction ${short(hash)} failed on Stellar.`, hash);
}

function linkedTo(vasp: string | null): string {
  return vasp ? `, which the registry links to ${vasp}` : ", which the registry links to no exchange";
}

function short(text: string): string {
  return truncateMiddle(text, 4);
}

function hexOf(value: unknown): string | null {
  return value instanceof Uint8Array ? bytesToHex(value) : null;
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** Whether `needle` appears in `haystack`, byte for byte. */
export function includesBytes(haystack: Uint8Array, needle: Uint8Array): boolean {
  if (needle.length === 0) return true;
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

function byteCount(chunks: Uint8Array[]): string {
  return chunks.reduce((total, chunk) => total + chunk.length, 0).toLocaleString("en");
}

/** Stroops as a Stellar amount, such as 15000000000n → "1500.0000000". */
function stroopsText(stroops: bigint): string {
  return `${stroops / 10_000_000n}.${(stroops % 10_000_000n).toString().padStart(7, "0")}`;
}

/** A Stellar amount or a decimal such as "2000.00", in stroops (10^-7). */
function toStroops(amount: string): bigint | null {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(amount);
  return match ? BigInt(match[1]!) * 10_000_000n + BigInt((match[2] ?? "").padEnd(7, "0")) : null;
}

function assetCode(asset: string): string {
  return asset.split(":")[0]!;
}
