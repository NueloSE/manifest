use soroban_sdk::{
    testutils::{Address as _, Events as _, MockAuth, MockAuthInvoke},
    Address, IntoVal, Symbol,
};

use super::Fixture;
use crate::{AccountLinked, Error, Vasp, VaspRegistered, VaspStatusChanged};

#[test]
fn constructor_sets_the_admin() {
    let f = Fixture::new();
    assert_eq!(f.registry.admin(), f.registry_admin);
}

#[test]
fn register_vasp_adds_an_active_exchange() {
    let f = Fixture::new();
    let id = Symbol::new(&f.env, "exchange_a");
    let admin = Address::generate(&f.env);
    let home_domain = f.text("exchange-a.example");

    f.registry.register_vasp(&id, &admin, &home_domain);

    assert_eq!(
        f.env.auths(),
        [(
            f.registry_admin.clone(),
            f.call("register_vasp", (&id, &admin, &home_domain))
        )]
    );
    assert_eq!(
        f.env.events().all(),
        [f.event(&VaspRegistered {
            id: id.clone(),
            admin: admin.clone(),
            home_domain: home_domain.clone(),
        })]
    );
    assert_eq!(
        f.registry.get_vasp(&id),
        Vasp {
            admin,
            home_domain,
            active: true,
        }
    );
}

