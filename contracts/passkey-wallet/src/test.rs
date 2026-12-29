//! Contract tests. A test passkey signs as a real one does: the browser's
//! client data, the authenticator's data and the same digest, signed with
//! P-256 by the p256 crate. The network then runs the wallet's own
//! `__check_auth`, so nothing here is mocked.

extern crate std;

use manifest_registry::{Registry, RegistryClient};
use p256::ecdsa::{signature::hazmat::PrehashSigner, Signature as P256Signature, SigningKey};
use soroban_sdk::{
    testutils::{storage::Instance as _, Address as _},
    xdr::{
        Hash as XdrHash, HashIdPreimage, HashIdPreimageSorobanAuthorization,
        HashIdPreimageSorobanAuthorizationWithAddress, InvokeContractArgs, Limits, ScAddress,
        ScSymbol, ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials, VecM, WriteXdr,
    },
    Address, Bytes, BytesN, Env, IntoVal, TryFromVal, Val, Vec,
};
use std::{format, string::String, vec::Vec as StdVec};

use crate::{webauthn::base64url, Error, PasskeyWallet, PasskeyWalletClient, Signature};

const USER_PRESENT: u8 = 0x01;
const USER_VERIFIED: u8 = 0x04;

/// A passkey, as a device would hold it.
struct Passkey(SigningKey);

impl Passkey {
    fn new(seed: u8) -> Self {
        Passkey(SigningKey::from_slice(&[seed; 32]).unwrap())
    }

    /// The uncompressed public key, as WebAuthn's getPublicKey() gives it.
    fn public_key(&self, env: &Env) -> BytesN<65> {
        let point = self.0.verifying_key().to_encoded_point(false);
        BytesN::from_array(env, &point.as_bytes().try_into().unwrap())
    }

    /// The assertion navigator.credentials.get returns for this challenge.
    fn assert(&self, env: &Env, challenge: &[u8; 32]) -> Signature {
        self.sign(
            env,
            &client_data("webauthn.get", challenge),
            &authenticator_data(USER_PRESENT | USER_VERIFIED),
        )
    }

    /// Signs client data and authenticator data as an authenticator does,
    /// then puts s in its low form, as Soroban requires.
    fn sign(&self, env: &Env, client_data_json: &[u8], authenticator_data: &[u8]) -> Signature {
        let signature = self.sign_raw(env, client_data_json, authenticator_data);
        let signature = signature.normalize_s().unwrap_or(signature);
        assertion(env, client_data_json, authenticator_data, &signature)
    }

    fn sign_raw(
        &self,
        env: &Env,
        client_data_json: &[u8],
        authenticator_data: &[u8],
    ) -> P256Signature {
        let mut signed = Bytes::from_slice(env, authenticator_data);
        signed.extend_from_array(
            &env.crypto()
                .sha256(&Bytes::from_slice(env, client_data_json))
                .to_array(),
        );
        self.0
            .sign_prehash(&env.crypto().sha256(&signed).to_array())
            .unwrap()
    }
}

fn assertion(
    env: &Env,
    client_data_json: &[u8],
    authenticator_data: &[u8],
    signature: &P256Signature,
) -> Signature {
    let mut bytes = [0u8; 64];
    bytes.copy_from_slice(&signature.to_bytes());
    Signature {
        authenticator_data: Bytes::from_slice(env, authenticator_data),
        client_data_json: Bytes::from_slice(env, client_data_json),
        signature: BytesN::from_array(env, &bytes),
    }
}

/// Client data as a browser writes it.
fn client_data(kind: &str, challenge: &[u8; 32]) -> StdVec<u8> {
    format!(
        r#"{{"type":"{kind}","challenge":"{}","origin":"https://manifest.example","crossOrigin":false}}"#,
        encode(challenge)
    )
    .into_bytes()
}

/// Authenticator data: the hash of the site's domain, the flags, and a signature counter.
fn authenticator_data(flags: u8) -> StdVec<u8> {
    let mut data = std::vec![0xab; 32];
    data.push(flags);
    data.extend_from_slice(&[0, 0, 0, 1]);
    data
}

fn encode(bytes: &[u8; 32]) -> String {
    let mut out = [0u8; 43];
    base64url(bytes, &mut out);
    String::from_utf8(out.to_vec()).unwrap()
}

fn wallet(env: &Env, passkey: &Passkey) -> Address {
    env.register(PasskeyWallet, (passkey.public_key(env),))
}

fn check_auth(
    env: &Env,
    wallet: &Address,
    payload: &[u8; 32],
    signature: Signature,
) -> Result<(), Result<Error, soroban_sdk::InvokeError>> {
    env.try_invoke_contract_check_auth::<Error>(
        wallet,
        &BytesN::from_array(env, payload),
        signature.into_val(env),
        &Vec::new(env),
    )
}

// --- The wallet's own check ----------------------------------------------------

