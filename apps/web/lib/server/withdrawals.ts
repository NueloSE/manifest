// Story 1: Ana withdraws from Exchange A to her own wallet.
//
//   createWithdrawal    checks the wallet is self-hosted (the registry links
//                       no exchange to it) and whether the amount needs a proof
//   issueChallenge      ties a proof to this withdrawal (nonce, message, entry)
//   verifyMessageProof  checks a SEP-53 signed message (free, off-chain)
//   submitOnchainProof  sends prove_control with the wallet's signed entry;
//                       Exchange A pays the fee
//   payWithdrawal       pays the wallet, with the transfer ID as memo ID
//   demoWalletSign      signs a challenge as the demo customer, for visitors
//                       without a wallet

import "server-only";
import { StrKey } from "@stellar/stellar-sdk";
import {
  attachProveControlSignature,
  buildProveControlEntry,
  bytesToHex,
  challengeMessage,
  challengeNonce,
  hexToBytes,
  isChallengeExpired,
  signAuthEntryPreimage,
  signSep53Message,
  verifyAuthEntrySignature,
  verifyChallengeSignature,
  type AuthEntryKind,
  type OwnershipChallenge,
} from "@manifest/sdk";
import {
  CHALLENGE_TTL_SECONDS,
  STATUS_LABELS,
  centsToEuros,
  parseEuroCents,
  payoutFor,
  proofRequired,
  type IssuedChallenge,
  type ProofMethod,
  type Withdrawal,
} from "@/lib/withdrawal";
import { getChain, type Chain } from "./chain";
import { serverConfig, type ServerConfig } from "./config";
import { ApiError } from "./http";
import { fileStore, type Store } from "./store";

export interface Services {
  config: ServerConfig;
  store: Store;
  chain: Chain;
  now: () => Date;
}

export function services(): Services {
  const config = serverConfig();
  return { config, store: fileStore(), chain: getChain(config), now: () => new Date() };
}

/** Ledgers a signed authorization entry stays valid: a little over the challenge's 10 minutes at ~5 s a ledger. */
const ENTRY_VALID_LEDGERS = Math.ceil(CHALLENGE_TTL_SECONDS / 5) + 10;
/** A proof or payment marked in flight for longer than this is taken to have died with its process. */
const BUSY_TIMEOUT_MS = 2 * 60 * 1000;
/** A new account needs a starting balance of at least 1 XLM: €100 at the demo rate. */
const MIN_NEW_ACCOUNT_CENTS = 100_00;

/** The withdrawal as the API returns it. */
export function publicView(withdrawal: Withdrawal): Withdrawal {
  const view = { ...withdrawal };
  delete view.busy;
  return view;
}

export async function getWithdrawal(s: Services, id: string): Promise<Withdrawal> {
  const withdrawal = await s.store.getWithdrawal(id);
  if (!withdrawal) throw new ApiError(404, "not_found", `There is no withdrawal ${id}.`);
  return withdrawal;
}

export async function createWithdrawal(
  s: Services,
  input: { amount: unknown; destination: unknown },
): Promise<Withdrawal> {
  const cents = parseEuroCents(input.amount);
  if (cents === null) {
    throw new ApiError(400, "bad_amount", "Enter an amount from €0.01 to €10,000, with at most 2 decimals.");
  }
  const destination = typeof input.destination === "string" ? input.destination.trim() : "";
  if (StrKey.isValidContract(destination)) {
    throw new ApiError(400, "bad_destination", "Withdrawals to contract (C...) accounts aren't supported yet.");
  }
  if (!StrKey.isValidEd25519PublicKey(destination)) {
    throw new ApiError(400, "bad_destination", "Enter a Stellar account address: 56 characters starting with G.");
  }

  const [vasp, state] = await Promise.all([s.chain.vaspOf(destination), s.chain.accountState(destination)]);
  if (vasp !== null) {
    throw new ApiError(
      422,
      "exchange_wallet",
      `This address belongs to ${vasp}, a registered exchange, so it isn't a self-hosted wallet. ` +
        "A transfer between exchanges sends a Travel Rule record instead of asking for a proof.",
    );
  }
  const asset = state.trustsDemoeur ? "DEMOEUR" : "XLM";
  if (!state.exists && cents < MIN_NEW_ACCOUNT_CENTS) {
    throw new ApiError(
      422,
      "wallet_not_on_testnet",
      "This wallet isn't on testnet yet, and a new account needs at least 1 XLM (€100 here). " +
        "Fund it with Friendbot first, or withdraw at least €100.",
    );
  }

  const required = proofRequired(cents);
  const withdrawal: Withdrawal = {
    id: randomTransferId(),
    exchange: s.config.exchangeA.id,
    createdAt: s.now().toISOString(),
    amount: centsToEuros(cents),
    currency: "EUR",
    destination,
    proofRequired: required,
    status: required ? "waiting_for_proof" : "no_proof_needed",
    payout: payoutFor(cents, asset, !state.exists),
  };
  await s.store.createWithdrawal(withdrawal);
  return withdrawal;
}

