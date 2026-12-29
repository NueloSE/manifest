//! Events. Each one's first topic is its name in snake_case, such as
//! `transfer_committed`, followed by the fields marked `#[topic]`, so an
//! indexer can filter on them. The other fields form the event's data.

use soroban_sdk::{contractevent, Address, BytesN, String, Symbol};

/// An exchange joined the registry.
#[contractevent]
pub struct VaspRegistered {
    #[topic]
    pub id: Symbol,
    pub admin: Address,
    pub home_domain: String,
}

/// The registry admin suspended or reinstated an exchange.
#[contractevent]
pub struct VaspStatusChanged {
    #[topic]
    pub id: Symbol,
    pub active: bool,
}

/// An exchange linked one of its deposit accounts.
#[contractevent]
pub struct AccountLinked {
    #[topic]
    pub vasp_id: Symbol,
    pub account: Address,
}

/// A wallet's owner proved control of it.
#[contractevent]
pub struct ControlProved {
    #[topic]
    pub owner: Address,
    pub nonce: BytesN<32>,
}

/// The sending exchange committed the salted hash of a transfer's record.
#[contractevent]
pub struct TransferCommitted {
    #[topic]
    pub transfer_id: u64,
    #[topic]
    pub from_vasp: Symbol,
    #[topic]
    pub to_vasp: Symbol,
    pub payload_hash: BytesN<32>,
}

/// The receiving exchange accepted or rejected a transfer.
#[contractevent]
pub struct TransferDecided {
    #[topic]
    pub transfer_id: u64,
    pub accepted: bool,
}
