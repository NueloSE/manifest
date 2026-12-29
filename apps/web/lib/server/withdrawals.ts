// Story 1: Ana withdraws from Exchange A to her own wallet.
//
//   createPasskeyWallet deploys a passkey wallet (a C address) for a passkey's
//                       public key; Exchange A pays the fee
//   createWithdrawal    checks the wallet is self-hosted (the registry links
//                       no exchange to it) and whether the amount needs a proof
//   issueChallenge      ties a proof to this withdrawal (nonce, message, entry)
//   verifyMessageProof  checks a SEP-53 signed message (free, off-chain)
//   submitOnchainProof  sends prove_control with the wallet's signed entry, or
//                       a passkey wallet's assertion; Exchange A pays the fee
//   payWithdrawal       pays the wallet, with the transfer ID as memo ID (or,
//                       for a passkey wallet, through DEMOEUR's token contract)
//   demoWalletSign      signs a challenge as the demo customer, for visitors
//                       without a wallet

import "server-only";
import { StrKey } from "@stellar/stellar-sdk";
import {
  attachPasskeySignature,
  attachProveControlSignature,
  buildProveControlEntry,
  bytesToHex,
  challengeMessage,
  challengeNonce,
  clientDataMatches,
  hexToBytes,
  isBusyRpc,
  isChallengeExpired,
  isP256PublicKey,
  passkeyChallenge,
  signAuthEntryPreimage,
  signSep53Message,
  userWasPresent,
  verifyAuthEntrySignature,
  verifyChallengeSignature,
  type AuthEntryKind,
  type OwnershipChallenge,
  type PasskeyAssertion,
} from "@manifest/sdk";
import type { xdr } from "@stellar/stellar-sdk";
import {
  CHALLENGE_TTL_SECONDS,
  STATUS_LABELS,
  centsToEuros,
  isContractAddress,
  parseEuroCents,
  payoutFor,
  proofRequired,
  type IssuedChallenge,
  type Payout,
  type ProofMethod,
  type Withdrawal,
} from "@/lib/withdrawal";
import { ApiError, networkBusy } from "./http";
import { assertNotBusy, randomTransferId, type Services } from "./services";

/** Ledgers a signed authorization entry stays valid: a little over the challenge's 10 minutes at ~5 s a ledger. */
const ENTRY_VALID_LEDGERS = Math.ceil(CHALLENGE_TTL_SECONDS / 5) + 10;
/** A new account needs a starting balance of at least 1 XLM: €100 at the demo rate. */
const MIN_NEW_ACCOUNT_CENTS = 100_00;

/** The withdrawal as the API returns it. */
export function publicView(withdrawal: Withdrawal): Withdrawal {
  const view = { ...withdrawal };
  delete view.busy;
  return view;
}

export async function getWithdrawal(s: Services, id: string): Promise<Withdrawal> {
  const withdrawal = await s.store.get("withdrawals", id);
  if (!withdrawal) throw new ApiError(404, "not_found", `There is no withdrawal ${id}.`);
  return withdrawal;
}

/**
 * Deploys a passkey wallet for a passkey's public key (65 bytes, hex), or
 * finds the one already deployed for it. The wallet is a contract that only
 * that passkey can sign for. Exchange A pays the fee, as it does for proofs.
 */
export async function createPasskeyWallet(
  s: Services,
  input: { publicKey: unknown },
): Promise<{ address: string; txHash: string | null }> {
  const publicKey = typeof input.publicKey === "string" ? hexToBytes(input.publicKey.trim()) : null;
  if (!publicKey || !isP256PublicKey(publicKey)) {
    throw new ApiError(
      400,
      "bad_public_key",
      "publicKey must be the passkey's public key: an uncompressed P-256 point, 65 bytes in hex.",
    );
  }
  let deployed;
  try {
    deployed = await s.chain.deployPasskeyWallet(publicKey);
  } catch (error) {
    throw networkError("wallet", error);
  }
  return { address: deployed.address, txHash: deployed.tx?.hash ?? null };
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
  const toContract = StrKey.isValidContract(destination);
  if (!toContract && !StrKey.isValidEd25519PublicKey(destination)) {
    throw new ApiError(
      400,
      "bad_destination",
      "Enter a Stellar address: 56 characters starting with G, or with C for a passkey wallet.",
    );
  }
  const payout = toContract
    ? await passkeyWalletPayout(s, destination, cents)
    : await accountPayout(s, destination, cents);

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
    payout,
  };
  await s.store.create("withdrawals", withdrawal.id, withdrawal);
  return withdrawal;
}

