// Story 2, the receiving exchange's side: Exchange B takes the Travel Rule
// records other exchanges send it.
//
//   receiveAtInbox  an envelope: checks the sender's key against the
//                   sender's stellar.toml, opens it, checks the record, and
//                   keeps it. Or a payment notice: checks the payment on
//                   Stellar before believing it.
//   listInbox       each record with what Stellar says now: the committed
//                   hash, the decision, and whether the hash matches
//   decide          accepts or rejects on Stellar. Accepting needs the hash
//                   to match, the record to meet Brazil's rules, and the
//                   beneficiary to be a customer here.

import "server-only";
import {
  DiscoveryError,
  EnvelopeError,
  bytesToHex,
  checkRecord,
  fakeCustomerByAccount,
  isContractError,
  nonTestIds,
  openEnvelope,
  parseEnvelope,
  personName,
  recordParties,
  type TransferRecord,
} from "@manifest/sdk";
import { RECEIVING_PROFILE, isTokenAsset, type InboxEntry, type InboxStatus, type InboxView } from "@/lib/transfer";
import { exchangeById, type ExchangeConfig } from "./config";
import { ApiError, failedOnStellar, transferIdFrom } from "./http";
import { assertNotBusy, type Services } from "./services";
import { StoreConflictError, inboxKey } from "./store";

/** How far back to look for a decision whose answer was lost: about a day of ledgers. */
const LOOKBACK_LEDGERS = 17_280;
/** Most records the console lists. */
const LIST_LIMIT = 20;

export type InboxAnswer =
  | { received: true; transferId: string; payloadHash: string }
  | { paid: true; transferId: string };

/** Takes what another exchange posts to this exchange's Travel Rule endpoint. */
export async function receiveAtInbox(s: Services, vaspId: string, body: unknown): Promise<InboxAnswer> {
  const exchange = receivingExchange(s, vaspId);
  if (typeof body === "object" && body !== null && (body as { type?: unknown }).type === "payment") {
    return receivePayment(s, exchange, body as Record<string, unknown>);
  }

  let envelope;
  try {
    envelope = parseEnvelope(body);
  } catch (error) {
    if (error instanceof EnvelopeError) throw new ApiError(400, error.code, error.message);
    throw error;
  }
  if (envelope.to_vasp !== exchange.id) {
    throw new ApiError(400, "wrong_recipient", `This envelope is for ${envelope.to_vasp}, not ${exchange.id}.`);
  }
  if (envelope.from_vasp === exchange.id) {
    throw new ApiError(400, "own_envelope", "An exchange doesn't send records to itself.");
  }

  // The sender's key comes from its stellar.toml, found through the
  // registry, never from the envelope: only the real sender can seal what
  // opens with it.
  let sender;
  try {
    sender = await s.peers.discover(envelope.from_vasp);
  } catch (error) {
    if (error instanceof DiscoveryError) {
      throw new ApiError(422, "unknown_sender", `Couldn't check who sent this. ${error.message}`);
    }
    throw error;
  }
  let opened;
  try {
    opened = openEnvelope({ envelope, recipientSecretKey: exchange.box.secretKey, senderPublicKey: sender.encryptionKey });
  } catch (error) {
    if (error instanceof EnvelopeError) throw new ApiError(422, error.code, error.message);
    throw error;
  }

  const { record } = opened;
  const realLooking = nonTestIds(record);
  if (realLooking.length > 0) {
    throw new ApiError(
      422,
      "not_test_data",
      `This demo takes test data only, and these IDs don't start with TEST: ${realLooking.join(", ")}.`,
    );
  }
  if (record.transfer.destination !== exchange.keypair.publicKey()) {
    throw new ApiError(422, "wrong_destination", `The record pays ${record.transfer.destination}, which isn't ${exchange.id}'s account.`);
  }
  if (record.transfer.network !== s.config.networkPassphrase) {
    throw new ApiError(422, "wrong_network", "The record is for another Stellar network.");
  }

  const payloadHash = bytesToHex(opened.payloadHash);
  const entry: InboxEntry = {
    vasp: exchange.id,
    transferId: envelope.transfer_id,
    from: envelope.from_vasp,
    receivedAt: s.now().toISOString(),
    envelope,
    record,
    salt: bytesToHex(opened.salt),
    payloadHash,
    senderToml: sender.tomlUrl,
  };
  const key = inboxKey(exchange.id, entry.transferId);
  try {
    await s.store.create("inbox", key, entry);
  } catch (error) {
    if (!(error instanceof StoreConflictError)) throw error;
    // The same record again means an earlier answer was lost; another one is refused.
    const existing = await s.store.get("inbox", key);
    if (existing?.payloadHash !== payloadHash) {
      throw new ApiError(409, "different_record", `${exchange.id} already has a different record for transfer ${entry.transferId}.`);
    }
  }
  return { received: true, transferId: entry.transferId, payloadHash };
}