export async function issueChallenge(s: Services, id: string, kind: AuthEntryKind = "v2"): Promise<IssuedChallenge> {
  const withdrawal = await getWithdrawal(s, id);
  assertWaitingForProof(withdrawal);

  const challenge: OwnershipChallenge = {
    exchange: withdrawal.exchange,
    transfer_id: withdrawal.id,
    owner: withdrawal.destination,
    amount: withdrawal.amount,
    asset: withdrawal.currency,
    expires_at: Math.floor(s.now().getTime() / 1000) + CHALLENGE_TTL_SECONDS,
  };
  const nonce = challengeNonce(challenge);
  const latest = await s.chain.latestLedger();
  const entry = buildProveControlEntry({
    contractId: s.config.registryId,
    owner: challenge.owner,
    nonce,
    validUntilLedgerSeq: latest + ENTRY_VALID_LEDGERS,
    networkPassphrase: s.config.networkPassphrase,
    kind,
  });
  const issued: IssuedChallenge = {
    challenge,
    nonce: bytesToHex(nonce),
    message: StrKey.isValidEd25519PublicKey(challenge.owner) ? challengeMessage(challenge) : null,
    authEntry: entry,
    issuedAt: s.now().toISOString(),
  };

  // A new challenge replaces any earlier one, which can then no longer be used.
  await s.store.updateWithdrawal(id, (current) => {
    assertWaitingForProof(current);
    return { ...current, challenge: issued };
  });
  return issued;
}

export async function verifyMessageProof(s: Services, id: string, signature: string): Promise<Withdrawal> {
  const withdrawal = await getWithdrawal(s, id);
  if (withdrawal.status === "proved" && withdrawal.proof?.method === "message") return withdrawal;
  assertWaitingForProof(withdrawal);
  const issued = currentChallenge(withdrawal);
  if (issued.message === null) {
    throw new ApiError(400, "no_message", "This wallet can't sign messages. Use the on-chain proof instead.");
  }

  const check = verifyChallengeSignature({ challenge: issued.challenge, signature, now: nowSeconds(s) });
  if (!check.ok) {
    if (check.reason === "expired") throw expired();
    throw badSignature();
  }
  return s.store.updateWithdrawal(id, (current) => {
    assertWaitingForProof(current);
    if (current.challenge?.nonce !== issued.nonce) throw replaced();
    return { ...current, status: "proved", proof: { method: "message", signature, at: s.now().toISOString() } };
  });
}

export async function submitOnchainProof(s: Services, id: string, signature: string): Promise<Withdrawal> {
  const withdrawal = await getWithdrawal(s, id);
  if (withdrawal.status === "proved" && withdrawal.proof?.method === "onchain") return withdrawal;
  assertWaitingForProof(withdrawal);
  const issued = currentChallenge(withdrawal);
  if (isChallengeExpired(issued.challenge, nowSeconds(s))) throw expired();

  // Check the signature here first, so a wrong one gets a clear answer
  // instead of a failed simulation.
  const { entryXdr, preimageXdr, validUntilLedgerSeq } = issued.authEntry;
  if (!verifyAuthEntrySignature({ address: issued.challenge.owner, preimageXdr, signature })) throw badSignature();
  const signedEntry = await attachProveControlSignature({
    entryXdr,
    signature,
    validUntilLedgerSeq,
    networkPassphrase: s.config.networkPassphrase,
  });

  await claim(s, id, "proving", (current) => {
    assertWaitingForProof(current);
    if (current.challenge?.nonce !== issued.nonce) throw replaced();
  });
  let sent;
  try {
    sent = await s.chain.submitProveControl({
      owner: issued.challenge.owner,
      nonce: hexToBytes(issued.nonce)!,
      signedEntry,
    });
  } catch (error) {
    await release(s, id);
    throw networkError("proof", error);
  }
  return s.store.updateWithdrawal(id, (current) => ({
    ...current,
    status: "proved",
    proof: { method: "onchain", txHash: sent.hash, ledger: sent.ledger, at: s.now().toISOString() },
    busy: undefined,
  }));
}

export async function payWithdrawal(s: Services, id: string): Promise<Withdrawal> {
  const withdrawal = await getWithdrawal(s, id);
  if (withdrawal.status === "paid") return withdrawal;
  assertReadyToPay(withdrawal);

  // The wallet may have been created or changed since the withdrawal began.
  const state = await s.chain.accountState(withdrawal.destination);
  if (withdrawal.payout.asset === "DEMOEUR" && !state.trustsDemoeur) {
    throw new ApiError(409, "no_trustline", "The wallet no longer trusts DEMOEUR, so it can't receive this payment.");
  }
  const payout = { ...withdrawal.payout, createsAccount: !state.exists };

  await claim(s, id, "paying", assertReadyToPay);
  let sent;
  try {
    sent = await s.chain.pay({ destination: withdrawal.destination, payout, memoId: withdrawal.id });
  } catch (error) {
    await release(s, id);
    throw networkError("payment", error);
  }
  return s.store.updateWithdrawal(id, (current) => ({
    ...current,
    status: "paid",
    payout,
    payment: { txHash: sent.hash, ledger: sent.ledger, at: s.now().toISOString() },
    busy: undefined,
  }));
}