/** What a normal (G) account gets: DEMOEUR if it trusts it, otherwise test XLM, which can create the account. */
async function accountPayout(s: Services, destination: string, cents: number): Promise<Payout> {
  const [vasp, state] = await Promise.all([s.chain.vaspOf(destination), s.chain.accountState(destination)]);
  if (vasp !== null) throw exchangeWallet(vasp);
  if (!state.exists && cents < MIN_NEW_ACCOUNT_CENTS) {
    throw new ApiError(
      422,
      "wallet_not_on_testnet",
      "This wallet isn't on testnet yet, and a new account needs at least 1 XLM (€100 here). " +
        "Fund it with Friendbot first, or withdraw at least €100.",
    );
  }
  return payoutFor(cents, state.trustsDemoeur ? "DEMOEUR" : "XLM", !state.exists);
}

/**
 * What a passkey wallet gets: DEMOEUR, through DEMOEUR's token contract, as
 * a contract account needs no trustline. Other contracts are refused, so no
 * one can have Exchange A pay into, say, a token contract.
 */
async function passkeyWalletPayout(s: Services, destination: string, cents: number): Promise<Payout> {
  const [vasp, code] = await Promise.all([s.chain.vaspOf(destination), s.chain.contractCode(destination)]);
  if (vasp !== null) throw exchangeWallet(vasp);
  if (!code.exists) {
    throw new ApiError(
      422,
      "wallet_not_on_testnet",
      "There's no contract at this address on testnet. Create the passkey wallet first.",
    );
  }
  if (code.wasmHash !== s.config.passkeyWalletWasmHash) {
    throw new ApiError(
      422,
      "not_passkey_wallet",
      "This contract isn't a Manifest passkey wallet, so Exchange A won't pay it. " +
        "A contract wallet here must run the passkey wallet's code.",
    );
  }
  return payoutFor(cents, "DEMOEUR", false);
}

