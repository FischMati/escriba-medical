//! Estado unificado de la bóveda Escriba (`crates/core::UnlockedVault`) en memoria Rust:
//! - Compuerta de arranque (`create`, `unlock`, `recover`, `lock`, `change_passphrase`).
//! - Compatibilidad 100% retrocompatible con bóvedas Tauri previas (`com.fischmati.escriba/vault.db`):
//!   copia segura no destructiva + resolución del `device_secret` en el llavero original + exportación
//!   de sesiones, segmentos, hablantes, resúmenes y audio a `yogurt.db` cifrado con SQLCipher.
//! - Derivación HKDF en Rust de la clave SQLCipher y la clave de audio chunked (las claves nunca cruzan a JS).

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
};

use escriba_core::{
    Error,
    crypto::{KdfParams, SecretKey},
    division::Cut,
    model::{Meeting, MeetingStatus, Profile, Segment},
    now_ms,
    speakers::{SpeakerNotes, voice_aliases},
    vault::{UnlockedVault, Vault},
};
use serde::Serialize;
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::{audio_crypto, keystore, sqlcipher::SqlCipherDb};

const SQLCIPHER_INFO: &[u8] = b"escriba/v2/yogurt-sqlcipher";
const AUDIO_CHUNKS_INFO: &[u8] = b"escriba/v2/audio-chunks";

pub struct VaultSession {
    pub vault: UnlockedVault,
    pub data_dir: PathBuf,
    legacy_vault_path: Option<PathBuf>,
}

fn session() -> Result<MutexGuard<'static, Option<VaultSession>>, String> {
    static SESSION: Mutex<Option<VaultSession>> = Mutex::new(None);
    Ok(SESSION.lock().map_err(|_| "Estado de bóveda corrupto")?)
}

pub fn with_vault<T>(f: impl FnOnce(&mut VaultSession) -> Result<T, String>) -> Result<T, String> {
    f(session()?.as_mut().ok_or("La bóveda está bloqueada")?)
}

pub(crate) fn keep_open(vault: UnlockedVault, data_dir: &Path, legacy_vault_path: Option<PathBuf>) -> Result<Profile, String> {
    let profile = vault.profile().clone();
    *session()? = Some(VaultSession { vault, data_dir: data_dir.to_path_buf(), legacy_vault_path });
    Ok(profile)
}

pub fn rename_profile(expected: &str, name: &str) -> Result<String, String> {
    with_vault(|s| {
        if s.vault.profile().display_name != expected {
            return Err("El nombre cambió. Volvé a abrir Cuenta.".into());
        }
        s.vault.update_profile_name(name)?;
        Ok(s.vault.profile().display_name.clone())
    })
}

fn vault_file(data_dir: &Path) -> PathBuf {
    data_dir.join("vault.db")
}

fn kdf_params() -> KdfParams {
    if std::env::var_os("ESCRIBA_FAST_KDF_FOR_TESTS").is_some() {
        KdfParams::INSECURE_FOR_TESTS
    } else {
        KdfParams::RECOMMENDED
    }
}

