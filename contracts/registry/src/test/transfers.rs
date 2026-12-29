use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Persistent as _},
        Events as _, Ledger as _, MockAuth, MockAuthInvoke,
    },
    IntoVal, Symbol,
};

use super::Fixture;
use crate::{
    storage::DataKey, Error, TransferCommitted, TransferDecided, TransferRecord, TransferStatus,
};

/// A transfer ID, like the random 64-bit numbers exchanges use.
const TRANSFER: u64 = 7_314_912_005_118_437;

/// 1 January 2027, 00:00 UTC.
const NEW_YEAR: u64 = 1_798_761_600;

#[test]
fn commit_stores_the_salted_hash() {
    let (f, a, b) = Fixture::with_exchanges();
    f.env.ledger().set_timestamp(NEW_YEAR);
    let hash = f.bytes32(9);

    f.registry.commit(&TRANSFER, &a.id, &b.id, &hash);

    assert_eq!(
        f.env.auths(),
        [(
            a.admin.clone(),
            f.call("commit", (TRANSFER, &a.id, &b.id, &hash))
        )]
    );
    assert_eq!(
        f.env.events().all(),
        [f.event(&TransferCommitted {
            transfer_id: TRANSFER,
            from_vasp: a.id.clone(),
            to_vasp: b.id.clone(),
            payload_hash: hash.clone(),
        })]
    );
    assert_eq!(
        f.registry.get_transfer(&TRANSFER),
        TransferRecord {
            from_vasp: a.id,
            to_vasp: b.id,
            payload_hash: hash,
            status: TransferStatus::Committed,
            committed_at: NEW_YEAR,
            decided_at: None,
        }
    );
    assert!(!f.registry.is_cleared(&TRANSFER));
}

#[test]
fn commit_rejects_a_taken_id() {
    let (f, a, b) = Fixture::with_exchanges();
    f.registry.commit(&TRANSFER, &a.id, &b.id, &f.bytes32(9));

    assert_eq!(
        f.registry
            .try_commit(&TRANSFER, &a.id, &b.id, &f.bytes32(10)),
        Err(Ok(Error::AlreadyExists))
    );
    assert_eq!(
        f.registry.get_transfer(&TRANSFER).payload_hash,
        f.bytes32(9)
    );
}

