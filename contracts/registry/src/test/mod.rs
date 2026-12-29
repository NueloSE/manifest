//! Contract tests.
//!
//! Most tests mock every authorization, then check with `env.auths()` exactly
//! which addresses authorized the call. Each auth rule also has a test that
//! authorizes only the wrong address and expects the host to refuse.

mod account;
mod proofs;
mod transfers;
mod vasps;

use soroban_sdk::{
    testutils::{Address as _, AuthorizedFunction, AuthorizedInvocation},
    xdr, Address, BytesN, Env, Event, IntoVal, String, Symbol, Val, Vec,
};

use crate::{Registry, RegistryClient};

pub struct Fixture {
    pub env: Env,
    pub registry: RegistryClient<'static>,
    pub registry_admin: Address,
}

/// An exchange in the registry, with one linked deposit account.
pub struct Exchange {
    pub id: Symbol,
    pub admin: Address,
    pub account: Address,
}

impl Fixture {
    /// A fresh registry with every authorization mocked.
    pub fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        let registry_admin = Address::generate(&env);
        let registry = RegistryClient::new(&env, &env.register(Registry, (&registry_admin,)));
        Fixture {
            env,
            registry,
            registry_admin,
        }
    }

    /// A registry with two exchanges: A in Spain sends, B in Brazil receives.
    pub fn with_exchanges() -> (Self, Exchange, Exchange) {
        let f = Fixture::new();
        let a = f.exchange("exchange_a", "exchange-a.example");
        let b = f.exchange("exchange_b", "exchange-b.example");
        (f, a, b)
    }

    /// Registers an exchange and links one deposit account to it.
    pub fn exchange(&self, id: &str, home_domain: &str) -> Exchange {
        let id = Symbol::new(&self.env, id);
        let admin = Address::generate(&self.env);
        let account = Address::generate(&self.env);
        self.registry
            .register_vasp(&id, &admin, &self.text(home_domain));
        self.registry.add_account(&id, &account);
        Exchange { id, admin, account }
    }

    pub fn text(&self, text: &str) -> String {
        String::from_str(&self.env, text)
    }

    pub fn bytes32(&self, fill: u8) -> BytesN<32> {
        BytesN::from_array(&self.env, &[fill; 32])
    }

    /// A call to the registry, as `env.auths()` reports it.
    pub fn call(&self, function: &str, args: impl IntoVal<Env, Vec<Val>>) -> AuthorizedInvocation {
        AuthorizedInvocation {
            function: AuthorizedFunction::Contract((
                self.registry.address.clone(),
                Symbol::new(&self.env, function),
                args.into_val(&self.env),
            )),
            sub_invocations: std::vec![],
        }
    }

    /// An event, as the registry publishes it.
    pub fn event(&self, event: &impl Event) -> xdr::ContractEvent {
        event.to_xdr(&self.env, &self.registry.address)
    }
}