/// Si todavía no existe `<data_dir>/vault.db` pero existe una bóveda previa de Escriba Tauri
/// (`<legacy_dir>/vault.db`), la copia de forma segura y atómica SIN modificar ni borrar la original,
/// y guarda su ruta de origen para poder leer su `device_secret` en el llavero del SO.
fn adopt_legacy_vault_if_needed(data_dir: &Path, legacy_dir: Option<&Path>) -> Result<Option<PathBuf>, String> {
    let target = vault_file(data_dir);
    let origin_marker = data_dir.join("legacy-vault-origin.txt");

    if target.exists() {
        let recorded = fs::read_to_string(&origin_marker)
            .ok()
            .map(|s| PathBuf::from(s.trim()))
            .filter(|p| !p.as_os_str().is_empty());
        let fallback = legacy_dir.map(|d| d.join("vault.db")).filter(|p| p.exists());
        return Ok(recorded.or(fallback));
    }

    let Some(ldir) = legacy_dir else {
        return Ok(None);
    };
    let legacy_vault = ldir.join("vault.db");
    if !legacy_vault.is_file() {
        return Ok(None);
    }

    fs::create_dir_all(data_dir).map_err(|e| format!("No se pudo crear carpeta de Escriba: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(data_dir, fs::Permissions::from_mode(0o700));
    }

    // Copia atómica de `vault.db` (nunca borra ni modifica `com.fischmati.escriba/vault.db`).
    let tmp = target.with_extension("db.migrate.tmp");
    fs::copy(&legacy_vault, &tmp)
        .map_err(|e| format!("No se pudo copiar la bóveda anterior: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, &target)
        .map_err(|e| format!("No se pudo instalar la bóveda anterior: {e}"))?;
    let _ = fs::write(&origin_marker, legacy_vault.to_string_lossy().as_bytes());

    // Preservar también licencia y registro de prueba si existen en la carpeta anterior.
    for extra in ["prueba.json", "licencia.txt"] {
        let src = ldir.join(extra);
        let dst = data_dir.join(extra);
        if src.is_file() && !dst.exists() {
            let _ = fs::copy(&src, &dst);
        }
    }

    Ok(Some(legacy_vault))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatusInfo {
    pub exists: bool,
    pub unlocked: bool,
    pub has_legacy: bool,
    pub display_name: Option<String>,
    pub identity_fingerprint: Option<String>,
}

pub fn status(data_dir: &Path, legacy_dir: Option<&Path>) -> VaultStatusInfo {
    let created = vault_file(data_dir).exists();
    let has_legacy = !created && legacy_dir.is_some_and(|d| vault_file(d).is_file());

    let guard = session().ok();
    let active = guard.as_ref().and_then(|g| g.as_ref());
    VaultStatusInfo {
        exists: created || has_legacy,
        unlocked: active.is_some(),
        has_legacy,
        display_name: active.map(|s| s.vault.profile().display_name.clone()),
        identity_fingerprint: active.map(|s| data_encoding::HEXLOWER.encode(&s.vault.identity().public().fingerprint())),
    }
}

pub fn create(
    data_dir: &Path,
    display_name: String,
    passphrase: String,
) -> Result<(String, Profile), String> {
    let target = vault_file(data_dir);
    Vault::check_passphrase(&passphrase)?;
    if target.exists() {
        return Err("Ya existe una bóveda en este equipo".into());
    }
    fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    let secret = keystore::create(&target)?;
    let profile = Profile {
        display_name: display_name.trim().to_string(),
        created_at: now_ms(),
    };
    let (vault, recovery) = Vault::create(&target, &passphrase, &secret, profile, kdf_params())?;
    Ok((recovery, keep_open(vault, data_dir, None)?))
}

pub fn unlock(data_dir: &Path, passphrase: String, legacy_dir: Option<&Path>) -> Result<Profile, String> {
    let legacy_vault = adopt_legacy_vault_if_needed(data_dir, legacy_dir)?;
    let target = vault_file(data_dir);
    if !target.exists() {
        return Err("No se encontró ninguna bóveda".into());
    }

    // 1) Intentar con el secreto del llavero de la ruta actual.
    let mut last_err: Option<String> = None;
    let unlocked = match keystore::get(&target) {
        Ok(secret) => match Vault::unlock(&target, &passphrase, &secret) {
            Ok(v) => Some(v),
            Err(e) => {
                last_err = Some(e.into());
                None
            }
        },
        Err(e) => {
            last_err = Some(e);
            None
        }
    };

    // 2) Fallback retrocompatible: si la bóveda vino de `com.fischmati.escriba/vault.db`,
    //    leer el secreto del llavero bajo la ruta original y espejarlo en la ruta nueva.
    let vault = if let Some(v) = unlocked {
        v
    } else if let Some(ref legacy_path) = legacy_vault {
        match keystore::get(legacy_path) {
            Ok(legacy_secret) => {
                let v = Vault::unlock(&target, &passphrase, &legacy_secret)?;
                // Espejar secreto al nuevo path para que próximos desbloqueos sean directos.
                let _ = keystore::set(&target, &legacy_secret);
                v
            }
            Err(_) => {
                return Err(last_err.unwrap_or_else(|| "Contraseña incorrecta".into()));
            }
        }
    } else {
        return Err(last_err.unwrap_or_else(|| "Contraseña incorrecta".into()));
    };

    keep_open(vault, data_dir, legacy_vault)
}

pub fn recover(
    data_dir: &Path,
    recovery_code: String,
    new_passphrase: String,
    legacy_dir: Option<&Path>,
) -> Result<Profile, String> {
    let legacy_vault = adopt_legacy_vault_if_needed(data_dir, legacy_dir)?;
    let target = vault_file(data_dir);
    Vault::check_passphrase(&new_passphrase)?;
    Vault::check_recovery(&target, &recovery_code)?;
    let secret = keystore::create(&target)?;
    let vault = Vault::recover(&target, &recovery_code, &new_passphrase, &secret)?;
    keep_open(vault, data_dir, legacy_vault)
}

pub fn change_passphrase(current_passphrase: String, new_passphrase: String) -> Result<(), String> {
    with_vault(|s| {
        let target = vault_file(&s.data_dir);
        let secret = keystore::get(&target)
            .or_else(|_| {
                s.legacy_vault_path
                    .as_deref()
                    .ok_or_else(|| "Falta secreto del dispositivo".to_string())
                    .and_then(keystore::get)
            })?;
        // Verificar contraseña actual antes de cambiarla.
        let _ = Vault::unlock(&target, &current_passphrase, &secret)?;
        s.vault.change_passphrase(&new_passphrase, &secret)?;
        let _ = keystore::set(&target, &secret);
        Ok(())
    })
}

/// Bloquea la bóveda y libera `UnlockedVault`, disparando `SecretKey::Drop` (`zeroize` + `munlock`).
pub fn lock() -> bool {
    let Ok(mut guard) = session() else {
        return false;
    };
    guard.take().is_some()
}

fn sqlcipher_key_hex() -> Result<Zeroizing<String>, String> {
    with_vault(|s| {
        let sub = s.vault.derive_subkey(SQLCIPHER_INFO);
        Ok(Zeroizing::new(data_encoding::HEXLOWER.encode(sub.expose())))
    })
}

pub fn audio_master_key() -> Result<SecretKey, String> {
    with_vault(|s| Ok(s.vault.derive_subkey(AUDIO_CHUNKS_INFO)))
}

pub fn open_vault_store_db(db_path: &str) -> Result<SqlCipherDb, String> {
    SqlCipherDb::open_internal(db_path, Some(sqlcipher_key_hex()?), false)
}

/// Representación plana (en memoria durante la migración) de una sesión guardada en `vault.db`
/// para poblar idempotentemente `yogurt.db` cifrado sin perder ninguna sesión previa.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacySegmentExport {
    pub corrected: bool,
    pub turns: Vec<(usize, String)>,
    pub seq: u32,
    pub track: &'static str,
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
    pub speaker: Option<String>,
    pub hidden: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyMeetingExport {
    pub speaker_revision: u64,
    pub cuts: Vec<Cut>,
    pub id: Uuid,
    pub title: String,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub language: String,
    pub summary: Option<String>,
    pub summary_edited: bool,
    pub has_audio: bool,
    pub is_mine: bool,
    pub recording: bool,
    pub partial: bool,
    pub segments: Vec<LegacySegmentExport>,
}

pub fn export_legacy_sessions(ids: Option<Vec<String>>, transcript_only: bool) -> Result<Vec<LegacyMeetingExport>, String> {
    with_vault(|s| {
        let v = &s.vault;
        let meetings = match ids {
            None => v.meetings()?,
            Some(ids) => {
                let mut found = Vec::with_capacity(ids.len());
                for id in ids {
                    let id = Uuid::parse_str(&id).map_err(|e| e.to_string())?;
                    match v.meeting(&id) {
                        Ok(m) => found.push(m),
                        Err(Error::NotFound(_)) => {}
                        Err(e) => return Err(e.into()),
                    }
                }
                found
            }
        };
        meetings.into_iter().map(|m| export_meeting(v, m, transcript_only)).collect()
    })
}

fn export_meeting(v: &UnlockedVault, m: Meeting, transcript_only: bool) -> Result<LegacyMeetingExport, String> {
    let is_mine = v.is_mine(&m);
    let recorder = if is_mine {
        "me".to_owned()
    } else {
        m.shared_with.iter().filter_map(|cid| v.contact(cid).ok())
            .find(|c| c.identity.sign_pk == m.owner)
            .map(|c| c.display_name)
            .filter(|name| !name.is_empty() && !name.eq_ignore_ascii_case("me"))
            .unwrap_or_else(|| "Quien grabó".into())
    };
    let signed = v.segments(&m.id)?;
    let notes = v.speaker_notes(&m.id).unwrap_or_default();
    let aliases = voice_aliases(signed.iter().filter_map(|seg| seg.speaker.as_deref()));
    // Incremental transcript events for an existing receiver must not
    // decrypt the summary archive or scan audio clips on every line.
    let summary = if transcript_only { None } else { v.current_summary(&m.id).unwrap_or_default() };
    Ok(LegacyMeetingExport {
        segments: signed.into_iter().map(|seg| export_segment(seg, &notes, &aliases, &recorder, is_mine)).collect(),
        speaker_revision: notes.revision,
        summary_edited: summary.as_ref().is_some_and(|x| x.edited),
        summary: summary.map(|x| x.text),
        has_audio: !transcript_only && v.has_audio(&m.id).unwrap_or(false),
        is_mine,
        recording: m.status == MeetingStatus::Recording,
        partial: m.partial_transcript,
        started_at: m.started_at.unwrap_or(m.created_at),
        ended_at: m.ended_at,
        cuts: m.division.cuts,
        id: m.id,
        title: m.title,
        language: m.language,
    })
}

/// Las correcciones viajan separadas del texto firmado y de la pista de audio.
fn export_segment(
    seg: Segment, notes: &SpeakerNotes, aliases: &BTreeMap<String, String>, recorder: &str, is_mine: bool,
) -> LegacySegmentExport {
    let is_me = seg.speaker.as_deref()
        .is_some_and(|voice| ["me", "yo", "mic"].iter().any(|me| voice.eq_ignore_ascii_case(me)));
    let reading = notes.reading(&seg, aliases);
    let corrected = notes.turns.contains_key(&seg.seq)
        || reading.iter().any(|t| t.voice.is_some_and(|voice| notes.names.contains_key(voice)));
    let labels: BTreeSet<_> = reading.iter().map(|t| t.label).collect();
    let speaker = if labels.len() > 1 {
        let all = labels.into_iter().collect::<Vec<_>>().join(" / ");
        Some(if all.chars().count() <= 60 { all } else { "Varias voces".to_owned() })
    } else if corrected {
        labels.first().map(|label| label.to_string())
    } else if is_me {
        Some(recorder.to_owned())
    } else {
        notes.call_names.get(&seg.seq).cloned().or_else(|| {
            seg.speaker.as_ref().map(|voice| aliases.get(voice).unwrap_or(voice).clone())
        })
    };
    let turns = if reading.len() > 1 {
        reading.iter().map(|t| (t.at, t.label.to_owned())).collect()
    } else {
        Vec::new()
    };
    LegacySegmentExport {
        corrected,
        turns,
        seq: seg.seq,
        track: if is_mine && is_me { "me" } else { "them" },
        start_ms: seg.start_ms,
        end_ms: seg.end_ms,
        text: seg.text,
        speaker,
        hidden: notes.hidden.contains(&seg.seq),
    }
}

/// Exporta el audio cifrado de una sesión legacy en `vault.db` directamente a un archivo `.wav.enc` cifrado por bloques.
pub fn export_legacy_audio_encrypted(meeting_id: &str, dest_enc_path: &Path) -> Result<bool, String> {
    let id = Uuid::parse_str(meeting_id).map_err(|_| "ID de sesión inválido".to_string())?;
    let (wav_opt, audio_key) = with_vault(|s| {
        let wav = s.vault.export_meeting_audio_wav(&id)?;
        let key = s.vault.derive_subkey(AUDIO_CHUNKS_INFO);
        Ok((wav, key))
    })?;
    let Some(wav) = wav_opt else {
        return Ok(false);
    };
    audio_crypto::encrypt(&audio_key, wav.as_slice(), wav.len() as u64, "wav", dest_enc_path)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use escriba_core::model::RawSegment;

    #[test]
    fn legacy_vault_adoption_preserves_sessions_and_derives_stable_sqlcipher_key() {
        let root = std::env::temp_dir().join(format!("escriba-legacy-test-{}", Uuid::new_v4()));
        let legacy_dir = root.join("com.fischmati.escriba");
        let new_dir = root.join("Escriba");
        fs::create_dir_all(&legacy_dir).unwrap();

        let legacy_vault_path = legacy_dir.join("vault.db");
        let secret = [42u8; 32];
        let meeting_id: Uuid;
        {
            let (vault, _rec) = Vault::create(
                &legacy_vault_path,
                "mi-frase-secreta-muy-larga",
                &secret,
                Profile { display_name: "Farid".into(), created_at: 1000 },
                KdfParams::INSECURE_FOR_TESTS,
            )
            .unwrap();
            let m = vault.create_meeting("Sesión clínica previa", "es", &[]).unwrap();
            meeting_id = m.id;
            vault
                .append_transcript(
                    &m.id,
                    &[RawSegment {
                        start_ms: 1000,
                        end_ms: 4000,
                        speaker: Some("me".into()),
                        text: "Esta sesión no se debe perder jamás.".into(),
                    }],
                )
                .unwrap();
            vault
                .save_summary(&m.id, "general", "## Evolución\n- Todo conservado.", "gemma-4")
                .unwrap();
        }

        // Adoptar sin borrar ni alterar el archivo legacy.
        let origin = adopt_legacy_vault_if_needed(&new_dir, Some(&legacy_dir)).unwrap();
        assert_eq!(origin, Some(legacy_vault_path.clone()));
        assert!(legacy_vault_path.exists());
        assert!(new_dir.join("vault.db").exists());

        // Abrir bóveda adoptada con la misma contraseña + secreto original y verificar sesión + estabilidad de clave.
        let v1 = Vault::unlock(&new_dir.join("vault.db"), "mi-frase-secreta-muy-larga", &secret).unwrap();
        let k1 = data_encoding::HEXLOWER.encode(v1.derive_subkey(SQLCIPHER_INFO).expose());
        assert_eq!(v1.meetings().unwrap().len(), 1);
        assert_eq!(v1.meetings().unwrap()[0].id, meeting_id);
        assert_eq!(v1.segments(&meeting_id).unwrap()[0].text, "Esta sesión no se debe perder jamás.");

        // Cambiar contraseña NO cambia la subclave SQLCipher derivada de la MK.
        v1.change_passphrase("otra-frase-secreta-distinta", &secret).unwrap();
        drop(v1);
        let v2 = Vault::unlock(&new_dir.join("vault.db"), "otra-frase-secreta-distinta", &secret).unwrap();
        let k2 = data_encoding::HEXLOWER.encode(v2.derive_subkey(SQLCIPHER_INFO).expose());
        assert_eq!(k1, k2);

        let _ = fs::remove_dir_all(&root);
    }
}
