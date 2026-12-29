#![no_std]
//! Manifest passkey wallet: a smart account (a C address) that one passkey
//! controls.
//!
//! A passkey is a key pair that a device keeps for a website: Touch ID, Face
//! ID, Windows Hello, a phone or a security key. The private key never leaves
//! the device. The browser signs with it through WebAuthn
//! (`navigator.credentials.get`), and the challenge it signs is the payload of
//! a Soroban authorization. This contract stores the passkey's public key and,
//! in `__check_auth`, approves an authorization only when the passkey signed
//! that exact payload.
//!
//! So the wallet can prove control in the Manifest registry: the registry's
//! `prove_control(owner, nonce)` asks the owner to authorize the call, and for
//! a C address the network runs the owner's own `__check_auth`. A signed
//! message (SEP-53) can't do this, because a contract account has no key to
//! sign one with.
//!
//! The wallet has one passkey and no recovery. It is a demo: production
//! wallets add more signers, recovery and spending policies.

mod webauthn;

pub use webauthn::Signature;

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    BytesN, Env, Vec,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The client data isn't a WebAuthn assertion (`webauthn.get`) whose
    /// challenge is the payload being authorized.
    ChallengeMismatch = 1,
    /// The authenticator data doesn't say the user was present.
    UserNotPresent = 2,
}

#[contracttype]
enum DataKey {
    /// The passkey's public key, in instance storage.
    PublicKey,
}

/// About a day of ledgers at five seconds each. The wallet extends its own
/// TTL to the network maximum only once it has fallen this far below it.
const DAY_IN_LEDGERS: u32 = 17_280;

#[contract]
pub struct PasskeyWallet;

#[contractimpl]
impl PasskeyWallet {
    /// Sets the passkey's public key: an uncompressed P-256 point (65 bytes,
    /// starting with 0x04), as WebAuthn's `getPublicKey()` gives it. Runs once,
    /// at deploy time, and nothing can change the key afterwards.
    pub fn __constructor(env: Env, public_key: BytesN<65>) {
        env.storage()
            .instance()
            .set(&DataKey::PublicKey, &public_key);
        extend_instance(&env);
    }

    /// The passkey's public key.
    pub fn public_key(env: Env) -> BytesN<65> {
        public_key(&env)
    }
}

#[contractimpl]
impl CustomAccountInterface for PasskeyWallet {
    type Signature = Signature;
    type Error = Error;

    /// Approves an authorization when the passkey signed its payload. The
    /// network calls this whenever the wallet must authorize something, such
    /// as `prove_control` in the registry or a token transfer.
    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: Signature,
        _auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        let digest = webauthn::signed_digest(&env, &signature, &signature_payload.to_array())?;
        // Traps on a bad signature, which fails the authorization.
        env.crypto()
            .secp256r1_verify(&public_key(&env), &digest, &signature.signature);
        extend_instance(&env);
        Ok(())
    }
}

fn public_key(env: &Env) -> BytesN<65> {
    env.storage()
        .instance()
        .get(&DataKey::PublicKey)
        .expect("the constructor sets the public key")
}

fn extend_instance(env: &Env) {
    let max = env.storage().max_ttl();
    env.storage()
        .instance()
        .extend_ttl(max.saturating_sub(DAY_IN_LEDGERS), max);
}

#[cfg(test)]
mod test;
