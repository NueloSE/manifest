//! The two registry calls the token makes, with the registry's types as its
//! contract spec defines them. They're declared here, not imported from the
//! registry's wasm, so the token builds and tests on its own.

use soroban_sdk::{contractclient, contracttype, Address, BytesN, Env, Symbol};

/// Where a transfer's Travel Rule record stands, as the registry keeps it.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TransferStatus {
    Committed,
    Accepted,
    Rejected,
}

/// The registry's public record of one transfer between two exchanges.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TransferRecord {
    pub from_vasp: Symbol,
    pub to_vasp: Symbol,
    pub payload_hash: BytesN<32>,
    pub status: TransferStatus,
    pub committed_at: u64,
    pub decided_at: Option<u64>,
}

// Only declares the registry calls the token makes: contractclient builds
// RegistryClient from it, and nothing implements the trait itself.
#[allow(dead_code)]
#[contractclient(name = "RegistryClient")]
pub trait Registry {
    /// The exchange `account` belongs to, or None.
    fn vasp_of(env: Env, account: Address) -> Option<Symbol>;
    /// The transfer committed under `transfer_id`. The registry fails the
    /// call (NotFound) when there's none; `try_get_transfer` reads that as Err.
    fn get_transfer(env: Env, transfer_id: u64) -> TransferRecord;
}
