//! A minimal smart account, for tests only. It approves an authorization when
//! the signature is its one signer's ed25519 signature of the payload the host
//! asks it to check. A passkey wallet works the same way, with secp256r1 and
//! WebAuthn data in place of ed25519.

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractimpl, contracttype,
    crypto::Hash,
    BytesN, Env, Error, Vec,
};

#[contracttype]
enum Key {
    Signer,
}

#[contract]
pub struct Ed25519Account;

#[contractimpl]
impl Ed25519Account {
    pub fn __constructor(env: Env, signer: BytesN<32>) {
        env.storage().instance().set(&Key::Signer, &signer);
    }
}

#[contractimpl]
impl CustomAccountInterface for Ed25519Account {
    type Signature = BytesN<64>;
    type Error = Error;

    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: BytesN<64>,
        _auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        let signer: BytesN<32> = env
            .storage()
            .instance()
            .get(&Key::Signer)
            .expect("the constructor sets the signer");
        // Traps on a bad signature, which fails the authorization.
        env.crypto()
            .ed25519_verify(&signer, &signature_payload.into(), &signature);
        Ok(())
    }
}
