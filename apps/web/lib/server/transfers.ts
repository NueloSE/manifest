// Story 2, Exchange A's side: Ana sends euros to her brother Lucas, who is a
// customer of Exchange B.
//
//   createTransfer   checks that the destination belongs to a registered
//                    exchange, finds that exchange (the registry, then its
//                    stellar.toml) and builds the Travel Rule record
//   sendTransfer     seals the record for that exchange, posts it to its
//                    endpoint, then commits the salted hash on Stellar
//   refreshTransfer  reads the other exchange's decision from Stellar, not
//                    from the other exchange
//   payTransfer      once Stellar says accepted, pays through the demo token,
//                    which checks the registry itself, with the transfer ID
//                    as muxed ID, then tells the other exchange which transaction

import "server-only";
import { StrKey } from "@stellar/stellar-sdk";
import {
  DEMO_TOKEN_ERRORS,
  DiscoveryError,
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  fakeCustomersOf,
  fakeTransferRecord,
  hexToBytes,
  isContractError,
  missingFields,
  sealRecord,
  type FakeCustomer,
} from "@manifest/sdk";
import { DEFAULT_TRANSFER_EUR, SENDING_PROFILE, type OnchainStep, type VaspTransfer } from "@/lib/transfer";
import { centsToEuros, parseEuroCents, stroopsToAmount } from "@/lib/withdrawal";
import { ApiError, failedOnStellar } from "./http";
import { PeerError } from "./peers";
import { assertNotBusy, randomTransferId, type Services } from "./services";

/** How far back to look for a commit whose answer was lost: about a day of ledgers. */
const LOOKBACK_LEDGERS = 17_280;
/** Most transfers the console lists. */
const LIST_LIMIT = 20;

/** The transfer as the API returns it. */
export function transferView(transfer: VaspTransfer): VaspTransfer {
  const view = { ...transfer };
  delete view.busy;
  return view;
}

export async function getVaspTransfer(s: Services, id: string): Promise<VaspTransfer> {
  const transfer = await s.store.get("transfers", id);
  if (!transfer) throw new ApiError(404, "not_found", `There is no transfer ${id}.`);
  return transfer;
}

/**
 * Exchange A's transfers to other exchanges, newest first, each with its
 * latest decision from Stellar. If Stellar can't be read, a transfer is
 * listed as saved, and the next call tries again.
 */
export async function listTransfers(s: Services): Promise<VaspTransfer[]> {
  const transfers = (await s.store.list("transfers"))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, LIST_LIMIT);
  return Promise.all(transfers.map((transfer) => refreshTransfer(s, transfer).catch(() => transfer)));
}

export async function createTransfer(
  s: Services,
  input: { amount?: unknown; originator?: unknown; beneficiary?: unknown; destination?: unknown },
): Promise<VaspTransfer> {
  const from = s.config.exchangeA;
  const cents = parseEuroCents(input.amount ?? String(DEFAULT_TRANSFER_EUR));
  if (cents === null) {
    throw new ApiError(400, "bad_amount", "Enter an amount from €0.01 to €10,000, with at most 2 decimals.");
  }
  const originator = customerOf(from.id, input.originator ?? "ana", "originator");
  const destination =
    typeof input.destination === "string" && input.destination.trim()
      ? input.destination.trim()
      : s.config.exchangeB.keypair.publicKey();
  if (!StrKey.isValidEd25519PublicKey(destination)) {
    throw new ApiError(400, "bad_destination", "Enter a Stellar account address: 56 characters starting with G.");
  }

  // 1. Who is on the other side? The registry knows which exchange linked the address.
  const to = await s.chain.vaspOf(destination);
  if (to === null) {
    throw new ApiError(
      422,
      "self_hosted",
      "No exchange has linked this address, so it's a self-hosted wallet. Withdraw to it from Ana's page, with a proof of ownership.",
    );
  }
  if (to === from.id) {
    throw new ApiError(422, "own_account", "This address is Exchange A's own account. Pick an account at another exchange.");
  }
  const beneficiary = customerOf(to, input.beneficiary ?? fakeCustomersOf(to)[0]?.handle, "beneficiary");

  // 2. Where does it take records, and with what key? Its stellar.toml says.
  let counterparty;
  try {
    counterparty = await s.peers.discover(to);
  } catch (error) {
    if (error instanceof DiscoveryError) {
      throw new ApiError(502, "discovery_failed", `Couldn't find ${to}'s Travel Rule details. ${error.message}`);
    }
    throw error;
  }

  // 3. The record, checked against the rules Exchange A works under.
  const id = randomTransferId();
  const amount = centsToEuros(cents);
  const record = fakeTransferRecord({
    transfer: {
      transferId: id,
      originatingVasp: from.id,
      beneficiaryVasp: to,
      amount,
      asset: `${s.config.demoToken.code}:${s.config.demoToken.contractId}`,
      destination,
      network: s.config.networkPassphrase,
    },
    sourceAccount: from.keypair.publicKey(),
    originator: originator.handle,
    beneficiary: beneficiary.handle,
    beneficiaryVasp: { legalName: counterparty.orgName ?? to },
  });
  const missing = missingFields(record, SENDING_PROFILE);
  if (missing.length > 0) {
    throw new ApiError(422, "incomplete_record", `The record misses what the EU's rules ask for: ${missing.join("; ")}.`);
  }

  const transfer: VaspTransfer = {
    kind: "vasp",
    id,
    from: from.id,
    to,
    createdAt: s.now().toISOString(),
    amount,
    currency: "EUR",
    destination,
    // 1 cent is 0.01 TREUR: 100,000 stroops.
    payout: { asset: "TREUR", amount: stroopsToAmount(BigInt(cents) * 100_000n) },
    originator: originator.handle,
    beneficiary: beneficiary.handle,
    counterparty: {
      id: to,
      name: counterparty.orgName,
      homeDomain: counterparty.homeDomain,
      tomlUrl: counterparty.tomlUrl,
      endpoint: counterparty.endpoint,
      encryptionKey: bytesToBase64(counterparty.encryptionKey),
    },
    record,
    status: "ready",
  };
  await s.store.create("transfers", id, transfer);
  return transfer;
}