function exchangeWallet(vasp: string): ApiError {
  return new ApiError(
    422,
    "exchange_wallet",
    `This address belongs to ${vasp}, a registered exchange, so it isn't a self-hosted wallet. ` +
      "A transfer between exchanges sends a Travel Rule record instead of asking for a proof.",
  );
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
  await s.store.update("withdrawals", id, (current) => {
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
  return s.store.update("withdrawals", id, (current) => {
    assertWaitingForProof(current);
    if (current.challenge?.nonce !== issued.nonce) throw replaced();
    return { ...current, status: "proved", proof: { method: "message", signature, at: s.now().toISOString() } };
  });
}

/** What signed the proof's authorization entry: a normal account's key, or a passkey wallet's passkey. */
export type OnchainSignature = { signature: string } | { passkey: PasskeyAssertion };

export async function submitOnchainProof(s: Services, id: string, signed: OnchainSignature): Promise<Withdrawal> {
  const withdrawal = await getWithdrawal(s, id);
  if (withdrawal.status === "proved" && withdrawal.proof?.method === "onchain") return withdrawal;
  assertWaitingForProof(withdrawal);
  const issued = currentChallenge(withdrawal);
  if (isChallengeExpired(issued.challenge, nowSeconds(s))) throw expired();
  const passkeyWallet = isContractAddress(issued.challenge.owner);
  const signedEntry = passkeyWallet ? passkeyEntry(issued, signed) : await accountEntry(s, issued, signed);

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
    throw networkError(passkeyWallet ? "passkey proof" : "proof", error);
  }
  return s.store.update("withdrawals", id, (current) => ({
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

  const { destination } = withdrawal;
  const toContract = isContractAddress(destination);
  let payout = withdrawal.payout;
  if (!toContract) {
    // The wallet may have been created or changed since the withdrawal began.
    const state = await s.chain.accountState(destination);
    if (payout.asset === "DEMOEUR" && !state.trustsDemoeur) {
      throw new ApiError(409, "no_trustline", "The wallet no longer trusts DEMOEUR, so it can't receive this payment.");
    }
    payout = { ...payout, createsAccount: !state.exists };
  }

  await claim(s, id, "paying", assertReadyToPay);
  let sent;
  try {
    // A contract call can't carry a memo, so a passkey wallet's payment
    // can't carry the transfer ID. The withdrawal's record links them.
    sent = toContract
      ? await s.chain.payContract({ destination, amount: payout.amount })
      : await s.chain.pay({ destination, payout, memoId: withdrawal.id });
  } catch (error) {
    await release(s, id);
    throw networkError("payment", error);
  }
  return s.store.update("withdrawals", id, (current) => ({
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

/** A normal (G) account's entry, with its signature checked here first, so a wrong one gets a clear answer. */
async function accountEntry(
  s: Services,
  issued: IssuedChallenge,
  signed: OnchainSignature,
): Promise<xdr.SorobanAuthorizationEntry> {
  if (!("signature" in signed)) {
    throw new ApiError(400, "signature_needed", "Send the wallet's signature of the authorization entry.");
  }
  const { entryXdr, preimageXdr, validUntilLedgerSeq } = issued.authEntry;
  const { signature } = signed;
  if (!verifyAuthEntrySignature({ address: issued.challenge.owner, preimageXdr, signature })) throw badSignature();
  return attachProveControlSignature({
    entryXdr,
    signature,
    validUntilLedgerSeq,
    networkPassphrase: s.config.networkPassphrase,
  });
}

/**
 * A passkey wallet's entry. Only the wallet's own __check_auth can check the
 * signature, and the network runs it with the call; these checks catch an
 * assertion for another challenge first, with a clear answer.
 */
function passkeyEntry(issued: IssuedChallenge, signed: OnchainSignature): xdr.SorobanAuthorizationEntry {
  if (!("passkey" in signed)) {
    throw new ApiError(400, "passkey_needed", "This is a passkey wallet: sign with its passkey, and send the passkey's answer.");
  }
  const { entryXdr, preimageXdr, validUntilLedgerSeq } = issued.authEntry;
  const assertion = signed.passkey;
  if (!clientDataMatches(assertion.clientDataJson, passkeyChallenge(preimageXdr))) {
    throw new ApiError(400, "bad_signature", "The passkey signed something other than this challenge. Sign again.");
  }
  if (!userWasPresent(assertion.authenticatorData)) {
    throw new ApiError(400, "bad_signature", "The passkey's answer doesn't show that you were there to approve it.");
  }
  return attachPasskeySignature({ entryXdr, assertion, validUntilLedgerSeq });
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
  await s.store.update("withdrawals", id, (current) => {
    check(current);
    assertNotBusy(current.busy, s.now());
    return { ...current, busy: { kind, since: s.now().toISOString() } };
  });
}

async function release(s: Services, id: string): Promise<void> {
  await s.store.update("withdrawals", id, (current) => ({ ...current, busy: undefined }));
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
function networkError(what: "proof" | "passkey proof" | "payment" | "wallet", error: unknown): ApiError {
  if (isBusyRpc(error)) return networkBusy();
  const detail = error instanceof Error ? error.message : String(error);
  if (/Error\(Contract, #2\)/.test(detail) && what !== "wallet") {
    return new ApiError(409, "already_on_chain", "This proof is already on Stellar. Ask for a new challenge and sign again.");
  }
  if (what === "passkey proof" && /Error\((Auth|Crypto|Contract)/.test(detail)) {
    // The wallet's __check_auth refused: another passkey, or a changed answer.
    return new ApiError(
      422,
      "wallet_cannot_authorize",
      "The passkey wallet didn't accept this signature. Sign with the passkey that created this wallet, then try again.",
    );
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
  const thing = what === "wallet" ? "new wallet" : what === "passkey proof" ? "proof" : what;
  return new ApiError(502, "network", `Stellar testnet didn't accept the ${thing} (${reason}). Try again.`);
}
