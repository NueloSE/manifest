#![no_std]
//! Manifest registry: the public record for Travel Rule transfers on Stellar.
//!
//! The registry lists exchanges (VASPs) and the accounts they control, records
//! that a wallet's owner proved control of it, and keeps each transfer's salted
//! hash and the receiving exchange's decision. It never holds personal data:
//! records travel encrypted between exchanges, and only their salted hashes
//! come here.

mod error;
mod events;
mod storage;
mod types;

pub use error::Error;
pub use events::{
    AccountLinked, ControlProved, TransferCommitted, TransferDecided, VaspRegistered,
    VaspStatusChanged,
};
pub use types::{TransferRecord, TransferStatus, Vasp};

use soroban_sdk::{contract, contractimpl, Address, BytesN, Env, String, Symbol};

#[contract]
pub struct Registry;

#[contractimpl]
impl Registry {
    /// Sets the registry admin, who adds and suspends exchanges. Runs once, at
    /// deploy time.
    pub fn __constructor(env: Env, admin: Address) {
        storage::set_admin(&env, &admin);
    }

    /// The registry admin.
    pub fn admin(env: Env) -> Address {
        storage::admin(&env)
    }

    /// Adds an exchange under `id`, run by `admin`, with its stellar.toml
    /// served from `home_domain`. Only the registry admin can add exchanges.
    pub fn register_vasp(
        env: Env,
        id: Symbol,
        admin: Address,
        home_domain: String,
    ) -> Result<(), Error> {
        storage::admin(&env).require_auth();
        if storage::vasp(&env, &id).is_some() {
            return Err(Error::AlreadyExists);
        }
        let vasp = Vasp {
            admin: admin.clone(),
            home_domain: home_domain.clone(),
            active: true,
        };
        storage::set_vasp(&env, &id, &vasp);
        VaspRegistered {
            id,
            admin,
            home_domain,
        }
        .publish(&env);
        Ok(())
    }

    /// Suspends an exchange (`active` false) or reinstates it. A suspended
    /// exchange can't link accounts, or send, receive or decide on transfers.
    /// Only the registry admin can do this.
    pub fn set_vasp_active(env: Env, id: Symbol, active: bool) -> Result<(), Error> {
        storage::admin(&env).require_auth();
        let mut vasp = storage::vasp(&env, &id).ok_or(Error::UnknownVasp)?;
        vasp.active = active;
        storage::set_vasp(&env, &id, &vasp);
        VaspStatusChanged { id, active }.publish(&env);
        Ok(())
    }

    /// The exchange registered under `id`.
    pub fn get_vasp(env: Env, id: Symbol) -> Result<Vasp, Error> {
        storage::vasp(&env, &id).ok_or(Error::UnknownVasp)
    }

    /// Links `account` to the exchange as one of its deposit accounts. The
    /// exchange's admin and the account itself must both authorize, so an
    /// exchange can't claim a wallet it doesn't control.
    pub fn add_account(env: Env, vasp_id: Symbol, account: Address) -> Result<(), Error> {
        let vasp = active_vasp(&env, &vasp_id)?;
        vasp.admin.require_auth();
        if account != vasp.admin {
            account.require_auth();
        }
        if storage::account_vasp(&env, &account).is_some() {
            return Err(Error::AccountTaken);
        }
        storage::set_account_vasp(&env, &account, &vasp_id);
        AccountLinked { vasp_id, account }.publish(&env);
        Ok(())
    }

    /// The exchange that `account` belongs to, or `None` for a wallet no
    /// exchange has linked, such as a self-hosted one.
    pub fn vasp_of(env: Env, account: Address) -> Option<Symbol> {
        storage::account_vasp(&env, &account)
    }

    /// Records that `owner` authorized this call for this `nonce`, which
    /// proves control of the wallet. A normal account authorizes with its
    /// signature; a smart (C) account runs its own `__check_auth`, so passkey
    /// and multisig wallets work unchanged. Anyone can submit the call and pay
    /// its fee.
    pub fn prove_control(env: Env, owner: Address, nonce: BytesN<32>) -> Result<(), Error> {
        owner.require_auth();
        if storage::has_proof(&env, &owner, &nonce) {
            return Err(Error::AlreadyExists);
        }
        storage::set_proof(&env, &owner, &nonce, env.ledger().timestamp());
        ControlProved { owner, nonce }.publish(&env);
        Ok(())
    }

    /// Whether `owner` has proved control for `nonce`.
    pub fn has_proof(env: Env, owner: Address, nonce: BytesN<32>) -> bool {
        storage::has_proof(&env, &owner, &nonce)
    }

    /// Commits the salted hash of the Travel Rule record that `from_vasp`
    /// sent to `to_vasp` off-chain. Only the sending exchange's admin can
    /// commit. The record itself never comes on-chain.
    pub fn commit(
        env: Env,
        transfer_id: u64,
        from_vasp: Symbol,
        to_vasp: Symbol,
        payload_hash: BytesN<32>,
    ) -> Result<(), Error> {
        active_vasp(&env, &from_vasp)?.admin.require_auth();
        active_vasp(&env, &to_vasp)?;
        if storage::has_transfer(&env, transfer_id) {
            return Err(Error::AlreadyExists);
        }
        let record = TransferRecord {
            from_vasp: from_vasp.clone(),
            to_vasp: to_vasp.clone(),
            payload_hash: payload_hash.clone(),
            status: TransferStatus::Committed,
            committed_at: env.ledger().timestamp(),
            decided_at: None,
        };
        storage::set_transfer(&env, transfer_id, &record);
        TransferCommitted {
            transfer_id,
            from_vasp,
            to_vasp,
            payload_hash,
        }
        .publish(&env);
        Ok(())
    }

    /// Accepts or rejects a committed transfer, once. Only the receiving
    /// exchange's admin can decide, after checking the record it received
    /// against the committed hash.
    pub fn decide(env: Env, transfer_id: u64, accept: bool) -> Result<(), Error> {
        let mut record = storage::transfer(&env, transfer_id).ok_or(Error::NotFound)?;
        active_vasp(&env, &record.to_vasp)?.admin.require_auth();
        if record.status != TransferStatus::Committed {
            return Err(Error::AlreadyDecided);
        }
        record.status = if accept {
            TransferStatus::Accepted
        } else {
            TransferStatus::Rejected
        };
        record.decided_at = Some(env.ledger().timestamp());
        storage::set_transfer(&env, transfer_id, &record);
        TransferDecided {
            transfer_id,
            accepted: accept,
        }
        .publish(&env);
        Ok(())
    }

    /// The transfer committed under `transfer_id`.
    pub fn get_transfer(env: Env, transfer_id: u64) -> Result<TransferRecord, Error> {
        storage::transfer(&env, transfer_id).ok_or(Error::NotFound)
    }

    /// Whether the receiving exchange accepted the transfer.
    pub fn is_cleared(env: Env, transfer_id: u64) -> bool {
        storage::transfer(&env, transfer_id)
            .is_some_and(|record| record.status == TransferStatus::Accepted)
    }
}

/// The exchange registered under `id`, as long as it isn't suspended.
fn active_vasp(env: &Env, id: &Symbol) -> Result<Vasp, Error> {
    let vasp = storage::vasp(env, id).ok_or(Error::UnknownVasp)?;
    if !vasp.active {
        return Err(Error::VaspInactive);
    }
    Ok(vasp)
}

#[cfg(test)]
extern crate std;

#[cfg(test)]
mod test;
