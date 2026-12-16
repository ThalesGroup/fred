// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! AES-GCM envelope shared by credential owners, with separate deployment keys/AAD.
use base64::{Engine, engine::general_purpose::STANDARD};
use ring::{
    aead,
    rand::{SecureRandom, SystemRandom},
};

fn key(environment: &str) -> Option<aead::LessSafeKey> {
    let value = std::env::var(environment).ok()?;
    let bytes = STANDARD.decode(value).ok()?;
    Some(aead::LessSafeKey::new(
        aead::UnboundKey::new(&aead::AES_256_GCM, &bytes).ok()?,
    ))
}
pub(crate) fn seal(environment: &str, associated: &[u8], clear: &[u8]) -> Option<Vec<u8>> {
    let mut nonce = [0; 12];
    SystemRandom::new().fill(&mut nonce).ok()?;
    let mut bytes = clear.to_vec();
    key(environment)?
        .seal_in_place_append_tag(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::from(associated),
            &mut bytes,
        )
        .ok()?;
    Some([nonce.to_vec(), bytes].concat())
}
pub(crate) fn open(environment: &str, associated: &[u8], mut bytes: Vec<u8>) -> Option<Vec<u8>> {
    if bytes.len() < 28 {
        return None;
    }
    let nonce: [u8; 12] = bytes[..12].try_into().ok()?;
    let key = key(environment)?;
    let clear = key
        .open_in_place(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::from(associated),
            &mut bytes[12..],
        )
        .ok()?;
    Some(clear.to_vec())
}
