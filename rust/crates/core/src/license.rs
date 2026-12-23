//! Licencias fuera de línea: un texto firmado con Ed25519 por la clave del emisor.
//!
//! `ESCRIBA-<datos>.<firma>` (base64url). La app lleva embebida la clave pública del emisor y
//! verifica sin conectarse a ningún servidor. La clave privada nunca viaja con la app.
//! Es una base simple para distribuir con protección; el modelo de negocio (planes, vencimiento,
//! cantidad de equipos) puede cambiar sin tocar el formato.

use data_encoding::{BASE64URL_NOPAD, HEXLOWER_PERMISSIVE};
use ed25519_dalek::{Signer, SigningKey, VerifyingKey};
use serde::{Deserialize, Serialize};

use crate::{Error, Result};

const PREFIX: &str = "ESCRIBA-";
const CONTEXT: &[u8] = b"escriba/v1/license";

/// Clave pública de desarrollo (hex): firma las licencias de prueba. El puente la usa cuando se
/// compila sin ESCRIBA_LICENSE_PUBKEY, así que una versión para distribuir tiene que definirla.
pub const DEV_ISSUER_PUBKEY_HEX: &str = "71f7e09a784e1d7d4bb7c3d72d5fad595455ac607d450be2fc5227dd5e1a13b1";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct License {
    pub id: String,
    /// A quién se emitió (nombre o correo).
    pub name: String,
    /// "personal" | "equipo" | ... (la app no restringe por plan todavía).
    pub plan: String,
    pub issued_at: i64,
    /// Sin vencimiento si es `None`.
    pub expires_at: Option<i64>,
}

impl License {
    pub fn is_expired(&self, now_ms: i64) -> bool {
        self.expires_at.is_some_and(|e| now_ms > e)
    }
}

fn signing_input(payload: &[u8]) -> Vec<u8> {
    [CONTEXT, payload].concat()
}

pub fn issue(issuer: &SigningKey, license: &License) -> Result<String> {
    let payload = postcard::to_stdvec(license)?;
    let sig = issuer.sign(&signing_input(&payload));
    Ok(format!(
        "{PREFIX}{}.{}",
        BASE64URL_NOPAD.encode(&payload),
        BASE64URL_NOPAD.encode(&sig.to_bytes())
    ))
}

pub fn issuer_pubkey(hex: &str) -> Result<VerifyingKey> {
    let bytes = HEXLOWER_PERMISSIVE.decode(hex.trim().as_bytes()).map_err(|_| Error::Format("clave del emisor".into()))?;
    let arr: [u8; 32] = bytes.try_into().map_err(|_| Error::Format("clave del emisor".into()))?;
    VerifyingKey::from_bytes(&arr).map_err(|_| Error::Format("clave del emisor".into()))
}

/// Verifica la firma y devuelve la licencia (vencida o no: eso lo decide quien llama).
pub fn verify(key: &str, issuer: &VerifyingKey) -> Result<License> {
    let key: String = key.chars().filter(|c| !c.is_whitespace()).collect();
    let rest = key.strip_prefix(PREFIX).ok_or(Error::InvalidCode)?;
    let (payload, sig) = rest.split_once('.').ok_or(Error::InvalidCode)?;
    let payload = BASE64URL_NOPAD.decode(payload.as_bytes()).map_err(|_| Error::InvalidCode)?;
    let sig = BASE64URL_NOPAD.decode(sig.as_bytes()).map_err(|_| Error::InvalidCode)?;
    let sig: [u8; 64] = sig.try_into().map_err(|_| Error::InvalidCode)?;
    issuer
        .verify_strict(&signing_input(&payload), &ed25519_dalek::Signature::from_bytes(&sig))
        .map_err(|_| Error::BadSignature)?;
    Ok(postcard::from_bytes(&payload)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lic(expires_at: Option<i64>) -> License {
        License {
            id: "L-1".into(),
            name: "Laura Ruiz".into(),
            plan: "personal".into(),
            issued_at: 1,
            expires_at,
        }
    }

    #[test]
    fn issue_and_verify_roundtrip() {
        let issuer = SigningKey::from_bytes(&[7u8; 32]);
        let key = issue(&issuer, &lic(Some(10))).unwrap();
        assert!(key.starts_with("ESCRIBA-"));
        let got = verify(&key, &issuer.verifying_key()).unwrap();
        assert_eq!(got, lic(Some(10)));
        assert!(got.is_expired(11));
        assert!(!got.is_expired(10));
        // Espacios y saltos de línea al pegar no molestan
        let spaced = format!("{}\n{}", &key[..20], &key[20..]);
        assert!(verify(&spaced, &issuer.verifying_key()).is_ok());
    }

    #[test]
    fn tampering_and_other_issuers_are_rejected() {
        let issuer = SigningKey::from_bytes(&[7u8; 32]);
        let key = issue(&issuer, &lic(None)).unwrap();
        let other = SigningKey::from_bytes(&[8u8; 32]);
        assert!(matches!(verify(&key, &other.verifying_key()), Err(Error::BadSignature)));
        // Cambiar un byte de los datos
        let (head, tail) = key.split_at(12);
        let flipped = format!("{head}{}{}", if &tail[..1] == "A" { "B" } else { "A" }, &tail[1..]);
        assert!(verify(&flipped, &issuer.verifying_key()).is_err());
        assert!(matches!(verify("hola", &issuer.verifying_key()), Err(Error::InvalidCode)));
    }
}