#[test]
fn register_vasp_rejects_a_taken_id() {
    let f = Fixture::new();
    let a = f.exchange("exchange_a", "exchange-a.example");
    let other_admin = Address::generate(&f.env);

    assert_eq!(
        f.registry
            .try_register_vasp(&a.id, &other_admin, &f.text("other.example")),
        Err(Ok(Error::AlreadyExists))
    );
    assert_eq!(f.registry.get_vasp(&a.id).admin, a.admin);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn register_vasp_needs_the_registry_admin() {
    let f = Fixture::new();
    let intruder = Address::generate(&f.env);
    let id = Symbol::new(&f.env, "exchange_x");
    let home_domain = f.text("x.example");

    f.registry
        .mock_auths(&[MockAuth {
            address: &intruder,
            invoke: &MockAuthInvoke {
                contract: &f.registry.address,
                fn_name: "register_vasp",
                args: (&id, &intruder, &home_domain).into_val(&f.env),
                sub_invokes: &[],
            },
        }])
        .register_vasp(&id, &intruder, &home_domain);
}

#[test]
fn get_vasp_rejects_an_unknown_id() {
    let f = Fixture::new();
    assert_eq!(
        f.registry.try_get_vasp(&Symbol::new(&f.env, "nobody")),
        Err(Ok(Error::UnknownVasp))
    );
}

#[test]
fn add_account_links_the_account_to_its_exchange() {
    let f = Fixture::new();
    let id = Symbol::new(&f.env, "exchange_a");
    let admin = Address::generate(&f.env);
    f.registry
        .register_vasp(&id, &admin, &f.text("exchange-a.example"));
    let account = Address::generate(&f.env);

    f.registry.add_account(&id, &account);

    // The exchange's admin and the account both authorized the link.
    assert_eq!(
        f.env.auths(),
        [
            (admin, f.call("add_account", (&id, &account))),
            (account.clone(), f.call("add_account", (&id, &account))),
        ]
    );
    assert_eq!(
        f.env.events().all(),
        [f.event(&AccountLinked {
            vasp_id: id.clone(),
            account: account.clone(),
        })]
    );
    assert_eq!(f.registry.vasp_of(&account), Some(id));
    // A wallet no exchange has linked counts as self-hosted.
    assert_eq!(f.registry.vasp_of(&Address::generate(&f.env)), None);
}

#[test]
fn add_account_asks_once_when_the_admin_links_itself() {
    let f = Fixture::new();
    let id = Symbol::new(&f.env, "exchange_a");
    let admin = Address::generate(&f.env);
    f.registry
        .register_vasp(&id, &admin, &f.text("exchange-a.example"));

    f.registry.add_account(&id, &admin);

    assert_eq!(
        f.env.auths(),
        [(admin.clone(), f.call("add_account", (&id, &admin)))]
    );
    assert_eq!(f.registry.vasp_of(&admin), Some(id));
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn add_account_needs_the_exchange_admin() {
    let f = Fixture::new();
    let a = f.exchange("exchange_a", "exchange-a.example");
    let intruder = Address::generate(&f.env);
    let account = Address::generate(&f.env);
    let invoke = MockAuthInvoke {
        contract: &f.registry.address,
        fn_name: "add_account",
        args: (&a.id, &account).into_val(&f.env),
        sub_invokes: &[],
    };

    // The account agrees, but the intruder isn't the exchange's admin.
    f.registry
        .mock_auths(&[
            MockAuth {
                address: &intruder,
                invoke: &invoke,
            },
            MockAuth {
                address: &account,
                invoke: &invoke,
            },
        ])
        .add_account(&a.id, &account);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn add_account_needs_the_account() {
    let f = Fixture::new();
    let a = f.exchange("exchange_a", "exchange-a.example");
    let someone_elses_wallet = Address::generate(&f.env);

    // The exchange's admin can't claim a wallet that doesn't agree.
    f.registry
        .mock_auths(&[MockAuth {
            address: &a.admin,
            invoke: &MockAuthInvoke {
                contract: &f.registry.address,
                fn_name: "add_account",
                args: (&a.id, &someone_elses_wallet).into_val(&f.env),
                sub_invokes: &[],
            },
        }])
        .add_account(&a.id, &someone_elses_wallet);
}

#[test]
fn add_account_rejects_unknown_exchanges_and_taken_accounts() {
    let (f, a, b) = Fixture::with_exchanges();

    assert_eq!(
        f.registry
            .try_add_account(&Symbol::new(&f.env, "nobody"), &Address::generate(&f.env)),
        Err(Ok(Error::UnknownVasp))
    );
    assert_eq!(
        f.registry.try_add_account(&b.id, &a.account),
        Err(Ok(Error::AccountTaken))
    );
    assert_eq!(
        f.registry.try_add_account(&a.id, &a.account),
        Err(Ok(Error::AccountTaken))
    );
    assert_eq!(f.registry.vasp_of(&a.account), Some(a.id));
}

#[test]
fn set_vasp_active_suspends_and_reinstates() {
    let f = Fixture::new();
    let a = f.exchange("exchange_a", "exchange-a.example");

    f.registry.set_vasp_active(&a.id, &false);

    assert_eq!(
        f.env.auths(),
        [(
            f.registry_admin.clone(),
            f.call("set_vasp_active", (&a.id, false))
        )]
    );
    assert_eq!(
        f.env.events().all(),
        [f.event(&VaspStatusChanged {
            id: a.id.clone(),
            active: false,
        })]
    );
    assert!(!f.registry.get_vasp(&a.id).active);
    // Its existing accounts stay linked, but it can't link new ones.
    assert_eq!(f.registry.vasp_of(&a.account), Some(a.id.clone()));
    let new_account = Address::generate(&f.env);
    assert_eq!(
        f.registry.try_add_account(&a.id, &new_account),
        Err(Ok(Error::VaspInactive))
    );

    f.registry.set_vasp_active(&a.id, &true);

    assert!(f.registry.get_vasp(&a.id).active);
    f.registry.add_account(&a.id, &new_account);
    assert_eq!(f.registry.vasp_of(&new_account), Some(a.id));
}

#[test]
fn set_vasp_active_rejects_an_unknown_id() {
    let f = Fixture::new();
    assert_eq!(
        f.registry
            .try_set_vasp_active(&Symbol::new(&f.env, "nobody"), &false),
        Err(Ok(Error::UnknownVasp))
    );
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn set_vasp_active_needs_the_registry_admin() {
    let f = Fixture::new();
    let a = f.exchange("exchange_a", "exchange-a.example");

    // An exchange can't lift its own suspension.
    f.registry
        .mock_auths(&[MockAuth {
            address: &a.admin,
            invoke: &MockAuthInvoke {
                contract: &f.registry.address,
                fn_name: "set_vasp_active",
                args: (&a.id, true).into_val(&f.env),
                sub_invokes: &[],
            },
        }])
        .set_vasp_active(&a.id, &true);
}
