// Generated from the registry contract's wasm by `stellar-js generate`
// (@stellar/stellar-sdk 17.5.0), then fitted to this package by
// scripts/generate-registry-client.mjs. Don't edit it by hand: change the
// contract, rebuild it, and run `npm run generate -w @manifest/sdk`.


    /**
 * Error Enum: Error
 */
export const Error = {
  /**
   * No transfer is committed under this ID.
   */
  1 : { message: "NotFound" },
  /**
   * An exchange, proof or transfer already exists under this key.
   */
  2 : { message: "AlreadyExists" },
  /**
   * No exchange is registered under this ID.
   */
  3 : { message: "UnknownVasp" },
  /**
   * The receiving exchange has already decided on this transfer.
   */
  4 : { message: "AlreadyDecided" },
  /**
   * The account is already linked to an exchange.
   */
  5 : { message: "AccountTaken" },
  /**
   * The exchange is suspended.
   */
  6 : { message: "VaspInactive" }
}

/**
 * An exchange, or another virtual asset service provider (VASP), in the registry.
 */
export interface Vasp {
  /**
   * False while the registry admin has the exchange suspended.
   */
  active: boolean;
  /**
   * Links accounts, commits transfers and decides on them for the exchange.
   */
  admin: string;
  /**
   * Serves the exchange's stellar.toml, which publishes its Travel Rule
   * endpoint and encryption key.
   */
  home_domain: string;
}

/**
 * The public record of one transfer between two exchanges.
 */
export interface TransferRecord {
  /**
   * Ledger time of the commit, in seconds since the Unix epoch.
   */
  committed_at: bigint;
  /**
   * Ledger time of the decision, once there is one.
   */
  decided_at: bigint | null;
  from_vasp: string;
  /**
   * SHA-256 of a random salt followed by the record's canonical JSON. The
   * salt stops anyone from guessing a record by hashing candidates.
   */
  payload_hash: Uint8Array;
  status: TransferStatus;
  to_vasp: string;
}

/**
 * Where a transfer's Travel Rule record stands.
 */
 export type TransferStatus =
  /**
   * The sender committed the record's hash; the receiver hasn't decided yet.
   */
  { tag: "Committed"; values: void } |
  /**
   * The receiver checked the record against the hash and accepted it.
   */
  { tag: "Accepted"; values: void } |
  /**
   * The receiver rejected the record.
   */
  { tag: "Rejected"; values: void };

/**
 * An exchange linked one of its deposit accounts.
 */
export interface AccountLinkedEvent {
  name: "AccountLinked";
  data: {
    vasp_id: string;
    account?: string;
  };
}

/**
 * A wallet's owner proved control of it.
 */
export interface ControlProvedEvent {
  name: "ControlProved";
  data: {
    owner: string;
    nonce?: Uint8Array;
  };
}

/**
 * An exchange joined the registry.
 */
export interface VaspRegisteredEvent {
  name: "VaspRegistered";
  data: {
    id: string;
    admin?: string;
    home_domain?: string;
  };
}

/**
 * The receiving exchange accepted or rejected a transfer.
 */
export interface TransferDecidedEvent {
  name: "TransferDecided";
  data: {
    transfer_id: bigint;
    accepted?: boolean;
  };
}

/**
 * The sending exchange committed the salted hash of a transfer's record.
 */
export interface TransferCommittedEvent {
  name: "TransferCommitted";
  data: {
    transfer_id: bigint;
    from_vasp: string;
    to_vasp: string;
    payload_hash?: Uint8Array;
  };
}

/**
 * The registry admin suspended or reinstated an exchange.
 */
export interface VaspStatusChangedEvent {
  name: "VaspStatusChanged";
  data: {
    id: string;
    active?: boolean;
  };
}
    export type ContractEvent = AccountLinkedEvent | ControlProvedEvent | VaspRegisteredEvent | TransferDecidedEvent | TransferCommittedEvent | VaspStatusChangedEvent;
