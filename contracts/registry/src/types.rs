use soroban_sdk::{contracttype, Address, BytesN, String, Symbol};

/// An exchange, or another virtual asset service provider (VASP), in the registry.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Vasp {
    /// Links accounts, commits transfers and decides on them for the exchange.
    pub admin: Address,
    /// Serves the exchange's stellar.toml, which publishes its Travel Rule
    /// endpoint and encryption key.
    pub home_domain: String,
    /// False while the registry admin has the exchange suspended.
    pub active: bool,
}

/// Where a transfer's Travel Rule record stands.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TransferStatus {
    /// The sender committed the record's hash; the receiver hasn't decided yet.
    Committed,
    /// The receiver checked the record against the hash and accepted it.
    Accepted,
    /// The receiver rejected the record.
    Rejected,
}

/// The public record of one transfer between two exchanges.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TransferRecord {
    pub from_vasp: Symbol,
    pub to_vasp: Symbol,
    /// SHA-256 of a random salt followed by the record's canonical JSON. The
    /// salt stops anyone from guessing a record by hashing candidates.
    pub payload_hash: BytesN<32>,
    pub status: TransferStatus,
    /// Ledger time of the commit, in seconds since the Unix epoch.
    pub committed_at: u64,
    /// Ledger time of the decision, once there is one.
    pub decided_at: Option<u64>,
}
