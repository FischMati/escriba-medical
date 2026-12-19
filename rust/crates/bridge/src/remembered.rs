//! Separate from both the mandatory device secret and Chromium's Safe Storage.
//! The OS holds a random key. The profile contains authenticated ciphertext only.
//! The renderer never receives either a stored password or a key.
use crate::{keystore, vault_state};
use escriba_core::crypto::{self, SecretKey};
use std::path::Path;
use zeroize::Zeroizing;

const SERVICE: &str = "Escriba Medical - Acceso guardado";
const FAILURE: &str = "No se pudo usar el acceso guardado en este equipo.";

fn binding(dir: &Path) -> String {
    format!(
        "medical-access-v2/{}",
        keystore::account_for(&dir.join("vault.db"))
    )
}

fn entry(dir: &Path) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, &binding(dir)).map_err(|_| FAILURE.to_owned())
}

fn key(dir: &Path, create: bool) -> Result<SecretKey, String> {
    #[cfg(debug_assertions)]
    if std::env::var_os("ESCRIBA_TEST_DEVICE_SECRET").is_some() {
        let raw = keystore::get(&dir.join("vault.db"))?;
        return Ok(SecretKey::from_slice(&raw)
            .map_err(|_| FAILURE)?
            .derive(binding(dir).as_bytes()));
    }
    let entry = entry(dir)?;
    if create {
        let new = SecretKey::random().map_err(|_| FAILURE)?;
        entry.set_secret(new.expose()).map_err(|_| FAILURE)?;
        Ok(new)
    } else {
        let raw = Zeroizing::new(entry.get_secret().map_err(|_| FAILURE)?);
        SecretKey::from_slice(&raw).map_err(|_| FAILURE.to_owned())
    }
}

pub fn seal(dir: &Path, password: String) -> Result<Vec<u8>, String> {
    let password = Zeroizing::new(password);
    vault_state::with_vault(|s| {
        if s.data_dir != dir || password.is_empty() {
            return Err(FAILURE.to_owned());
        }
        Ok(())
    })?;
    let secret = key(dir, true)?;
    crypto::seal(&secret, binding(dir).as_bytes(), password.as_bytes())
        .map_err(|_| FAILURE.to_owned())
}

pub fn unlock(dir: &Path, sealed: &[u8]) -> Result<(), String> {
    let secret = key(dir, false)?;
    let password = crypto::open(&secret, binding(dir).as_bytes(), sealed).map_err(|_| FAILURE)?;
    let pass = std::str::from_utf8(&password).map_err(|_| FAILURE)?;
    vault_state::unlock(dir, pass.to_owned(), None)
        .map(|_| ())
        .map_err(|_| FAILURE.to_owned())
}

pub fn forget(dir: &Path) -> Result<(), String> {
    #[cfg(debug_assertions)]
    if std::env::var_os("ESCRIBA_TEST_DEVICE_SECRET").is_some() {
        return Ok(());
    }
    match entry(dir)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(FAILURE.to_owned()),
    }
}