export async function demoWalletSign(
  s: Services,
  id: string,
  method: ProofMethod,
): Promise<{ address: string; signature: string }> {
  const ana = s.config.demoAna;
  if (!ana) throw new ApiError(404, "no_demo_wallet", "The demo wallet isn't set up. Run `npm run setup`.");
  const withdrawal = await getWithdrawal(s, id);
  // It signs only challenges this server issued for its own withdrawals,
  // never data a caller supplies.
  if (withdrawal.destination !== ana.publicKey()) {
    throw new ApiError(403, "not_demo_wallet", "The demo wallet signs only for withdrawals to the demo wallet.");
  }
  assertWaitingForProof(withdrawal);
  const issued = currentChallenge(withdrawal);
  const signature =
    method === "message"
      ? signSep53Message(ana, issued.message ?? "")
      : signAuthEntryPreimage(ana, issued.authEntry.preimageXdr);
  return { address: ana.publicKey(), signature };
}

function assertWaitingForProof(withdrawal: Withdrawal): void {
  if (withdrawal.status !== "waiting_for_proof") {
    throw new ApiError(
      409,
      "wrong_status",
      `This withdrawal doesn't need a proof now. Its status is: ${STATUS_LABELS[withdrawal.status]}.`,
    );
  }
}

function assertReadyToPay(withdrawal: Withdrawal): void {
  if (withdrawal.status === "waiting_for_proof") {
    throw new ApiError(409, "proof_needed", "Prove the wallet is yours before Exchange A pays it.");
  }
  if (withdrawal.status === "paid") throw new ApiError(409, "already_paid", "This withdrawal is already paid.");
}

function currentChallenge(withdrawal: Withdrawal): IssuedChallenge {
  if (!withdrawal.challenge) throw new ApiError(409, "no_challenge", "Ask for a challenge first.");
  return withdrawal.challenge;
}

/** Marks a withdrawal as having a proof or payment in flight, so a second click can't send it twice. */
async function claim(
  s: Services,
  id: string,
  kind: NonNullable<Withdrawal["busy"]>["kind"],
  check: (current: Withdrawal) => void,
): Promise<void> {
  await s.store.updateWithdrawal(id, (current) => {
    check(current);
    if (current.busy && s.now().getTime() - Date.parse(current.busy.since) < BUSY_TIMEOUT_MS) {
      throw new ApiError(409, "in_progress", "This step is already on its way to Stellar. Wait a moment, then refresh.");
    }
    return { ...current, busy: { kind, since: s.now().toISOString() } };
  });
}

async function release(s: Services, id: string): Promise<void> {
  await s.store.updateWithdrawal(id, (current) => ({ ...current, busy: undefined }));
}

function nowSeconds(s: Services): number {
  return Math.floor(s.now().getTime() / 1000);
}

function expired(): ApiError {
  return new ApiError(410, "expired", "This challenge expired. Ask for a new one and sign again.");
}

function badSignature(): ApiError {
  return new ApiError(400, "bad_signature", "That signature doesn't match this wallet and this withdrawal.");
}

function replaced(): ApiError {
  return new ApiError(409, "challenge_replaced", "A newer challenge replaced this one. Sign the new one.");
}

/** Turns a network or simulation failure into a message a person can act on. */
function networkError(what: "proof" | "payment", error: unknown): ApiError {
  const detail = error instanceof Error ? error.message : String(error);
  if (/Error\(Contract, #2\)/.test(detail)) {
    return new ApiError(409, "already_on_chain", "This proof is already on Stellar. Ask for a new challenge and sign again.");
  }
  if (/Error\(Auth, InvalidAction\)/.test(detail)) {
    // The network checks a normal account's signature against the account's
    // signers, so the account must exist and this key must be enough to sign.
    return new ApiError(
      422,
      "wallet_cannot_authorize",
      "Stellar didn't accept this wallet's authorization. An on-chain proof needs the wallet to exist on testnet, " +
        "with this key able to sign on its own. Use the signed message instead, or fund the wallet first.",
    );
  }
  console.error(`The ${what} failed:`, error);
  const reason = detail.split("\n")[0]!.slice(0, 200);
  return new ApiError(502, "network", `Stellar testnet didn't accept the ${what} (${reason}). Try again.`);
}

/** A random transfer ID: a non-zero u64 in decimal. */
function randomTransferId(): string {
  const [value] = crypto.getRandomValues(new BigUint64Array(1));
  return value ? value.toString() : randomTransferId();
}