#[test]
fn base64url_matches_the_standard_encoding() {
    assert_eq!(encode(&[0; 32]), "A".repeat(43));
    let counting: [u8; 32] = core::array::from_fn(|i| i as u8);
    assert_eq!(
        encode(&counting),
        "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
    );
    // The two characters that differ from standard base64: - and _.
    assert_eq!(encode(&[0xff; 32]), format!("{}8", "_".repeat(42)));
    assert_eq!(encode(&[0xfb; 32]), format!("{}-_s", "-_v7".repeat(10)));
}

#[test]
fn constructor_stores_the_public_key() {
    let env = Env::default();
    let passkey = Passkey::new(7);
    let wallet = wallet(&env, &passkey);

    assert_eq!(
        PasskeyWalletClient::new(&env, &wallet).public_key(),
        passkey.public_key(&env)
    );
    let ttl = env.as_contract(&wallet, || env.storage().instance().get_ttl());
    assert_eq!(ttl, env.storage().max_ttl());
}

#[test]
fn the_passkey_approves_the_payload_it_signed() {
    let env = Env::default();
    let passkey = Passkey::new(7);
    let wallet = wallet(&env, &passkey);
    let payload = [3; 32];

    assert_eq!(
        check_auth(&env, &wallet, &payload, passkey.assert(&env, &payload)),
        Ok(())
    );
}

#[test]
fn another_passkey_is_refused() {
    let env = Env::default();
    let wallet = wallet(&env, &Passkey::new(7));
    let payload = [3; 32];
    let intruder = Passkey::new(8);

    // The signature itself is valid, but for another key: the host's
    // secp256r1 check traps.
    assert!(matches!(
        check_auth(&env, &wallet, &payload, intruder.assert(&env, &payload)),
        Err(Err(_))
    ));
}

#[test]
fn a_signature_covers_only_its_own_payload() {
    let env = Env::default();
    let passkey = Passkey::new(7);
    let wallet = wallet(&env, &passkey);

    assert_eq!(
        check_auth(&env, &wallet, &[4; 32], passkey.assert(&env, &[3; 32])),
        Err(Ok(Error::ChallengeMismatch))
    );
}

#[test]
fn only_an_assertion_counts() {
    let env = Env::default();
    let passkey = Passkey::new(7);
    let wallet = wallet(&env, &passkey);
    let payload = [3; 32];

    // Client data from creating a passkey, not from signing with one.
    let created = passkey.sign(
        &env,
        &client_data("webauthn.create", &payload),
        &authenticator_data(USER_PRESENT),
    );
    assert_eq!(
        check_auth(&env, &wallet, &payload, created),
        Err(Ok(Error::ChallengeMismatch))
    );
}

#[test]
fn client_data_too_short_to_hold_the_challenge_is_refused() {
    let env = Env::default();
    let passkey = Passkey::new(7);
    let wallet = wallet(&env, &passkey);
    let payload = [3; 32];

    let short = passkey.sign(
        &env,
        br#"{"type":"webauthn.get","challenge":""}"#,
        &authenticator_data(USER_PRESENT),
    );
    assert_eq!(
        check_auth(&env, &wallet, &payload, short),
        Err(Ok(Error::ChallengeMismatch))
    );
}

#[test]
fn the_user_must_be_present() {
    let env = Env::default();
    let passkey = Passkey::new(7);
    let wallet = wallet(&env, &passkey);
    let payload = [3; 32];
    let client_data = client_data("webauthn.get", &payload);

    let absent = passkey.sign(&env, &client_data, &authenticator_data(USER_VERIFIED));
    assert_eq!(
        check_auth(&env, &wallet, &payload, absent),
        Err(Ok(Error::UserNotPresent))
    );

    let truncated = passkey.sign(&env, &client_data, &authenticator_data(USER_PRESENT)[..33]);
    assert_eq!(
        check_auth(&env, &wallet, &payload, truncated),
        Err(Ok(Error::UserNotPresent))
    );
}

#[test]
fn changed_client_data_breaks_the_signature() {
    let env = Env::default();
    let passkey = Passkey::new(7);
    let wallet = wallet(&env, &passkey);
    let payload = [3; 32];

    // Signed on one site, then presented as if from another.
    let mut signature = passkey.assert(&env, &payload);
    let signed = client_data("webauthn.get", &payload);
    let moved = String::from_utf8(signed)
        .unwrap()
        .replace("manifest.example", "elsewhere.example");
    signature.client_data_json = Bytes::from_slice(&env, moved.as_bytes());

    assert!(matches!(
        check_auth(&env, &wallet, &payload, signature),
        Err(Err(_))
    ));
}

