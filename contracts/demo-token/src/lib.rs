#![no_std]
//! Manifest demo token: a SEP-41 token that makes the Travel Rule an
//! on-chain rule.
//!
//! A payment from one exchange's account to another's, as the registry links
//! them, has to name its transfer: it goes to the receiving exchange's muxed
//! address (`M…`), with the transfer ID as the muxed ID. The token moves the
//! money only if the registry shows that transfer as accepted, between these
//! same two exchanges, and only once. Every other payment, such as a
//! withdrawal to a customer's own wallet, moves as in any token.
//!
//! The token doesn't check the amount: the registry keeps only the record's
//! salted hash, so the receiving exchange checks the amount against the
//! record it holds.

mod error;
mod registry;
mod storage;

#[cfg(test)]
mod test;

pub use error::Error;

use soroban_sdk::{
    contract, contractimpl, panic_with_error, token, Address, Env, MuxedAddress, String,
};
use soroban_token_sdk::{
    events::{Approve, Burn, MintWithAmountOnly, Transfer, TransferWithAmountOnly},
    metadata::TokenMetadata,
    TokenUtils,
};

use crate::registry::{RegistryClient, TransferStatus};

#[contract]
pub struct DemoToken;

#[contractimpl]
impl DemoToken {
    /// Sets the admin, who mints, the registry the token asks, and the
    /// token's metadata. Runs once, at deploy time.
    pub fn __constructor(
        env: Env,
        admin: Address,
        registry: Address,
        decimal: u32,
        name: String,
        symbol: String,
    ) {
        storage::set_admin(&env, &admin);
        storage::set_registry(&env, &registry);
        TokenUtils::new(&env)
            .metadata()
            .set_metadata(&TokenMetadata {
                decimal,
                name,
                symbol,
            });
    }

    /// Who mints.
    pub fn admin(env: Env) -> Address {
        storage::admin(&env)
    }

    /// The registry whose transfers this token checks.
    pub fn registry(env: Env) -> Address {
        storage::registry(&env)
    }

    /// Creates `amount` for `to`. Only the admin can mint.
    pub fn mint(env: Env, to: Address, amount: i128) {
        check_amount(&env, amount);
        storage::admin(&env).require_auth();
        storage::add_balance(&env, &to, amount);
        MintWithAmountOnly { to, amount }.publish(&env);
    }

    /// Whether `transfer_id` was paid in this token, from one exchange to another.
    pub fn paid(env: Env, transfer_id: u64) -> bool {
        storage::is_paid(&env, transfer_id)
    }
}

#[contractimpl]
impl token::TokenInterface for DemoToken {
    fn allowance(env: Env, from: Address, spender: Address) -> i128 {
        storage::allowance(&env, &from, &spender).amount
    }

    fn approve(env: Env, from: Address, spender: Address, amount: i128, live_until_ledger: u32) {
        from.require_auth();
        check_amount(&env, amount);
        storage::set_allowance(&env, &from, &spender, amount, live_until_ledger);
        Approve {
            from,
            spender,
            amount,
            live_until_ledger,
        }
        .publish(&env);
    }

    fn balance(env: Env, id: Address) -> i128 {
        storage::balance(&env, &id)
    }

    /// Moves `amount` from `from` to `to`. Between two exchanges, `to` must
    /// carry the transfer ID as its muxed ID: see the crate's documentation.
    fn transfer(env: Env, from: Address, to: MuxedAddress, amount: i128) {
        from.require_auth();
        check_amount(&env, amount);
        let to_address = to.address();
        let transfer_id = to.id();
        check_travel_rule(&env, &from, &to_address, transfer_id);
        storage::spend_balance(&env, &from, amount);
        storage::add_balance(&env, &to_address, amount);
        match transfer_id {
            Some(id) => Transfer {
                from,
                to: to_address,
                to_muxed_id: Some(id),
                amount,
            }
            .publish(&env),
            None => TransferWithAmountOnly {
                from,
                to: to_address,
                amount,
            }
            .publish(&env),
        }
    }

    /// Moves `amount` from `from` to `to` on `spender`'s allowance. It can't
    /// name a transfer, so it can't pay from one exchange to another.
    fn transfer_from(env: Env, spender: Address, from: Address, to: Address, amount: i128) {
        spender.require_auth();
        check_amount(&env, amount);
        check_travel_rule(&env, &from, &to, None);
        storage::spend_allowance(&env, &from, &spender, amount);
        storage::spend_balance(&env, &from, amount);
        storage::add_balance(&env, &to, amount);
        TransferWithAmountOnly { from, to, amount }.publish(&env);
    }

    fn burn(env: Env, from: Address, amount: i128) {
        from.require_auth();
        check_amount(&env, amount);
        storage::spend_balance(&env, &from, amount);
        Burn { from, amount }.publish(&env);
    }

    fn burn_from(env: Env, spender: Address, from: Address, amount: i128) {
        spender.require_auth();
        check_amount(&env, amount);
        storage::spend_allowance(&env, &from, &spender, amount);
        storage::spend_balance(&env, &from, amount);
        Burn { from, amount }.publish(&env);
    }

    fn decimals(env: Env) -> u32 {
        TokenUtils::new(&env).metadata().get_metadata().decimal
    }

    fn name(env: Env) -> String {
        TokenUtils::new(&env).metadata().get_metadata().name
    }

    fn symbol(env: Env) -> String {
        TokenUtils::new(&env).metadata().get_metadata().symbol
    }
}

fn check_amount(env: &Env, amount: i128) {
    if amount < 0 {
        panic_with_error!(env, Error::NegativeAmount);
    }
}

/// The token's one rule. A payment from an account the registry links to one
/// exchange, to an account it links to another, must name a transfer that the
/// registry shows as accepted between those two exchanges, and not yet paid.
/// The payment then marks it paid. Anything else passes.
fn check_travel_rule(env: &Env, from: &Address, to: &Address, transfer_id: Option<u64>) {
    let registry = RegistryClient::new(env, &storage::registry(env));
    let Some(from_vasp) = registry.vasp_of(from) else {
        return;
    };
    let Some(to_vasp) = registry.vasp_of(to) else {
        return;
    };
    if from_vasp == to_vasp {
        return; // between two accounts of one exchange
    }
    let Some(transfer_id) = transfer_id else {
        panic_with_error!(env, Error::NoTransferId);
    };
    let Ok(Ok(record)) = registry.try_get_transfer(&transfer_id) else {
        panic_with_error!(env, Error::NotCleared);
    };
    if record.from_vasp != from_vasp || record.to_vasp != to_vasp {
        panic_with_error!(env, Error::WrongExchanges);
    }
    if record.status != TransferStatus::Accepted {
        panic_with_error!(env, Error::NotCleared);
    }
    if storage::is_paid(env, transfer_id) {
        panic_with_error!(env, Error::AlreadyPaid);
    }
    storage::set_paid(env, transfer_id);
}
