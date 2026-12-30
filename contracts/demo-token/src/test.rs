//! Contract tests, against a real registry: each payment between exchanges
//! depends on commits and decisions made the way the app makes them.
//!
//! Most tests mock every authorization; the auth tests check with
//! `env.auths()` exactly who authorized the call.

extern crate std;

use manifest_registry::{Registry, RegistryClient};
use soroban_sdk::{
    testutils::{
        Address as _, AuthorizedFunction, AuthorizedInvocation, Events as _, Ledger,
        MuxedAddress as _,
    },
    xdr, Address, BytesN, Env, Event, IntoVal, MuxedAddress, String, Symbol,
};
use soroban_token_sdk::events::{
    Approve, Burn, MintWithAmountOnly, Transfer, TransferWithAmountOnly,
};

use crate::{DemoToken, DemoTokenClient, Error};

/// One token, with 7 decimals as on Stellar.
const ONE: i128 = 10_000_000;
const TRANSFER: u64 = 7_314_912_005_118_437;

struct Exchange {
    id: Symbol,
    account: Address,
}

struct Fixture {
    env: Env,
    registry: RegistryClient<'static>,
    token: DemoTokenClient<'static>,
    admin: Address,
    a: Exchange,
    b: Exchange,
    c: Exchange,
}

impl Fixture {
    /// A registry with exchanges A, B and C, and a token whose admin minted
    /// 1,000 to A's account.
    fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        let registry =
            RegistryClient::new(&env, &env.register(Registry, (&Address::generate(&env),)));
        let admin = Address::generate(&env);
        let token = DemoTokenClient::new(
            &env,
            &env.register(
                DemoToken,
                (
                    &admin,
                    &registry.address,
                    7u32,
                    String::from_str(&env, "Travel Rule euro (demo)"),
                    String::from_str(&env, "TREUR"),
                ),
            ),
        );
        let a = exchange(&env, &registry, "exchange_a");
        let b = exchange(&env, &registry, "exchange_b");
        let c = exchange(&env, &registry, "exchange_c");
        token.mint(&a.account, &(1_000 * ONE));
        Fixture {
            env,
            registry,
            token,
            admin,
            a,
            b,
            c,
        }
    }

    /// Commits a transfer between two exchanges; the receiver then accepts
    /// it, rejects it, or (None) hasn't decided yet.
    fn commit(&self, transfer_id: u64, from: &Exchange, to: &Exchange, decision: Option<bool>) {
        self.registry.commit(
            &transfer_id,
            &from.id,
            &to.id,
            &BytesN::from_array(&self.env, &[9; 32]),
        );
        if let Some(accept) = decision {
            self.registry.decide(&transfer_id, &accept);
        }
    }

    /// Pays `to`, naming `transfer_id` as the muxed ID when there is one.
    fn pay(
        &self,
        from: &Address,
        to: &Address,
        transfer_id: Option<u64>,
        amount: i128,
    ) -> Result<(), Error> {
        let to = match transfer_id {
            Some(id) => MuxedAddress::new(to, id),
            None => MuxedAddress::from(to),
        };
        match self.token.try_transfer(from, &to, &amount) {
            Ok(Ok(())) => Ok(()),
            result => Err(refusal(result).expect("the token's own error")),
        }
    }

    fn balances(&self) -> [i128; 3] {
        [&self.a, &self.b, &self.c].map(|exchange| self.token.balance(&exchange.account))
    }

    fn event(&self, event: &impl Event) -> xdr::ContractEvent {
        event.to_xdr(&self.env, &self.token.address)
    }
}

/// The token's error, when a `try_` call failed with one. The SEP-41
/// functions can't declare an error type, so the client reports the host's.
fn refusal<T, E>(result: Result<T, Result<soroban_sdk::Error, E>>) -> Option<Error> {
    match result {
        Err(Ok(error)) => Error::try_from(error).ok(),
        _ => None,
    }
}

/// Registers an exchange and links one account to it.
fn exchange(env: &Env, registry: &RegistryClient, id: &str) -> Exchange {
    let id = Symbol::new(env, id);
    registry.register_vasp(
        &id,
        &Address::generate(env),
        &String::from_str(env, "exchange.example"),
    );
    let account = Address::generate(env);
    registry.add_account(&id, &account);
    Exchange { id, account }
}

#[test]
fn has_the_metadata_it_was_deployed_with() {
    let f = Fixture::new();
    assert_eq!(f.token.decimals(), 7);
    assert_eq!(
        f.token.name(),
        String::from_str(&f.env, "Travel Rule euro (demo)")
    );
    assert_eq!(f.token.symbol(), String::from_str(&f.env, "TREUR"));
    assert_eq!(f.token.admin(), f.admin);
    assert_eq!(f.token.registry(), f.registry.address);
}