/**
 * Seals the record (once), posts it to the other exchange, then commits its
 * hash on Stellar. Each step is skipped if it's done, so a retry after a
 * failure picks up where it stopped.
 */
export async function sendTransfer(s: Services, id: string): Promise<VaspTransfer> {
  let transfer = await getVaspTransfer(s, id);
  if (transfer.commit) return transfer;

  transfer = await s.store.update("transfers", id, (current) => {
    assertNotBusy(current.busy, s.now());
    // Sealed once and kept: a retry sends the same envelope, so the hash
    // committed is always the hash of what was delivered.
    const sealed = current.sealed ?? seal(s, current);
    return { ...current, sealed, busy: { kind: "sending", since: s.now().toISOString() } };
  });

  try {
    if (!transfer.delivery) {
      await deliver(s, transfer);
      transfer = await s.store.update("transfers", id, (current) => ({
        ...current,
        status: current.status === "ready" ? "record_sent" : current.status,
        delivery: { at: s.now().toISOString() },
      }));
    }
    if (!transfer.commit) {
      const commit = await commitHash(s, transfer);
      transfer = await s.store.update("transfers", id, (current) => ({
        ...current,
        status: current.status === "ready" || current.status === "record_sent" ? "committed" : current.status,
        commit,
      }));
    }
  } finally {
    transfer = await s.store.update("transfers", id, (current) => ({ ...current, busy: undefined }));
  }
  return transfer;
}

function seal(s: Services, transfer: VaspTransfer): NonNullable<VaspTransfer["sealed"]> {
  const sealed = sealRecord({
    record: transfer.record,
    senderSecretKey: s.config.exchangeA.box.secretKey,
    recipientPublicKey: base64ToBytes(transfer.counterparty.encryptionKey)!,
  });
  return {
    payloadHash: bytesToHex(sealed.payloadHash),
    salt: bytesToHex(sealed.salt),
    envelope: sealed.envelope,
    at: s.now().toISOString(),
  };
}

async function deliver(s: Services, transfer: VaspTransfer): Promise<void> {
  const who = transfer.counterparty.name ?? transfer.to;
  let answer: unknown;
  try {
    answer = await s.peers.post(transfer.counterparty.endpoint, transfer.sealed!.envelope);
  } catch (error) {
    if (error instanceof PeerError) {
      throw error.code === "refused"
        ? new ApiError(502, "record_refused", `${who} refused the record: ${error.message}`)
        : new ApiError(502, "peer_unreachable", error.message);
    }
    throw error;
  }
  // The other side recomputes the hash from what it decrypted: it must be ours.
  const theirs = (answer as { payloadHash?: unknown } | null)?.payloadHash;
  if (theirs !== transfer.sealed!.payloadHash) {
    throw new ApiError(502, "hash_disagrees", `${who} took the record but computed a different hash, so Exchange A won't commit it.`);
  }
}