/** The sender's word that it paid: believed only once the payment checks out on Stellar. */
async function receivePayment(s: Services, exchange: ExchangeConfig, notice: Record<string, unknown>): Promise<InboxAnswer> {
  const transferId = transferIdFrom(notice.transfer_id);
  const txHash = typeof notice.tx_hash === "string" ? notice.tx_hash.toLowerCase() : "";
  if (!/^[0-9a-f]{64}$/.test(txHash)) {
    throw new ApiError(400, "bad_request", "tx_hash must be a transaction hash: 64 hex characters.");
  }
  const key = inboxKey(exchange.id, transferId);
  const entry = await s.store.get("inbox", key);
  if (!entry) throw new ApiError(404, "not_found", `${exchange.id} has no record for transfer ${transferId}.`);
  if (entry.payment) {
    if (entry.payment.txHash === txHash) return { paid: true, transferId };
    throw new ApiError(409, "already_paid", `Transfer ${transferId} is already paid, by another transaction.`);
  }
  if (!entry.decision?.accepted) {
    throw new ApiError(409, "not_accepted", `${exchange.id} hasn't accepted transfer ${transferId}, so it takes no payment for it.`);
  }

  const facts = await s.chain.getPayment(txHash);
  if (!facts) throw new ApiError(404, "no_transaction", "There's no successful transaction with that hash on testnet.");
  const { transfer } = entry.record;
  const toUs = facts.payments.filter((p) => p.to === exchange.keypair.publicKey());
  const mismatch = (message: string) => new ApiError(422, "payment_mismatch", message);
  let payment;
  if (isTokenAsset(transfer.asset)) {
    // A token payment is a contract call, which can't carry a memo: its
    // destination names the transfer, as a muxed address.
    if (toUs.length === 0) throw mismatch(`That transaction pays nothing to ${exchange.id}'s account.`);
    payment = toUs.find((p) => p.muxedId === transferId);
    if (!payment) throw mismatch(`That transaction's payment doesn't name transfer ${transferId} in its destination.`);
  } else {
    if (facts.memoId !== transferId) throw mismatch(`That transaction's memo isn't transfer ${transferId}.`);
    payment = toUs[0];
    if (!payment) throw mismatch(`That transaction pays nothing to ${exchange.id}'s account.`);
  }
  const paid = toStroops(payment.amount);
  if (payment.asset !== transfer.asset || paid === null || paid !== toStroops(transfer.amount)) {
    throw new ApiError(
      422,
      "payment_mismatch",
      `That transaction pays ${payment.amount} ${assetCode(payment.asset)}, but the record says ${transfer.amount} ${assetCode(transfer.asset)}.`,
    );
  }
  // The money must come from an account the registry links to the sender.
  if ((await s.chain.vaspOf(payment.from)) !== entry.from) {
    throw new ApiError(422, "payment_mismatch", `That payment doesn't come from an account the registry links to ${entry.from}.`);
  }

  await s.store.update("inbox", key, (current) => ({
    ...current,
    payment: { txHash, ledger: facts.ledger, at: facts.at, amount: payment.amount, asset: payment.asset },
  }));
  return { paid: true, transferId };
}

/** This exchange's records, newest first, each with what Stellar says now. */
export async function listInbox(s: Services, vaspId: string): Promise<InboxView[]> {
  const exchange = receivingExchange(s, vaspId);
  const entries = (await s.store.list("inbox"))
    .filter((entry) => entry.vasp === exchange.id)
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
    .slice(0, LIST_LIMIT);
  return Promise.all(entries.map(async (entry) => inboxView(entry, await s.chain.getTransfer(entry.transferId))));
}

/** Accepts or rejects a record on Stellar, as the receiving exchange. A decision can't change. */
export async function decide(s: Services, vaspId: string, transferIdValue: unknown, accept: unknown): Promise<InboxView> {
  const exchange = receivingExchange(s, vaspId);
  const transferId = transferIdFrom(transferIdValue);
  if (typeof accept !== "boolean") throw new ApiError(400, "bad_request", "accept must be true or false.");
  const key = inboxKey(exchange.id, transferId);
  const entry = await s.store.get("inbox", key);
  if (!entry) throw new ApiError(404, "not_found", `${exchange.id} has no record for transfer ${transferId}.`);
  if (entry.decision) {
    if (entry.decision.accepted !== accept) throw alreadyDecided(entry.decision.accepted);
    return inboxView(entry, await s.chain.getTransfer(transferId));
  }

  const onchain = await s.chain.getTransfer(transferId);
  if (!onchain) {
    throw new ApiError(
      409,
      "not_committed",
      `${entry.from} hasn't committed this record's hash on Stellar yet. Wait a moment, then try again.`,
    );
  }
  if (accept) assertAcceptable(inboxView(entry, onchain));

  await s.store.update("inbox", key, (current) => {
    if (current.decision) throw alreadyDecided(current.decision.accepted);
    assertNotBusy(current.busy, s.now());
    return { ...current, busy: { kind: "deciding", since: s.now().toISOString() } };
  });
  let decision: NonNullable<InboxEntry["decision"]>;
  try {
    const sent = await s.chain.decide({ exchange: exchange.keypair, transferId, accept });
    decision = { accepted: accept, txHash: sent.hash, ledger: sent.ledger, at: s.now().toISOString() };
  } catch (error) {
    const recovered = isContractError(error, 4) ? await decisionOnStellar(s, transferId) : null;
    if (!recovered) {
      await s.store.update("inbox", key, (current) => ({ ...current, busy: undefined }));
      throw failedOnStellar("decision", error, {
        4: new ApiError(409, "already_decided", "Stellar already has a decision for this transfer. Refresh to see it."),
        6: new ApiError(422, "vasp_inactive", `${exchange.id} is suspended in the registry, so it can't decide.`),
      });
    }
    decision = recovered;
  }
  const updated = await s.store.update("inbox", key, (current) => ({ ...current, decision, busy: undefined }));
  return inboxView(updated, await s.chain.getTransfer(transferId));
}