#[test]
fn only_the_admin_mints() {
    let f = Fixture::new();
    let customer = Address::generate(&f.env);
    f.token.mint(&customer, &(5 * ONE));
    assert_eq!(
        f.env.auths(),
        [(
            f.admin.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    f.token.address.clone(),
                    Symbol::new(&f.env, "mint"),
                    (&customer, 5 * ONE).into_val(&f.env),
                )),
                sub_invocations: std::vec![],
            }
        )]
    );
    assert_eq!(
        f.env.events().all(),
        [f.event(&MintWithAmountOnly {
            to: customer.clone(),
            amount: 5 * ONE,
        })]
    );
    assert_eq!(f.token.balance(&customer), 5 * ONE);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn refuses_a_mint_the_admin_didnt_authorize() {
    let f = Fixture::new();
    f.env.set_auths(&[]);
    f.token.mint(&f.a.account, &ONE);
}

#[test]
fn pays_a_customer_without_a_transfer_id() {
    let f = Fixture::new();
    let customer = Address::generate(&f.env);
    assert_eq!(f.pay(&f.a.account, &customer, None, 15 * ONE), Ok(()));
    // Events are the last call's, so check them before reading balances.
    assert_eq!(
        f.env.events().all(),
        [f.event(&TransferWithAmountOnly {
            from: f.a.account.clone(),
            to: customer.clone(),
            amount: 15 * ONE,
        })]
    );
    assert_eq!(f.token.balance(&customer), 15 * ONE);
    assert_eq!(f.token.balance(&f.a.account), 985 * ONE);
}

#[test]
fn the_sender_authorizes_a_payment() {
    let f = Fixture::new();
    let customer = Address::generate(&f.env);
    f.pay(&f.a.account, &customer, None, ONE).unwrap();
    let (who, invocation) = &f.env.auths()[0];
    assert_eq!(who, &f.a.account);
    let AuthorizedFunction::Contract((contract, function, _)) = &invocation.function else {
        panic!("expected a contract call");
    };
    assert_eq!(contract, &f.token.address);
    assert_eq!(function, &Symbol::new(&f.env, "transfer"));
}

#[test]
fn refuses_a_payment_between_exchanges_that_names_no_transfer() {
    let f = Fixture::new();
    f.commit(TRANSFER, &f.a, &f.b, Some(true));
    assert_eq!(
        f.pay(&f.a.account, &f.b.account, None, ONE),
        Err(Error::NoTransferId)
    );
    assert_eq!(f.balances(), [1_000 * ONE, 0, 0]);
}

#[test]
fn refuses_a_transfer_the_registry_doesnt_show_as_accepted() {
    let f = Fixture::new();
    let (a, b) = (&f.a.account, &f.b.account);
    // No commit at all.
    assert_eq!(f.pay(a, b, Some(TRANSFER), ONE), Err(Error::NotCleared));
    // Committed, but Exchange B hasn't decided.
    f.commit(TRANSFER, &f.a, &f.b, None);
    assert_eq!(f.pay(a, b, Some(TRANSFER), ONE), Err(Error::NotCleared));
    // Rejected.
    f.registry.decide(&TRANSFER, &false);
    assert_eq!(f.pay(a, b, Some(TRANSFER), ONE), Err(Error::NotCleared));
    assert!(!f.token.paid(&TRANSFER));
    assert_eq!(f.balances(), [1_000 * ONE, 0, 0]);
}

#[test]
fn pays_an_accepted_transfer_once() {
    let f = Fixture::new();
    f.commit(TRANSFER, &f.a, &f.b, Some(true));
    assert!(!f.token.paid(&TRANSFER));

    assert_eq!(
        f.pay(&f.a.account, &f.b.account, Some(TRANSFER), 200 * ONE),
        Ok(())
    );
    assert_eq!(
        f.env.events().all(),
        [f.event(&Transfer {
            from: f.a.account.clone(),
            to: f.b.account.clone(),
            to_muxed_id: Some(TRANSFER),
            amount: 200 * ONE,
        })]
    );
    assert!(f.token.paid(&TRANSFER));
    assert_eq!(f.balances(), [800 * ONE, 200 * ONE, 0]);

    assert_eq!(
        f.pay(&f.a.account, &f.b.account, Some(TRANSFER), 200 * ONE),
        Err(Error::AlreadyPaid)
    );
    assert_eq!(f.balances(), [800 * ONE, 200 * ONE, 0]);
}

#[test]
fn refuses_a_transfer_between_other_exchanges() {
    let f = Fixture::new();
    f.token.mint(&f.b.account, &(100 * ONE));
    // Accepted, but from A to C.
    f.commit(TRANSFER, &f.a, &f.c, Some(true));
    assert_eq!(
        f.pay(&f.a.account, &f.b.account, Some(TRANSFER), ONE),
        Err(Error::WrongExchanges)
    );
    // Accepted from A to B, paid the other way round.
    f.commit(TRANSFER + 1, &f.a, &f.b, Some(true));
    assert_eq!(
        f.pay(&f.b.account, &f.a.account, Some(TRANSFER + 1), ONE),
        Err(Error::WrongExchanges)
    );
    assert!(!f.token.paid(&TRANSFER) && !f.token.paid(&(TRANSFER + 1)));
    assert_eq!(f.balances(), [1_000 * ONE, 100 * ONE, 0]);
}

