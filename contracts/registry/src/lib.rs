#![no_std]
//! Manifest registry: the public record for Travel Rule transfers on Stellar.
//!
//! It will list exchanges and their accounts, record wallet-ownership proofs,
//! and hold each transfer's salted hash and the receiving exchange's decision.
//! No personal data is ever stored here. This first version only sets the
//! registry admin at deploy time.

use soroban_sdk::{contract, contractimpl, contracttype, Address, Env};

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
}

#[contract]
pub struct Registry;

#[contractimpl]
impl Registry {
    /// Runs once, at deploy time.
    pub fn __constructor(env: Env, admin: Address) {
        env.storage().instance().set(&DataKey::Admin, &admin);
    }

    /// The registry admin, who registers exchanges.
    pub fn admin(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("the constructor sets the admin")
    }
}

mod test;
