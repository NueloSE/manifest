#![cfg(test)]

use super::*;
use soroban_sdk::{testutils::Address as _, Address, Env};

#[test]
fn constructor_sets_admin() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let contract_id = env.register(Registry, (&admin,));
    let client = RegistryClient::new(&env, &contract_id);

    assert_eq!(client.admin(), admin);
}