#[test]
fn a_refused_payment_leaves_the_transfer_unpaid() {
    let f = Fixture::new();
    f.commit(TRANSFER, &f.a, &f.b, Some(true));
    // More than A holds: the whole call fails, so nothing marks the transfer paid.
    assert_eq!(
        f.pay(&f.a.account, &f.b.account, Some(TRANSFER), 2_000 * ONE),
        Err(Error::InsufficientBalance)
    );
    assert!(!f.token.paid(&TRANSFER));
    assert_eq!(
        f.pay(&f.a.account, &f.b.account, Some(TRANSFER), 1_000 * ONE),
        Ok(())
    );
    assert!(f.token.paid(&TRANSFER));
}

#[test]
fn lets_an_exchange_move_money_between_its_own_accounts() {
    let f = Fixture::new();
    let second = Address::generate(&f.env);
    f.registry.add_account(&f.a.id, &second);
    assert_eq!(f.pay(&f.a.account, &second, None, 10 * ONE), Ok(()));
    assert_eq!(f.token.balance(&second), 10 * ONE);
}

#[test]
fn a_customer_pays_an_exchange_without_a_transfer_id() {
    let f = Fixture::new();
    let customer = Address::generate(&f.env);
    f.token.mint(&customer, &(10 * ONE));
    assert_eq!(f.pay(&customer, &f.b.account, None, 10 * ONE), Ok(()));
    assert_eq!(f.token.balance(&f.b.account), 10 * ONE);
}

#[test]
fn an_allowance_cant_pay_between_exchanges() {
    let f = Fixture::new();
    let spender = Address::generate(&f.env);
    let customer = Address::generate(&f.env);
    let until = f.env.ledger().sequence() + 100;
    f.token.approve(&f.a.account, &spender, &(50 * ONE), &until);
    assert_eq!(
        f.env.events().all(),
        [f.event(&Approve {
            from: f.a.account.clone(),
            spender: spender.clone(),
            amount: 50 * ONE,
            live_until_ledger: until,
        })]
    );
    f.commit(TRANSFER, &f.a, &f.b, Some(true));

    assert_eq!(
        refusal(
            f.token
                .try_transfer_from(&spender, &f.a.account, &f.b.account, &ONE)
        ),
        Some(Error::NoTransferId)
    );
    f.token
        .transfer_from(&spender, &f.a.account, &customer, &(20 * ONE));
    assert_eq!(f.token.balance(&customer), 20 * ONE);
    assert_eq!(f.token.allowance(&f.a.account, &spender), 30 * ONE);
    assert_eq!(
        refusal(
            f.token
                .try_transfer_from(&spender, &f.a.account, &customer, &(31 * ONE))
        ),
        Some(Error::InsufficientAllowance)
    );
}

#[test]
fn an_allowance_ends_at_its_ledger() {
    let f = Fixture::new();
    let spender = Address::generate(&f.env);
    f.env.ledger().set_sequence_number(1_000);
    let now = f.env.ledger().sequence();
    assert_eq!(
        refusal(
            f.token
                .try_approve(&f.a.account, &spender, &ONE, &(now - 1))
        ),
        Some(Error::PastExpiration)
    );
    f.token.approve(&f.a.account, &spender, &ONE, &(now + 10));
    assert_eq!(f.token.allowance(&f.a.account, &spender), ONE);
    f.env.ledger().set_sequence_number(now + 11);
    assert_eq!(f.token.allowance(&f.a.account, &spender), 0);
}

#[test]
fn burns_from_a_balance_and_an_allowance() {
    let f = Fixture::new();
    let spender = Address::generate(&f.env);
    f.token.burn(&f.a.account, &(100 * ONE));
    assert_eq!(
        f.env.events().all(),
        [f.event(&Burn {
            from: f.a.account.clone(),
            amount: 100 * ONE,
        })]
    );
    f.token.approve(
        &f.a.account,
        &spender,
        &(10 * ONE),
        &(f.env.ledger().sequence() + 10),
    );
    f.token.burn_from(&spender, &f.a.account, &(10 * ONE));
    assert_eq!(f.token.balance(&f.a.account), 890 * ONE);
    assert_eq!(f.token.allowance(&f.a.account, &spender), 0);
}

#[test]
fn refuses_negative_amounts_and_overdrafts() {
    let f = Fixture::new();
    let customer = Address::generate(&f.env);
    assert_eq!(
        f.pay(&f.a.account, &customer, None, -1),
        Err(Error::NegativeAmount)
    );
    assert_eq!(
        f.pay(&customer, &f.a.account, None, ONE),
        Err(Error::InsufficientBalance)
    );
    assert_eq!(
        refusal(f.token.try_mint(&customer, &-1)),
        Some(Error::NegativeAmount)
    );
}
