//! Licencia offline Ed25519 + prueba gratuita monotónica de 30 días (`prueba.json` y `licencia.txt`),
//! 100% compatible con los archivos de licencia de la app Tauri previa de Escriba.

use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};

use escriba_core::{
    license::{self, License},
    now_ms,
};
use serde::{Deserialize, Serialize};

const DAY_MS: i64 = 86_400_000;
const TRIAL_MS: i64 = 30 * DAY_MS;
const SAVE_STEP_MS: i64 = 60_000;
const UNSAVED_MAX_MS: i64 = DAY_MS;

const ISSUER_PUBKEY_HEX: &str = match option_env!("ESCRIBA_LICENSE_PUBKEY") {
    Some(k) if !k.is_empty() => k,
    _ => license::DEV_ISSUER_PUBKEY_HEX,
};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenseStatus {
    /// "trial" | "valid" | "expired" | "trial_expired"
    pub state: &'static str,
    pub days_left: Option<i64>,
    pub name: Option<String>,
    pub plan: Option<String>,
    pub expires_at: Option<i64>,
    pub notice: Option<String>,
    pub allows_use: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
struct Trial {
    started_at: i64,
    #[serde(default)]
    last_seen: i64,
}

impl Trial {
    fn used_ms(self) -> Option<i64> {
        let used = self.last_seen.checked_sub(self.started_at)?;
        (self.started_at >= 0 && used >= 0).then_some(used)
    }

    fn observe(self, now: i64) -> Option<Trial> {
        let last_seen = if self.last_seen == 0 { self.started_at } else { self.last_seen };
        let used = Trial { last_seen, ..self }.used_ms()?;
        let started_at = if now >= last_seen { self.started_at } else { now.checked_sub(used)? };
        Some(Trial { started_at, last_seen: now })
    }
}

fn license_file(data_dir: &Path) -> PathBuf {
    data_dir.join("licencia.txt")
}

fn trial_file(data_dir: &Path) -> PathBuf {
    data_dir.join("prueba.json")
}

static TRIAL_LOCK: Mutex<()> = Mutex::new(());

fn write_atomic(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    let res = fs::File::create(&tmp)
        .and_then(|mut f| {
            f.write_all(data)?;
            f.sync_all()
        })
        .and_then(|()| fs::rename(&tmp, path));
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    res
}

fn trial_used_ms(data_dir: &Path, now: i64) -> Option<i64> {
    let _lock = TRIAL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = trial_file(data_dir);
    let stored = match fs::read(&path) {
        Ok(raw) => serde_json::from_slice::<Trial>(&raw).ok()?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let t = Trial { started_at: now, last_seen: now };
            fs::create_dir_all(data_dir).ok()?;
            write_atomic(&path, &serde_json::to_vec(&t).ok()?).ok()?;
            return t.used_ms();
        }
        Err(_) => return None,
    };
    let seen = stored.observe(now)?;
    let unsaved = seen.last_seen.saturating_sub(stored.last_seen);
    if !(0..SAVE_STEP_MS).contains(&unsaved) {
        let saved = serde_json::to_vec(&seen).is_ok_and(|raw| write_atomic(&path, &raw).is_ok());
        if !saved && unsaved >= UNSAVED_MAX_MS {
            return None;
        }
    }
    seen.used_ms()
}

fn issuer_key(override_pubkey_hex: Option<&str>) -> escriba_core::Result<ed25519_dalek::VerifyingKey> {
    license::issuer_pubkey(override_pubkey_hex.unwrap_or(ISSUER_PUBKEY_HEX))
}

/// El día empezado cuenta entero.
fn days(left_ms: i64) -> i64 {
    (left_ms.max(0) + DAY_MS - 1) / DAY_MS
}

fn status_from_license(lic: License, now: i64) -> LicenseStatus {
    let expired = lic.is_expired(now);
    LicenseStatus {
        state: if expired { "expired" } else { "valid" },
        days_left: lic.expires_at.map(|exp| days(exp.saturating_sub(now))),
        name: Some(lic.name),
        plan: Some(lic.plan),
        expires_at: lic.expires_at,
        notice: None,
        allows_use: !expired,
    }
}

pub fn status(data_dir: &Path, override_pubkey_hex: Option<&str>) -> LicenseStatus {
    let now = now_ms();
    let mut notice = None;
    let saved = fs::read_to_string(license_file(data_dir)).unwrap_or_default();
    if !saved.trim().is_empty() {
        match issuer_key(override_pubkey_hex).and_then(|issuer| license::verify(&saved, &issuer)) {
            Ok(lic) => return status_from_license(lic, now),
            Err(_) => notice = Some("La licencia guardada no corresponde a esta versión de Escriba.".into()),
        }
    }
    let left = trial_used_ms(data_dir, now).map_or(0, |used| (TRIAL_MS - used).max(0));
    LicenseStatus {
        state: if left > 0 { "trial" } else { "trial_expired" },
        days_left: Some(days(left)),
        name: None,
        plan: None,
        expires_at: None,
        notice,
        allows_use: left > 0,
    }
}

pub fn activate(
    data_dir: &Path,
    key_text: &str,
    override_pubkey_hex: Option<&str>,
) -> Result<LicenseStatus, String> {
    let issuer = issuer_key(override_pubkey_hex)?;
    let lic = license::verify(key_text, &issuer).map_err(|e| format!("Licencia inválida: {e}"))?;
    fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    write_atomic(&license_file(data_dir), key_text.trim().as_bytes()).map_err(|e| e.to_string())?;
    Ok(status_from_license(lic, now_ms()))
}

pub fn remove(data_dir: &Path, override_pubkey_hex: Option<&str>) -> LicenseStatus {
    let _ = fs::remove_file(license_file(data_dir));
    status(data_dir, override_pubkey_hex)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::SigningKey;

    #[test]
    fn trial_and_ed25519_license_roundtrip() {
        let dir = std::env::temp_dir().join(format!("escriba-lic-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();

        let issuer = SigningKey::from_bytes(&[9u8; 32]);
        let pub_hex = data_encoding::HEXLOWER.encode(issuer.verifying_key().as_bytes());

        let st0 = status(&dir, Some(&pub_hex));
        assert_eq!(st0.state, "trial");
        assert!(st0.allows_use);
        assert_eq!(st0.days_left, Some(30));

        let lic_key = license::issue(
            &issuer,
            &License {
                id: "LIC-1".into(),
                name: "Farid".into(),
                plan: "personal".into(),
                issued_at: now_ms(),
                expires_at: None,
            },
        )
        .unwrap();
        let st1 = activate(&dir, &lic_key, Some(&pub_hex)).unwrap();
        assert_eq!(st1.state, "valid");
        assert_eq!(st1.name.as_deref(), Some("Farid"));
        assert!(st1.allows_use);

        // Licencia adulterada rechaza.
        assert!(activate(&dir, &format!("{lic_key}x"), Some(&pub_hex)).is_err());

        let st2 = remove(&dir, Some(&pub_hex));
        assert_eq!(st2.state, "trial");
        let _ = fs::remove_dir_all(&dir);
    }
}
