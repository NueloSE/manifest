// A withdrawal from Exchange A to a customer's wallet (story 1), and the
// rules both the server and the page apply to it. Nothing here touches keys
// or the network, so the page can import it too.

import type { AuthEntryKind, OwnershipChallenge } from "@manifest/sdk";

/** Above this many euros, the EU Transfer of Funds Regulation requires a proof of ownership for a self-hosted wallet. */
export const PROOF_THRESHOLD_EUR = 1_000;
/** The most one demo withdrawal can be, so the faucet-funded demo exchange lasts. */
export const MAX_WITHDRAWAL_EUR = 10_000;
/** How long a customer has to sign a challenge. */
export const CHALLENGE_TTL_SECONDS = 10 * 60;
/**
 * Testnet XLM stands in for euros on the own-wallet path at this demo rate
 * (1 XLM per €100), so a €1,500 withdrawal pays 15 XLM. Not a market price.
 */
export const DEMO_EUR_PER_XLM = 100;

export type WithdrawalStatus = "waiting_for_proof" | "no_proof_needed" | "proved" | "paid";

/** The words every screen uses for each status. */
export const STATUS_LABELS: Record<WithdrawalStatus, string> = {
  waiting_for_proof: "Waiting for proof",
  no_proof_needed: "No proof needed",
  proved: "Proved",
  paid: "Paid",
};

export type ProofMethod = "message" | "onchain";

export interface Payout {
  /** DEMOEUR when the wallet trusts it, otherwise test XLM. */
  asset: "DEMOEUR" | "XLM";
  /** In the asset's units, with 7 decimals, as Stellar writes amounts. */
  amount: string;
  /** True when the wallet doesn't exist yet, so the payment creates it. */
  createsAccount: boolean;
}

export interface IssuedChallenge {
  challenge: OwnershipChallenge;
  /** SHA-256 of the challenge's canonical JSON, hex. */
  nonce: string;
  /** The SEP-53 text to sign; null for contract accounts, which can't sign messages. */
  message: string | null;
  /** The prove_control authorization entry the wallet signs for the on-chain method. */
  authEntry: { entryXdr: string; preimageXdr: string; validUntilLedgerSeq: number; kind: AuthEntryKind };
  issuedAt: string;
}

export type Proof =
  | { method: "message"; signature: string; at: string }
  | { method: "onchain"; txHash: string; ledger: number; at: string };

export interface Withdrawal {
  /** The transfer ID: a u64 in decimal, and the payment's memo ID. */
  id: string;
  exchange: string;
  createdAt: string;
  /** Euros, with 2 decimals. */
  amount: string;
  currency: "EUR";
  destination: string;
  proofRequired: boolean;
  status: WithdrawalStatus;
  payout: Payout;
  challenge?: IssuedChallenge;
  proof?: Proof;
  payment?: { txHash: string; ledger: number; at: string };
  /** Set while a proof or payment is on its way to the network. */
  busy?: { kind: "proving" | "paying"; since: string };
}

/**
 * Reads a euro amount such as "1500", "1500.5" or 1500 into whole cents.
 * Returns null unless it's positive, has at most 2 decimals and is at most
 * MAX_WITHDRAWAL_EUR.
 */
export function parseEuroCents(value: unknown): number | null {
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string") return null;
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return cents > 0 && cents <= MAX_WITHDRAWAL_EUR * 100 ? cents : null;
}

/** Cents as a plain decimal with 2 places, such as "1500.00". */
export function centsToEuros(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

/** Whether a withdrawal of this many cents needs a proof of ownership: strictly above €1,000. */
export function proofRequired(cents: number): boolean {
  return cents > PROOF_THRESHOLD_EUR * 100;
}

/**
 * Whether an address is a contract (C...) account, such as a passkey wallet.
 * The server checks the checksum when a withdrawal starts; this only tells
 * the two kinds apart, so the page needn't load the Stellar SDK for it.
 */
export function isContractAddress(address: string): boolean {
  return /^C[A-Z2-7]{55}$/.test(address);
}

/** A Stellar amount such as "1500.0000000" in stroops (10^-7 units). Throws for anything else. */
export function amountToStroops(amount: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(amount);
  if (!match) throw new TypeError(`Not a Stellar amount: ${amount}`);
  return BigInt(match[1]!) * 10_000_000n + BigInt((match[2] ?? "").padEnd(7, "0"));
}

/** Stroops (10^-7 units) as a Stellar amount string with 7 decimals. */
export function stroopsToAmount(stroops: bigint): string {
  const whole = stroops / 10_000_000n;
  const fraction = (stroops % 10_000_000n).toString().padStart(7, "0");
  return `${whole}.${fraction}`;
}

/** What the wallet receives for a withdrawal of `cents`: DEMOEUR one to one, or XLM at the demo rate. */
export function payoutFor(cents: number, asset: Payout["asset"], createsAccount: boolean): Payout {
  // 1 cent is 0.01 DEMOEUR (100,000 stroops), or 0.0001 XLM at €100 per XLM (1,000 stroops).
  const stroopsPerCent = asset === "DEMOEUR" ? 100_000n : 10_000_000n / BigInt(DEMO_EUR_PER_XLM * 100);
  return { asset, amount: stroopsToAmount(BigInt(cents) * stroopsPerCent), createsAccount };
}

/** A testnet explorer link for a transaction, account or contract. */
export function explorerUrl(kind: "tx" | "account" | "contract", id: string): string {
  return `https://stellar.expert/explorer/testnet/${kind}/${id}`;
}
