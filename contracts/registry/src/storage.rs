//! Storage keys and typed accessors.
//!
//! Every write extends the entry's TTL, and the contract's own, to the network
//! maximum, so records stay live while the registry is in use. An entry that
//! does expire is archived and can be restored, not lost.

use soroban_sdk::{contracttype, Address, BytesN, Env, IntoVal, Symbol, Val};

use crate::types::{TransferRecord, Vasp};

/// About a day of ledgers at five seconds each. A write extends an entry only
/// once its TTL has fallen this far below the maximum, so frequent writes
/// don't each pay for a tiny extension.
const DAY_IN_LEDGERS: u32 = 17_280;

#[contracttype]
#[derive(Clone)]
pub(crate) enum DataKey {
    /// The registry admin, in instance storage.
    Admin,
    /// An exchange, by ID.
    Vasp(Symbol),
    /// The exchange an account belongs to.
    AccountVasp(Address),
    /// Ledger time at which an owner proved control with a nonce.
    Proof(Address, BytesN<32>),
    /// A transfer, by ID.
    Transfer(u64),
}

pub fn admin(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::Admin)
        .expect("the constructor sets the admin")
}

pub fn set_admin(env: &Env, admin: &Address) {
    env.storage().instance().set(&DataKey::Admin, admin);
    extend_instance(env);
}

pub fn vasp(env: &Env, id: &Symbol) -> Option<Vasp> {
    env.storage().persistent().get(&DataKey::Vasp(id.clone()))
}

pub fn set_vasp(env: &Env, id: &Symbol, vasp: &Vasp) {
    write(env, &DataKey::Vasp(id.clone()), vasp);
}

pub fn account_vasp(env: &Env, account: &Address) -> Option<Symbol> {
    env.storage()
        .persistent()
        .get(&DataKey::AccountVasp(account.clone()))
}

pub fn set_account_vasp(env: &Env, account: &Address, vasp_id: &Symbol) {
    write(env, &DataKey::AccountVasp(account.clone()), vasp_id);
}

pub fn has_proof(env: &Env, owner: &Address, nonce: &BytesN<32>) -> bool {
    env.storage()
        .persistent()
        .has(&DataKey::Proof(owner.clone(), nonce.clone()))
}

pub fn set_proof(env: &Env, owner: &Address, nonce: &BytesN<32>, proved_at: u64) {
    write(
        env,
        &DataKey::Proof(owner.clone(), nonce.clone()),
        &proved_at,
    );
}

pub fn transfer(env: &Env, transfer_id: u64) -> Option<TransferRecord> {
    env.storage()
        .persistent()
        .get(&DataKey::Transfer(transfer_id))
}

pub fn has_transfer(env: &Env, transfer_id: u64) -> bool {
    env.storage()
        .persistent()
        .has(&DataKey::Transfer(transfer_id))
}

pub fn set_transfer(env: &Env, transfer_id: u64, record: &TransferRecord) {
    write(env, &DataKey::Transfer(transfer_id), record);
}

fn write<V: IntoVal<Env, Val>>(env: &Env, key: &DataKey, value: &V) {
    let persistent = env.storage().persistent();
    persistent.set(key, value);
    let (threshold, max) = ttl_window(env);
    persistent.extend_ttl(key, threshold, max);
    extend_instance(env);
}

fn extend_instance(env: &Env) {
    let (threshold, max) = ttl_window(env);
    env.storage().instance().extend_ttl(threshold, max);
}

fn ttl_window(env: &Env) -> (u32, u32) {
    let max = env.storage().max_ttl();
    (max.saturating_sub(DAY_IN_LEDGERS), max)
}