async function commitHash(s: Services, transfer: VaspTransfer): Promise<OnchainStep> {
  const { payloadHash } = transfer.sealed!;
  try {
    const sent = await s.chain.commit({
      exchange: s.config.exchangeA.keypair,
      transferId: transfer.id,
      fromVasp: transfer.from,
      toVasp: transfer.to,
      payloadHash: hexToBytes(payloadHash)!,
    });
    return { txHash: sent.hash, ledger: sent.ledger, at: s.now().toISOString() };
  } catch (error) {
    if (!isContractError(error, 2)) {
      throw failedOnStellar("commit", error, {
        3: new ApiError(422, "unknown_vasp", "One of the exchanges isn't in the registry, so the hash can't be committed."),
        6: new ApiError(422, "vasp_inactive", "One of the exchanges is suspended in the registry, so the hash can't be committed."),
      });
    }
  }
  // AlreadyExists: an earlier try may have landed without its answer reaching
  // us. It's ours if Stellar holds our hash for this pair of exchanges.
  const onchain = await s.chain.getTransfer(transfer.id);
  if (
    !onchain ||
    bytesToHex(onchain.payload_hash) !== payloadHash ||
    onchain.from_vasp !== transfer.from ||
    onchain.to_vasp !== transfer.to
  ) {
    throw new ApiError(409, "id_taken", `Transfer ID ${transfer.id} is already committed on Stellar, with another record.`);
  }
  const latest = await s.chain.latestLedger();
  const event = await s.chain.findEvent("transfer_committed", transfer.id, Math.max(1, latest - LOOKBACK_LEDGERS));
  if (!event) {
    throw new ApiError(502, "commit_unconfirmed", "Stellar has this hash, but its transaction isn't visible yet. Try again in a moment.");
  }
  return { txHash: event.txHash, ledger: event.ledger, at: event.at };
}

/** If the transfer awaits a decision, reads it from the registry and records it. */
export async function refreshTransfer(s: Services, transfer: VaspTransfer): Promise<VaspTransfer> {
  if (transfer.status !== "committed" || transfer.decision || !transfer.commit) return transfer;
  const onchain = await s.chain.getTransfer(transfer.id);
  const tag = onchain?.status.tag;
  if (tag !== "Accepted" && tag !== "Rejected") return transfer;

  const accepted = tag === "Accepted";
  // The decision's transaction, for its link; the status alone is enough to go on.
  const event = await s.chain.findEvent("transfer_decided", transfer.id, transfer.commit.ledger).catch(() => null);
  const decidedAt = onchain?.decided_at ? new Date(Number(onchain.decided_at) * 1000).toISOString() : s.now().toISOString();
  const decision = {
    accepted,
    txHash: event?.txHash ?? null,
    ledger: event?.ledger ?? null,
    at: event?.at ?? decidedAt,
  };
  return s.store.update("transfers", transfer.id, (current) =>
    current.status === "committed" ? { ...current, status: accepted ? "accepted" : "rejected", decision } : current,
  );
}

/**
 * Pays an accepted transfer from Exchange A's account, then tells the other
 * exchange the transaction's hash. The registry, not the other exchange's
 * word, says whether to pay: Exchange A asks it first, and the demo token
 * asks it again on-chain and refuses to pay a transfer it doesn't show as
 * accepted. The token payment names the transfer ID as the muxed ID of its
 * destination; a transfer made before the token pays DEMOEUR with the
 * transfer ID as memo ID.
 */