#[test]
fn commit_rejects_unknown_exchanges() {
    let (f, a, _) = Fixture::with_exchanges();
    let nobody = Symbol::new(&f.env, "nobody");

    assert_eq!(
        f.registry
            .try_commit(&TRANSFER, &nobody, &a.id, &f.bytes32(9)),
        Err(Ok(Error::UnknownVasp))
    );
    assert_eq!(
        f.registry
            .try_commit(&TRANSFER, &a.id, &nobody, &f.bytes32(9)),
        Err(Ok(Error::UnknownVasp))
    );
    assert_eq!(
        f.registry.try_get_transfer(&TRANSFER),
        Err(Ok(Error::NotFound))
    );
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn commit_needs_the_sending_exchange() {
    let (f, a, b) = Fixture::with_exchanges();
    let hash = f.bytes32(9);

    // B can't commit a transfer in A's name.
    f.registry
        .mock_auths(&[MockAuth {
            address: &b.admin,
            invoke: &MockAuthInvoke {
                contract: &f.registry.address,
                fn_name: "commit",
                args: (TRANSFER, &a.id, &b.id, &hash).into_val(&f.env),
                sub_invokes: &[],
            },
        }])
        .commit(&TRANSFER, &a.id, &b.id, &hash);
}

#[test]
fn decide_accepts_and_clears_the_transfer() {
    let (f, a, b) = Fixture::with_exchanges();
    f.env.ledger().set_timestamp(NEW_YEAR);
    f.registry.commit(&TRANSFER, &a.id, &b.id, &f.bytes32(9));
    f.env.ledger().set_timestamp(NEW_YEAR + 60);

    f.registry.decide(&TRANSFER, &true);

    assert_eq!(
        f.env.auths(),
        [(b.admin.clone(), f.call("decide", (TRANSFER, true)))]
    );
    assert_eq!(
        f.env.events().all(),
        [f.event(&TransferDecided {
            transfer_id: TRANSFER,
            accepted: true,
        })]
    );
    let record = f.registry.get_transfer(&TRANSFER);
    assert_eq!(record.status, TransferStatus::Accepted);
    assert_eq!(record.committed_at, NEW_YEAR);
    assert_eq!(record.decided_at, Some(NEW_YEAR + 60));
    assert!(f.registry.is_cleared(&TRANSFER));
}

#[test]
fn decide_can_reject() {
    let (f, a, b) = Fixture::with_exchanges();
    f.registry.commit(&TRANSFER, &a.id, &b.id, &f.bytes32(9));

    f.registry.decide(&TRANSFER, &false);

    assert_eq!(
        f.env.events().all(),
        [f.event(&TransferDecided {
            transfer_id: TRANSFER,
            accepted: false,
        })]
    );
    assert_eq!(
        f.registry.get_transfer(&TRANSFER).status,
        TransferStatus::Rejected
    );
    assert!(!f.registry.is_cleared(&TRANSFER));
}

#[test]
fn decide_happens_once() {
    let (f, a, b) = Fixture::with_exchanges();
    f.registry.commit(&TRANSFER, &a.id, &b.id, &f.bytes32(9));
    f.registry.decide(&TRANSFER, &false);

    assert_eq!(
        f.registry.try_decide(&TRANSFER, &true),
        Err(Ok(Error::AlreadyDecided))
    );
    assert!(!f.registry.is_cleared(&TRANSFER));
}

#[test]
fn decide_rejects_an_unknown_transfer() {
    let (f, _, _) = Fixture::with_exchanges();
    assert_eq!(
        f.registry.try_decide(&TRANSFER, &true),
        Err(Ok(Error::NotFound))
    );
    assert!(!f.registry.is_cleared(&TRANSFER));
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn decide_needs_the_receiving_exchange() {
    let (f, a, b) = Fixture::with_exchanges();
    f.registry.commit(&TRANSFER, &a.id, &b.id, &f.bytes32(9));

    // The sender can't accept its own transfer.
    f.registry
        .mock_auths(&[MockAuth {
            address: &a.admin,
            invoke: &MockAuthInvoke {
                contract: &f.registry.address,
                fn_name: "decide",
                args: (TRANSFER, true).into_val(&f.env),
                sub_invokes: &[],
            },
        }])
        .decide(&TRANSFER, &true);
}

#[test]
fn suspended_exchange_cannot_send_receive_or_decide() {
    let (f, a, b) = Fixture::with_exchanges();
    f.registry.commit(&TRANSFER, &a.id, &b.id, &f.bytes32(9));

    f.registry.set_vasp_active(&b.id, &false);

    assert_eq!(
        f.registry.try_decide(&TRANSFER, &true),
        Err(Ok(Error::VaspInactive))
    );
    assert_eq!(
        f.registry
            .try_commit(&(TRANSFER + 1), &a.id, &b.id, &f.bytes32(9)),
        Err(Ok(Error::VaspInactive))
    );
    assert_eq!(
        f.registry
            .try_commit(&(TRANSFER + 1), &b.id, &a.id, &f.bytes32(9)),
        Err(Ok(Error::VaspInactive))
    );

    f.registry.set_vasp_active(&b.id, &true);

    f.registry.decide(&TRANSFER, &true);
    assert!(f.registry.is_cleared(&TRANSFER));
}

#[test]
fn writes_extend_ttl_to_the_network_maximum() {
    let (f, a, b) = Fixture::with_exchanges();

    f.registry.commit(&TRANSFER, &a.id, &b.id, &f.bytes32(9));

    f.env.as_contract(&f.registry.address, || {
        let max = f.env.storage().max_ttl();
        let persistent = f.env.storage().persistent();
        assert_eq!(persistent.get_ttl(&DataKey::Transfer(TRANSFER)), max);
        assert_eq!(persistent.get_ttl(&DataKey::Vasp(a.id.clone())), max);
        assert_eq!(
            persistent.get_ttl(&DataKey::AccountVasp(a.account.clone())),
            max
        );
        assert_eq!(f.env.storage().instance().get_ttl(), max);
    });
}
