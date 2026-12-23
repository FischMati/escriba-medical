//! Primitivas: XChaCha20-Poly1305, HKDF-SHA256, HMAC-SHA256, Argon2id.

use chacha20poly1305::{
    XChaCha20Poly1305,
    aead::{Aead, Payload},
};
use hkdf::Hkdf;
use hmac::{Hmac, KeyInit as _, Mac};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use zeroize::{Zeroize, Zeroizing};

use crate::{Error, Result, hardening};

pub const KEY_LEN: usize = 32;
const NONCE_LEN: usize = 24;

/// Clave simétrica de 256 bits: vive en el heap, bloqueada en RAM (mlock) y se
/// sobrescribe con ceros al liberarse. No implementa `Clone` a propósito.
pub struct SecretKey(Box<[u8; KEY_LEN]>);

impl SecretKey {
    fn zeroed() -> Self {
        let b = Box::new([0u8; KEY_LEN]);
        hardening::lock_memory(b.as_ptr(), KEY_LEN);
        SecretKey(b)
    }

    pub fn random() -> Result<Self> {
        let mut k = Self::zeroed();
        fill_random(&mut k.0[..])?;
        Ok(k)
    }

    pub fn from_slice(bytes: &[u8]) -> Result<Self> {
        if bytes.len() != KEY_LEN {
            return Err(Error::Format("largo de clave".into()));
        }
        let mut k = Self::zeroed();
        k.0.copy_from_slice(bytes);
        Ok(k)
    }

    pub fn expose(&self) -> &[u8; KEY_LEN] {
        &self.0
    }

    /// Subclave independiente para un propósito (HKDF-Expand con `info`).
    pub fn derive(&self, info: &[u8]) -> SecretKey {
        hkdf(None, &self.0[..], info)
    }
}

impl Drop for SecretKey {
    fn drop(&mut self) {
        self.0.zeroize();
        hardening::unlock_memory(self.0.as_ptr(), KEY_LEN);
    }
}

impl std::fmt::Debug for SecretKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SecretKey(<oculta>)")
    }
}

pub fn fill_random(buf: &mut [u8]) -> Result<()> {
    getrandom::fill(buf).map_err(|_| Error::Rng)
}

pub fn random_array<const N: usize>() -> Result<[u8; N]> {
    let mut out = [0u8; N];
    fill_random(&mut out)?;
    Ok(out)
}

pub fn hkdf(salt: Option<&[u8]>, ikm: &[u8], info: &[u8]) -> SecretKey {
    let hk = Hkdf::<Sha256>::new(salt, ikm);
    let mut k = SecretKey::zeroed();
    hk.expand(info, &mut k.0[..])
        .expect("32 bytes siempre es un largo válido para HKDF-SHA256");
    k
}

/// Cifrado autenticado. Salida: nonce(24) || texto cifrado || tag(16).
/// El nonce de 192 bits es aleatorio, así que no hay riesgo práctico de repetirlo.
pub fn seal(key: &SecretKey, aad: &[u8], plaintext: &[u8]) -> Result<Vec<u8>> {
    let nonce: [u8; NONCE_LEN] = random_array()?;
    let ct = XChaCha20Poly1305::new(key.expose().into())
        .encrypt(&nonce.into(), Payload { msg: plaintext, aad })
        .map_err(|_| Error::Decrypt)?;
    Ok([&nonce[..], &ct].concat())
}

pub fn open(key: &SecretKey, aad: &[u8], sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    let (nonce, msg) = sealed.split_first_chunk::<NONCE_LEN>().ok_or(Error::Decrypt)?;
    XChaCha20Poly1305::new(key.expose().into())
        .decrypt(nonce.into(), Payload { msg, aad })
        .map(Zeroizing::new)
        .map_err(|_| Error::Decrypt)
}

pub(crate) fn open_json<T: DeserializeOwned>(key: &SecretKey, aad: &[u8], sealed: &[u8]) -> Result<T> {
    Ok(serde_json::from_slice(&open(key, aad, sealed)?)?)
}

pub fn sha256(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}

pub fn hmac_sha256(key: &[u8], parts: &[&[u8]]) -> [u8; 32] {
    let mut m = <Hmac<Sha256>>::new_from_slice(key).expect("HMAC acepta claves de cualquier largo");
    for p in parts {
        m.update(p);
    }
    m.finalize().into_bytes().into()
}

/// Comparación en tiempo constante.
pub fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    a.ct_eq(b).into()
}

/// Parámetros de Argon2id guardados en la cabecera de la bóveda.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct KdfParams {
    pub m_cost_kib: u32,
    pub t_cost: u32,
    pub p_cost: u32,
}

impl KdfParams {
    /// 256 MiB, 3 pasadas: ~1 s en un Apple M3. Muy por encima del mínimo de OWASP.
    pub const RECOMMENDED: KdfParams = KdfParams {
        m_cost_kib: 256 * 1024,
        t_cost: 3,
        p_cost: 1,
    };
    /// Solo para tests (rápido, inseguro).
    pub const INSECURE_FOR_TESTS: KdfParams = KdfParams {
        m_cost_kib: 64,
        t_cost: 1,
        p_cost: 1,
    };
}

pub fn argon2id(secret: &[u8], salt: &[u8], params: KdfParams) -> Result<SecretKey> {
    let p = argon2::Params::new(params.m_cost_kib, params.t_cost, params.p_cost, Some(KEY_LEN))
        .map_err(|e| Error::Format(format!("parámetros Argon2: {e}")))?;
    let a = argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, p);
    let mut k = SecretKey::zeroed();
    a.hash_password_into(secret, salt, &mut k.0[..])
        .map_err(|e| Error::Format(format!("Argon2: {e}")))?;
    Ok(k)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seal_open_roundtrip_and_tamper() {
        let k = SecretKey::random().unwrap();
        let ct = seal(&k, b"aad", b"hola paciente").unwrap();
        assert_eq!(&open(&k, b"aad", &ct).unwrap()[..], b"hola paciente");
        // AAD distinto => falla (evita mover cifrados entre registros)
        assert!(open(&k, b"otro", &ct).is_err());
        // Bit alterado => falla
        let mut bad = ct.clone();
        *bad.last_mut().unwrap() ^= 1;
        assert!(open(&k, b"aad", &bad).is_err());
        // Clave distinta => falla
        assert!(open(&SecretKey::random().unwrap(), b"aad", &ct).is_err());
    }

    #[test]
    fn nonces_are_unique() {
        let k = SecretKey::random().unwrap();
        let a = seal(&k, b"", b"x").unwrap();
        let b = seal(&k, b"", b"x").unwrap();
        assert_ne!(a[..NONCE_LEN], b[..NONCE_LEN]);
    }

    #[test]
    fn argon2_is_deterministic_per_salt() {
        let a = argon2id(b"clave", b"salsalsalsalsal1", KdfParams::INSECURE_FOR_TESTS).unwrap();
        let b = argon2id(b"clave", b"salsalsalsalsal1", KdfParams::INSECURE_FOR_TESTS).unwrap();
        let c = argon2id(b"clave", b"salsalsalsalsal2", KdfParams::INSECURE_FOR_TESTS).unwrap();
        assert_eq!(a.expose(), b.expose());
        assert_ne!(a.expose(), c.expose());
    }
}