/** AlreadyDecided: an earlier try may have landed without its answer reaching us. Reads it back. */
async function decisionOnStellar(s: Services, transferId: string): Promise<InboxEntry["decision"] | null> {
  const latest = await s.chain.latestLedger();
  const event = await s.chain.findEvent("transfer_decided", transferId, Math.max(1, latest - LOOKBACK_LEDGERS));
  const accepted = (event?.value as { accepted?: unknown } | null)?.accepted;
  if (!event || typeof accepted !== "boolean") return null;
  return { accepted, txHash: event.txHash, ledger: event.ledger, at: event.at };
}

function assertAcceptable(view: InboxView): void {
  const { checks } = view;
  if (!checks.hashMatches) {
    throw new ApiError(
      422,
      "hash_mismatch",
      "The hash on Stellar doesn't match this record, so it can't be accepted. Reject it instead.",
    );
  }
  const missing = checks.requirements.filter((r) => !r.met).map((r) => r.label);
  if (missing.length > 0) {
    throw new ApiError(
      422,
      "incomplete_record",
      `The record misses what Brazil's rules ask for: ${missing.join("; ")}. Reject it, or ask ${view.from} for the details.`,
    );
  }
  if (!checks.customer.known) {
    throw new ApiError(422, "unknown_beneficiary", `The beneficiary isn't a customer of ${view.vasp}. Reject it instead.`);
  }
}

/** An entry with the registry's record of its transfer, and the checks the console shows. */
export function inboxView(entry: InboxEntry, onchain: TransferRecord | null): InboxView {
  const registry = onchain
    ? {
        status: onchain.status.tag,
        payloadHash: bytesToHex(onchain.payload_hash),
        from: onchain.from_vasp,
        to: onchain.to_vasp,
      }
    : null;
  const hashMatches = registry
    ? registry.payloadHash === entry.payloadHash && registry.from === entry.from && registry.to === entry.vasp
    : null;

  // Is the beneficiary a customer here? Their account number and name must both match.
  const customer = entry.record.ivms101.beneficiary.accountNumber
    .map((account) => fakeCustomerByAccount(entry.vasp, account))
    .find((found) => found !== null);
  const customerName = customer ? `${customer.givenName} ${customer.familyName}` : null;
  const known = customerName !== null && customerName === personName(recordParties(entry.record).beneficiary);

  // The view leaves out the busy flag, which only the server needs.
  const rest: InboxEntry = { ...entry };
  delete rest.busy;
  return {
    ...rest,
    status: inboxStatus(entry, registry?.status ?? null),
    onchain: registry,
    checks: {
      hashMatches,
      requirements: checkRecord(entry.record, RECEIVING_PROFILE),
      customer: { known, name: customerName },
    },
  };
}

function inboxStatus(entry: InboxEntry, onchain: "Committed" | "Accepted" | "Rejected" | null): InboxStatus {
  if (entry.payment) return "paid";
  if (entry.decision) return entry.decision.accepted ? "accepted" : "rejected";
  if (onchain === "Accepted") return "accepted";
  if (onchain === "Rejected") return "rejected";
  return onchain === "Committed" ? "committed" : "received";
}

function receivingExchange(s: Services, vaspId: string): ExchangeConfig {
  const exchange = exchangeById(s.config, vaspId);
  if (!exchange) throw new ApiError(404, "not_found", `This server runs no exchange called ${vaspId}.`);
  return exchange;
}

function alreadyDecided(accepted: boolean): ApiError {
  return new ApiError(
    409,
    "already_decided",
    `This transfer is already ${accepted ? "accepted" : "rejected"} on Stellar, and a decision can't change.`,
  );
}

/** A Stellar amount or a decimal such as "2000.00", in stroops (10^-7). */
function toStroops(amount: string): bigint | null {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(amount);
  return match ? BigInt(match[1]!) * 10_000_000n + BigInt((match[2] ?? "").padEnd(7, "0")) : null;
}

function assetCode(asset: string): string {
  return asset.split(":")[0]!;
}
