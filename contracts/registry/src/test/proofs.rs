use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    testutils::{Address as _, Events as _, MockAuth, MockAuthInvoke},
    xdr::{
        Hash as XdrHash, HashIdPreimage, HashIdPreimageSorobanAuthorization,
        HashIdPreimageSorobanAuthorizationWithAddress, InvokeContractArgs, Limits, ScAddress,
        ScBytes, ScSymbol, ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials, VecM, WriteXdr,
    },
    Address, Bytes, BytesN, IntoVal,
};

use super::{account::Ed25519Account, Fixture};
use crate::{ControlProved, Error};

#[test]
fn prove_control_records_the_proof() {
    let f = Fixture::new();
    let owner = Address::generate(&f.env);
    let nonce = f.bytes32(1);
    assert!(!f.registry.has_proof(&owner, &nonce));

    f.registry.prove_control(&owner, &nonce);

    assert_eq!(
        f.env.auths(),
        [(owner.clone(), f.call("prove_control", (&owner, &nonce)))]
    );
    assert_eq!(
        f.env.events().all(),
        [f.event(&ControlProved {
            owner: owner.clone(),
            nonce: nonce.clone(),
        })]
    );
    assert!(f.registry.has_proof(&owner, &nonce));
    // A proof covers its own nonce only.
    assert!(!f.registry.has_proof(&owner, &f.bytes32(2)));
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn prove_control_needs_the_owner() {
    let f = Fixture::new();
    let owner = Address::generate(&f.env);
    let someone_else = Address::generate(&f.env);
    let nonce = f.bytes32(1);

    f.registry
        .mock_auths(&[MockAuth {
            address: &someone_else,
            invoke: &MockAuthInvoke {
                contract: &f.registry.address,
                fn_name: "prove_control",
                args: (&owner, &nonce).into_val(&f.env),
                sub_invokes: &[],
            },
        }])
        .prove_control(&owner, &nonce);
}

#[test]
fn prove_control_rejects_a_repeat() {
    let f = Fixture::new();
    let owner = Address::generate(&f.env);
    let nonce = f.bytes32(1);
    f.registry.prove_control(&owner, &nonce);

    assert_eq!(
        f.registry.try_prove_control(&owner, &nonce),
        Err(Ok(Error::AlreadyExists))
    );
}

// Smart (C) accounts. These tests sign real authorization entries, in both of
// Protocol 30's formats, and the host runs the account's own __check_auth.

/// The two formats of an authorization entry since Protocol 30 (CAP-71).
#[derive(Clone, Copy, Debug)]
enum Format {
    /// The signed preimage leaves out the signer's address.
    Legacy,
    /// The signed preimage includes the signer's address.
    WithAddress,
}

const FORMATS: [Format; 2] = [Format::Legacy, Format::WithAddress];

fn signer() -> SigningKey {
    SigningKey::from_bytes(&[7; 32])
}

fn smart_account(f: &Fixture, key: &SigningKey) -> Address {
    let signer = BytesN::from_array(&f.env, &key.verifying_key().to_bytes());
    f.env.register(Ed25519Account, (signer,))
}

/// An authorization entry for `prove_control(owner, nonce)`, signed by `key`
/// for the smart account `owner`.
fn signed_proof(
    f: &Fixture,
    owner: &Address,
    nonce: &BytesN<32>,
    key: &SigningKey,
    format: Format,
) -> SorobanAuthorizationEntry {
    let invocation = SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: ScAddress::from(&f.registry.address),
            function_name: ScSymbol("prove_control".try_into().unwrap()),
            args: VecM::try_from(std::vec![ScVal::from(owner), ScVal::from(nonce)]).unwrap(),
        }),
        sub_invocations: VecM::default(),
    };
    let network_id = XdrHash(f.env.ledger().network_id().to_array());
    let auth_nonce = 1;
    let signature_expiration_ledger = f.env.ledger().sequence() + 100;
    let preimage = match format {
        Format::Legacy => {
            HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
                network_id,
                nonce: auth_nonce,
                signature_expiration_ledger,
                invocation: invocation.clone(),
            })
        }
        Format::WithAddress => HashIdPreimage::SorobanAuthorizationWithAddress(
            HashIdPreimageSorobanAuthorizationWithAddress {
                network_id,
                nonce: auth_nonce,
                signature_expiration_ledger,
                address: ScAddress::from(owner),
                invocation: invocation.clone(),
            },
        ),
    };
    let preimage = Bytes::from_slice(&f.env, &preimage.to_xdr(Limits::none()).unwrap());
    let payload = f.env.crypto().sha256(&preimage).to_array();
    let signature = key.sign(&payload).to_bytes();

    let credentials = SorobanAddressCredentials {
        address: ScAddress::from(owner),
        nonce: auth_nonce,
        signature_expiration_ledger,
        signature: ScVal::Bytes(ScBytes(signature.to_vec().try_into().unwrap())),
    };
    SorobanAuthorizationEntry {
        credentials: match format {
            Format::Legacy => SorobanCredentials::Address(credentials),
            Format::WithAddress => SorobanCredentials::AddressV2(credentials),
        },
        root_invocation: invocation,
    }
}

#[test]
fn smart_account_proves_control_with_its_own_check() {
    for format in FORMATS {
        let f = Fixture::new();
        let account = smart_account(&f, &signer());
        let nonce = f.bytes32(3);

        f.env
            .set_auths(&[signed_proof(&f, &account, &nonce, &signer(), format)]);
        f.registry.prove_control(&account, &nonce);

        assert!(f.registry.has_proof(&account, &nonce), "{format:?}");
    }
}

#[test]
fn smart_account_refuses_another_key() {
    for format in FORMATS {
        let f = Fixture::new();
        let account = smart_account(&f, &signer());
        let intruder = SigningKey::from_bytes(&[8; 32]);
        let nonce = f.bytes32(3);

        f.env
            .set_auths(&[signed_proof(&f, &account, &nonce, &intruder, format)]);

        assert!(
            f.registry.try_prove_control(&account, &nonce).is_err(),
            "{format:?}"
        );
        assert!(!f.registry.has_proof(&account, &nonce), "{format:?}");
    }
}

#[test]
fn smart_account_signature_covers_only_its_nonce() {
    for format in FORMATS {
        let f = Fixture::new();
        let account = smart_account(&f, &signer());
        let signed_nonce = f.bytes32(3);
        let other_nonce = f.bytes32(4);

        f.env
            .set_auths(&[signed_proof(&f, &account, &signed_nonce, &signer(), format)]);

        assert!(
            f.registry
                .try_prove_control(&account, &other_nonce)
                .is_err(),
            "{format:?}"
        );
        assert!(!f.registry.has_proof(&account, &other_nonce), "{format:?}");
    }
}
