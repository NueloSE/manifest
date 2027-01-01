// A transfer between two exchanges (story 2): Ana, at Exchange A in Spain,
// sends euros to her brother Lucas at Exchange B in Brazil, with a Travel
// Rule record. Types and words the server and both consoles share; nothing
// here touches keys or the network, so the pages can import it too.

import type { Envelope, Requirement, TravelRuleRecord } from "@manifest/sdk";

/** Ana's transfer to Lucas in the demo story. */
export const DEFAULT_TRANSFER_EUR = 2_000;

/** Most transfers, and most received records, a console lists: the newest. */
export const CONSOLE_LIST_LIMIT = 20;

/** How the receiving exchange checks a record: Exchange B applies Brazil's rules. */
export const RECEIVING_PROFILE = "br" as const;
/** How the sending exchange checks a record before it sends it: Exchange A applies the EU's. */
export const SENDING_PROFILE = "eu" as const;

/** The demo's two exchanges: short names, and where their consoles are. */
const DEMO_EXCHANGES: Record<string, { name: string; console: string }> = {
  exchange_a: { name: "Exchange A", console: "/exchange-a" },
  exchange_b: { name: "Exchange B", console: "/exchange-b" },
};

/** An exchange's short name; any other exchange shows its registry ID. */
export function exchangeName(id: string): string {
  return DEMO_EXCHANGES[id]?.name ?? id;
}

/** The path of an exchange's console in this app, or null for an exchange this app doesn't run. */
export function exchangeConsole(id: string): string | null {
  return DEMO_EXCHANGES[id]?.console ?? null;
}

/**
 * Whether a record's asset is a token contract's ("CODE:C..."), such as the
 * demo token. A payment in it is a contract call, which can't carry a memo,
 * so it names the transfer in its destination: a muxed address with the
 * transfer ID as muxed ID.
 */
export function isTokenAsset(asset: string): boolean {
  return /^[A-Za-z0-9]{1,12}:C[A-Z2-7]{55}$/.test(asset);
}

/** An asset's code: "TREUR" from "TREUR:G…", and "XLM" from "XLM". */
export function assetCode(asset: string): string {
  return asset.split(":")[0]!;
}

/** A Stellar amount or a decimal such as "2000.00", in stroops (10^-7), or null if it isn't one. */
export function toStroops(amount: string): bigint | null {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(amount);
  return match ? BigInt(match[1]!) * 10_000_000n + BigInt((match[2] ?? "").padEnd(7, "0")) : null;
}

export type TransferStatus = "ready" | "record_sent" | "committed" | "accepted" | "rejected" | "paid";

/** The words both consoles use for each status. */
export const TRANSFER_STATUS_LABELS: Record<TransferStatus, string> = {
  ready: "Ready to send",
  record_sent: "Record sent",
  committed: "Committed",
  accepted: "Accepted",
  rejected: "Rejected",
  paid: "Paid",
};

export interface OnchainStep {
  txHash: string;
  ledger: number;
  at: string;
}

/** The receiving exchange, as the sender found it: registry, then stellar.toml. */
export interface Counterparty {
  id: string;
  /** DOCUMENTATION.ORG_NAME from its stellar.toml. */
  name: string | null;
  homeDomain: string;
  tomlUrl: string;
  endpoint: string;
  /** Its X25519 public key, base64. */
  encryptionKey: string;
}

/** A transfer as the sending exchange keeps it. */
export interface VaspTransfer {
  kind: "vasp";
  /**
   * The transfer ID: a u64 in decimal, the registry key. The payment carries
   * it as the muxed ID of its destination, or as its memo ID for transfers
   * paid in DEMOEUR, before the demo token.
   */
  id: string;
  from: string;
  to: string;
  createdAt: string;
  /** Euros, with 2 decimals. */
  amount: string;
  currency: "EUR";
  /** The receiving exchange's Stellar account, which the payment goes to. */
  destination: string;
  /**
   * What the payment carries, one to one, with 7 decimals: the demo token
   * (TREUR), or DEMOEUR for transfers made before it.
   */
  payout: { asset: "TREUR" | "DEMOEUR"; amount: string };
  /** The fake customers' handles. */
  originator: string;
  beneficiary: string;
  counterparty: Counterparty;
  record: TravelRuleRecord;
  status: TransferStatus;
  /** Sealed once; a retry sends the same envelope, so the hash never changes. */
  sealed?: { payloadHash: string; salt: string; envelope: Envelope; at: string };
  delivery?: { at: string };
  commit?: OnchainStep;
  /** Read from Stellar, not from the other exchange. */
  decision?: { accepted: boolean; txHash: string | null; ledger: number | null; at: string };
  payment?: OnchainStep;
  /** Whether the receiving exchange took the payment notice. */
  paymentNotice?: { delivered: boolean; at: string; error?: string };
  busy?: { kind: "sending" | "paying"; since: string };
}

export type InboxStatus = "received" | "committed" | "accepted" | "rejected" | "paid";

export const INBOX_STATUS_LABELS: Record<InboxStatus, string> = {
  received: "Record received",
  // The sender committed the hash: now the receiving exchange answers.
  committed: "Awaiting decision",
  accepted: "Accepted",
  rejected: "Rejected",
  paid: "Paid",
};

/** A record another exchange sent, as the receiving exchange keeps it. */
export interface InboxEntry {
  /** The receiving exchange's registry ID. */
  vasp: string;
  transferId: string;
  /** The sending exchange's registry ID. */
  from: string;
  receivedAt: string;
  envelope: Envelope;
  record: TravelRuleRecord;
  /** Hex. */
  salt: string;
  /** Recomputed from the record and salt when it arrived, hex. */
  payloadHash: string;
  /** Where the sender's encryption key was found. */
  senderToml: string;
  decision?: { accepted: boolean; txHash: string; ledger: number; at: string };
  /** The payment, checked on Stellar. */
  payment?: OnchainStep & { amount: string; asset: string };
  busy?: { kind: "deciding"; since: string };
}

/** An inbox entry with what Stellar says now, for the receiving exchange's console. */
export interface InboxView extends Omit<InboxEntry, "busy"> {
  status: InboxStatus;
  /** The registry's record of the transfer, or null before the sender commits. */
  onchain: { status: "Committed" | "Accepted" | "Rejected"; payloadHash: string; from: string; to: string } | null;
  checks: {
    /** The hash committed on-chain equals the one recomputed here; null before the commit. */
    hashMatches: boolean | null;
    /** The receiving exchange's rules, one requirement at a time. */
    requirements: Requirement[];
    /** Whether the beneficiary is a customer of this exchange, and who. */
    customer: { known: boolean; name: string | null };
  };
}