#[test]
fn a_high_s_signature_is_refused() {
    let env = Env::default();
    let passkey = Passkey::new(7);
    let wallet = wallet(&env, &passkey);
    let payload = [3; 32];
    let client_data = client_data("webauthn.get", &payload);
    let authenticator_data = authenticator_data(USER_PRESENT);

    // The same signature with s replaced by n - s is just as valid for
    // ECDSA, but Soroban accepts only the low form, so the page and the
    // server convert it before sending.
    let low = passkey.sign_raw(&env, &client_data, &authenticator_data);
    let low = low.normalize_s().unwrap_or(low);
    let (r, s) = low.split_scalars();
    let high = P256Signature::from_scalars(r, -*s).unwrap();

    assert_eq!(
        check_auth(
            &env,
            &wallet,
            &payload,
            assertion(&env, &client_data, &authenticator_data, &low)
        ),
        Ok(())
    );
    assert!(matches!(
        check_auth(
            &env,
            &wallet,
            &payload,
            assertion(&env, &client_data, &authenticator_data, &high)
        ),
        Err(Err(_))
    ));
}

// --- Proving control in the Manifest registry ----------------------------------

/// The two formats of an authorization entry since Protocol 30 (CAP-71).
#[derive(Clone, Copy, Debug)]
enum Format {
    /// The signed payload leaves out the signer's address.
    Legacy,
    /// The signed payload includes the signer's address.
    WithAddress,
}

const FORMATS: [Format; 2] = [Format::Legacy, Format::WithAddress];

fn registry(env: &Env) -> RegistryClient<'static> {
    let admin = Address::generate(env);
    RegistryClient::new(env, &env.register(Registry, (&admin,)))
}

/// The wallet's authorization entry for `prove_control(wallet, nonce)`,
/// signed by `passkey` through WebAuthn.
fn signed_proof(
    env: &Env,
    registry: &Address,
    wallet: &Address,
    nonce: &BytesN<32>,
    passkey: &Passkey,
    format: Format,
) -> SorobanAuthorizationEntry {
    let invocation = SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: ScAddress::from(registry),
            function_name: ScSymbol("prove_control".try_into().unwrap()),
            args: VecM::try_from(std::vec![ScVal::from(wallet), ScVal::from(nonce)]).unwrap(),
        }),
        sub_invocations: VecM::default(),
    };
    let network_id = XdrHash(env.ledger().network_id().to_array());
    let auth_nonce = 1;
    let signature_expiration_ledger = env.ledger().sequence() + 100;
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
                address: ScAddress::from(wallet),
                invocation: invocation.clone(),
            },
        ),
    };
    let preimage = Bytes::from_slice(env, &preimage.to_xdr(Limits::none()).unwrap());
    // The payload is the challenge the passkey signs.
    let payload = env.crypto().sha256(&preimage).to_array();
    let signature: Val = passkey.assert(env, &payload).into_val(env);

    let credentials = SorobanAddressCredentials {
        address: ScAddress::from(wallet),
        nonce: auth_nonce,
        signature_expiration_ledger,
        signature: ScVal::try_from_val(env, &signature).unwrap(),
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
fn the_wallet_proves_control_in_the_registry() {
    for format in FORMATS {
        let env = Env::default();
        let registry = registry(&env);
        let passkey = Passkey::new(7);
        let wallet = wallet(&env, &passkey);
        let nonce = BytesN::from_array(&env, &[9; 32]);

        env.set_auths(&[signed_proof(
            &env,
            &registry.address,
            &wallet,
            &nonce,
            &passkey,
            format,
        )]);
        registry.prove_control(&wallet, &nonce);

        assert!(registry.has_proof(&wallet, &nonce), "{format:?}");
    }
}

#[test]
fn the_registry_refuses_another_passkey() {
    for format in FORMATS {
        let env = Env::default();
        let registry = registry(&env);
        let wallet = wallet(&env, &Passkey::new(7));
        let nonce = BytesN::from_array(&env, &[9; 32]);

        env.set_auths(&[signed_proof(
            &env,
            &registry.address,
            &wallet,
            &nonce,
            &Passkey::new(8),
            format,
        )]);

        assert!(
            registry.try_prove_control(&wallet, &nonce).is_err(),
            "{format:?}"
        );
        assert!(!registry.has_proof(&wallet, &nonce), "{format:?}");
    }
}

#[test]
fn a_proof_signature_covers_only_its_nonce() {
    for format in FORMATS {
        let env = Env::default();
        let registry = registry(&env);
        let passkey = Passkey::new(7);
        let wallet = wallet(&env, &passkey);
        let signed = BytesN::from_array(&env, &[9; 32]);
        let other = BytesN::from_array(&env, &[10; 32]);

        env.set_auths(&[signed_proof(
            &env,
            &registry.address,
            &wallet,
            &signed,
            &passkey,
            format,
        )]);

        assert!(
            registry.try_prove_control(&wallet, &other).is_err(),
            "{format:?}"
        );
        assert!(!registry.has_proof(&wallet, &other), "{format:?}");
    }
}
