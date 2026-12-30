//! Storage keys and typed accessors.
//!
//! Balances and paid transfers are persistent: every write extends the entry,
//! and the contract's own instance, to the network maximum. Allowances are
//! temporary and live until the ledger their owner chose.

use soroban_sdk::{contracttype, panic_with_error, Address, Env, IntoVal, Val};

use crate::Error;

/// About a day of ledgers at five seconds each. A write extends an entry only
/// once its TTL has fallen this far below the maximum.
const DAY_IN_LEDGERS: u32 = 17_280;

#[contracttype]
#[derive(Clone)]
enum DataKey {
    /// The admin, who mints, in instance storage.
    Admin,
    /// The registry the token asks, in instance storage.
    Registry,
    /// An account's balance.
    Balance(Address),
    /// What a spender may move from an account, until a ledger.
    Allowance(Address, Address),
    /// A transfer paid from one exchange to another, by transfer ID.
    Paid(u64),
}

#[contracttype]
#[derive(Clone)]
pub struct AllowanceValue {
    pub amount: i128,
    pub live_until_ledger: u32,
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

pub fn registry(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::Registry)
        .expect("the constructor sets the registry")
}

pub fn set_registry(env: &Env, registry: &Address) {
    env.storage().instance().set(&DataKey::Registry, registry);
    extend_instance(env);
}

pub fn balance(env: &Env, id: &Address) -> i128 {
    env.storage()
        .persistent()
        .get(&DataKey::Balance(id.clone()))
        .unwrap_or(0)
}

pub fn add_balance(env: &Env, id: &Address, amount: i128) {
    write(
        env,
        &DataKey::Balance(id.clone()),
        &(balance(env, id) + amount),
    );
}

pub fn spend_balance(env: &Env, id: &Address, amount: i128) {
    let balance = balance(env, id);
    if balance < amount {
        panic_with_error!(env, Error::InsufficientBalance);
    }
    write(env, &DataKey::Balance(id.clone()), &(balance - amount));
}

/// What `spender` may move from `from` now: nothing once the allowance has ended.
pub fn allowance(env: &Env, from: &Address, spender: &Address) -> AllowanceValue {
    let key = DataKey::Allowance(from.clone(), spender.clone());
    match env.storage().temporary().get::<_, AllowanceValue>(&key) {
        Some(value) if value.live_until_ledger >= env.ledger().sequence() => value,
        _ => AllowanceValue {
            amount: 0,
            live_until_ledger: 0,
        },
    }
}

pub fn set_allowance(
    env: &Env,
    from: &Address,
    spender: &Address,
    amount: i128,
    live_until_ledger: u32,
) {
    let now = env.ledger().sequence();
    if amount > 0 && live_until_ledger < now {
        panic_with_error!(env, Error::PastExpiration);
    }
    let key = DataKey::Allowance(from.clone(), spender.clone());
    let temporary = env.storage().temporary();
    temporary.set(
        &key,
        &AllowanceValue {
            amount,
            live_until_ledger,
        },
    );
    if amount > 0 {
        let live_for = live_until_ledger - now;
        temporary.extend_ttl(&key, live_for, live_for);
    }
    extend_instance(env);
}

pub fn spend_allowance(env: &Env, from: &Address, spender: &Address, amount: i128) {
    let current = allowance(env, from, spender);
    if current.amount < amount {
        panic_with_error!(env, Error::InsufficientAllowance);
    }
    if amount > 0 {
        set_allowance(
            env,
            from,
            spender,
            current.amount - amount,
            current.live_until_ledger,
        );
    }
}

pub fn is_paid(env: &Env, transfer_id: u64) -> bool {
    env.storage().persistent().has(&DataKey::Paid(transfer_id))
}

pub fn set_paid(env: &Env, transfer_id: u64) {
    write(env, &DataKey::Paid(transfer_id), &true);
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
