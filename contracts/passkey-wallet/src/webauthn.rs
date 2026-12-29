//! The WebAuthn checks: that the passkey signed this payload, and what it
//! signed.
//!
//! A passkey signs `authenticator_data || SHA-256(client_data_json)`. The
//! client data is JSON that the browser writes, and it starts with the
//! assertion's type and its challenge. WebAuthn fixes that order so that a
//! verifier can compare the start of the JSON byte for byte, without parsing
//! it (WebAuthn Level 2, section 5.8.1.2, "Limited Verification Algorithm"):
//!
//! ```text
//! {"type":"webauthn.get","challenge":"<the challenge in base64url>",...
//! ```
//!
//! The challenge is the Soroban authorization payload, so a signature fits
//! that one authorization and no other.

use soroban_sdk::{contracttype, crypto::Hash, Bytes, BytesN, Env};

use crate::Error;

/// A WebAuthn assertion, as `navigator.credentials.get` returns it. The
/// signature is r and s, 32 bytes each, with s in its low form: browsers
/// return it DER-encoded, and Soroban accepts only low-s signatures.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Signature {
    pub authenticator_data: Bytes,
    pub client_data_json: Bytes,
    pub signature: BytesN<64>,
}

/// How every assertion's client data starts, up to the challenge.
const CLIENT_DATA_START: &[u8] = br#"{"type":"webauthn.get","challenge":""#;
/// A 32-byte challenge in base64url, without padding.
const CHALLENGE_LEN: usize = 43;
/// The start, the challenge and its closing quote.
const PREFIX_LEN: usize = CLIENT_DATA_START.len() + CHALLENGE_LEN + 1;

/// The authenticator data starts with the 32-byte hash of the site's domain,
/// then a flags byte and a 4-byte signature counter.
const FLAGS_AT: u32 = 32;
const MIN_AUTHENTICATOR_DATA_LEN: u32 = 37;
/// Bit 0 of the flags: the user was present, such as by touching the sensor.
const USER_PRESENT: u8 = 0x01;

/// Checks that the assertion is for `payload` and that the user was present,
/// then returns the digest the passkey signed.
pub(crate) fn signed_digest(
    env: &Env,
    signature: &Signature,
    payload: &[u8; 32],
) -> Result<Hash<32>, Error> {
    check_client_data(&signature.client_data_json, payload)?;
    check_user_present(&signature.authenticator_data)?;
    let mut signed = signature.authenticator_data.clone();
    signed.extend_from_array(&env.crypto().sha256(&signature.client_data_json).to_array());
    Ok(env.crypto().sha256(&signed))
}

fn check_client_data(client_data: &Bytes, payload: &[u8; 32]) -> Result<(), Error> {
    if client_data.len() < PREFIX_LEN as u32 {
        return Err(Error::ChallengeMismatch);
    }
    let mut expected = [0u8; PREFIX_LEN];
    expected[..CLIENT_DATA_START.len()].copy_from_slice(CLIENT_DATA_START);
    base64url(
        payload,
        &mut expected[CLIENT_DATA_START.len()..PREFIX_LEN - 1],
    );
    expected[PREFIX_LEN - 1] = b'"';

    let mut actual = [0u8; PREFIX_LEN];
    client_data
        .slice(..PREFIX_LEN as u32)
        .copy_into_slice(&mut actual);
    if actual == expected {
        Ok(())
    } else {
        Err(Error::ChallengeMismatch)
    }
}

fn check_user_present(authenticator_data: &Bytes) -> Result<(), Error> {
    if authenticator_data.len() < MIN_AUTHENTICATOR_DATA_LEN {
        return Err(Error::UserNotPresent);
    }
    match authenticator_data.get(FLAGS_AT) {
        Some(flags) if flags & USER_PRESENT != 0 => Ok(()),
        _ => Err(Error::UserNotPresent),
    }
}

const BASE64URL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// Writes 32 bytes in base64url without padding: 4 characters for each 3
/// bytes, then 3 for the last 2. `out` must be 43 bytes long.
pub(crate) fn base64url(input: &[u8; 32], out: &mut [u8]) {
    let mut at = 0;
    for chunk in input.chunks(3) {
        let bits = chunk.iter().enumerate().fold(0u32, |bits, (i, byte)| {
            bits | (u32::from(*byte) << (16 - 8 * i))
        });
        for i in 0..=chunk.len() {
            out[at] = BASE64URL[((bits >> (18 - 6 * i)) & 0x3f) as usize];
            at += 1;
        }
    }
}