export async function payTransfer(s: Services, id: string): Promise<VaspTransfer> {
  let transfer = await refreshTransfer(s, await getVaspTransfer(s, id));
  if (transfer.status === "paid") {
    // Paid already; retell the other exchange if it didn't hear the first time.
    if (transfer.paymentNotice?.delivered) return transfer;
    const paymentNotice = await notify(s, transfer);
    return s.store.update("transfers", id, (current) => ({ ...current, paymentNotice }));
  }
  assertCanPay(transfer);
  if (!(await s.chain.isCleared(id))) {
    throw new ApiError(409, "not_cleared", "Stellar doesn't show this transfer as accepted, so Exchange A won't pay it yet.");
  }

  await s.store.update("transfers", id, (current) => {
    assertCanPay(current);
    assertNotBusy(current.busy, s.now());
    return { ...current, busy: { kind: "paying", since: s.now().toISOString() } };
  });
  let sent: { hash: string; ledger: number };
  try {
    sent =
      transfer.payout.asset === "TREUR"
        ? await s.chain.payToken({ destination: transfer.destination, transferId: id, amount: transfer.payout.amount })
        : await s.chain.pay({
            destination: transfer.destination,
            payout: { asset: "DEMOEUR", amount: transfer.payout.amount, createsAccount: false },
            memoId: id,
          });
  } catch (error) {
    // AlreadyPaid: an earlier try may have landed without its answer reaching us.
    const recovered =
      transfer.payout.asset === "TREUR" && isContractError(error, DEMO_TOKEN_ERRORS.AlreadyPaid)
        ? await s.chain
            .findTokenPayment({ destination: transfer.destination, transferId: id, fromLedger: transfer.commit?.ledger ?? 1 })
            .catch(() => null)
        : null;
    if (!recovered) {
      await s.store.update("transfers", id, (current) => ({ ...current, busy: undefined }));
      throw failedOnStellar("payment", error, tokenRefusals(transfer));
    }
    sent = { hash: recovered.txHash, ledger: recovered.ledger };
  }
  transfer = await s.store.update("transfers", id, (current) => ({
    ...current,
    status: "paid",
    payment: { txHash: sent.hash, ledger: sent.ledger, at: s.now().toISOString() },
    busy: undefined,
  }));

  const paymentNotice = await notify(s, transfer);
  return s.store.update("transfers", id, (current) => ({ ...current, paymentNotice }));
}

/** Tells the other exchange which transaction paid it. It checks the payment on Stellar before believing it. */
async function notify(s: Services, transfer: VaspTransfer): Promise<NonNullable<VaspTransfer["paymentNotice"]>> {
  const at = s.now().toISOString();
  try {
    await s.peers.post(transfer.counterparty.endpoint, {
      type: "payment",
      transfer_id: transfer.id,
      from_vasp: transfer.from,
      tx_hash: transfer.payment!.txHash,
    });
    return { delivered: true, at };
  } catch (error) {
    return { delivered: false, at, error: error instanceof Error ? error.message : String(error) };
  }
}

/** What the demo token's refusals mean for this transfer, in words. */
function tokenRefusals(transfer: VaspTransfer): Record<number, ApiError> {
  if (transfer.payout.asset !== "TREUR") return {};
  const who = transfer.counterparty.name ?? transfer.to;
  return {
    [DEMO_TOKEN_ERRORS.NotCleared]: new ApiError(
      409,
      "not_cleared",
      `The demo token asked the registry and refused: Stellar doesn't show this transfer to ${who} as accepted.`,
    ),
    [DEMO_TOKEN_ERRORS.AlreadyPaid]: new ApiError(
      409,
      "already_paid",
      "The demo token has already paid this transfer, but that payment isn't visible yet. Try again in a moment.",
    ),
    [DEMO_TOKEN_ERRORS.WrongExchanges]: new ApiError(
      409,
      "wrong_exchanges",
      `The registry has transfer ${transfer.id} between other exchanges, so the demo token won't pay it to ${who}.`,
    ),
    [DEMO_TOKEN_ERRORS.InsufficientBalance]: new ApiError(
      502,
      "float_empty",
      "Exchange A has run out of TREUR. Run `npm run setup` to top it up, then try again.",
    ),
  };
}

function assertCanPay(transfer: VaspTransfer): void {
  const who = transfer.counterparty.name ?? transfer.to;
  switch (transfer.status) {
    case "accepted":
      return;
    case "paid":
      throw new ApiError(409, "already_paid", "This transfer is already paid.");
    case "rejected":
      throw new ApiError(409, "rejected", `${who} rejected this transfer on Stellar, so Exchange A won't pay it.`);
    case "committed":
      throw new ApiError(409, "not_accepted", `${who} hasn't accepted this transfer on Stellar yet.`);
    default:
      throw new ApiError(409, "not_sent", "Send the Travel Rule record first.");
  }
}

function customerOf(vasp: string, handle: unknown, role: "originator" | "beneficiary"): FakeCustomer {
  const customers = fakeCustomersOf(vasp);
  const found = customers.find((customer) => customer.handle === handle);
  if (!found) {
    const names = customers.map((customer) => customer.handle).join(", ") || "none";
    throw new ApiError(400, `bad_${role}`, `Pick the ${role} from ${vasp}'s demo customers: ${names}.`);
  }
  return found;
}
