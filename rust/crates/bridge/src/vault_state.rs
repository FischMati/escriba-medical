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
    model::{Meeting, MeetingStatus, Profile, Segment},
    now_ms,
    speakers::{SpeakerNotes, voice_aliases},
    vault::{UnlockedVault, Vault},
};
use serde_json::{Value, json};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::{audio_crypto, keep_private, keystore, sqlcipher::SqlCipherDb};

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

/// Si ya hay una bóveda. Con sesiones guardadas al lado, el archivo cuenta aunque haya quedado vacío:
/// esa bóveda se terminó de crear, y otra no abriría las sesiones.
fn vault_exists(data_dir: &Path) -> bool {
    let target = vault_file(data_dir);
    Vault::exists(&target) || target.exists() && data_dir.join("yogurt.db").exists()
}

fn kdf_params() -> KdfParams {
    if std::env::var_os("ESCRIBA_FAST_KDF_FOR_TESTS").is_some() {
        KdfParams::INSECURE_FOR_TESTS
    } else {
        KdfParams::RECOMMENDED
    }
}

/// Si todavía no existe `<data_dir>/vault.db` pero existe una bóveda previa de Escriba Tauri
/// (`<legacy_dir>/vault.db`), la copia de forma segura y atómica SIN borrar la original ni lo que guarda,
/// y guarda su ruta de origen para poder leer su `device_secret` en el llavero del SO.
fn adopt_legacy_vault_if_needed(data_dir: &Path, legacy_dir: Option<&Path>) -> Result<Option<PathBuf>, String> {
    let target = vault_file(data_dir);
    let origin_marker = data_dir.join("legacy-vault-origin.txt");
    let legacy = legacy_dir.map(vault_file).filter(|p| p.is_file());

    if vault_exists(data_dir) {
        let recorded = fs::read_to_string(&origin_marker)
            .ok()
            .map(|s| PathBuf::from(s.trim()))
            .filter(|p| !p.as_os_str().is_empty());
        return Ok(recorded.or(legacy));
    }
    // Al mirarla, SQLite también deshace lo que le haya quedado a medio guardar: así se copia entera.
    let Some(legacy_vault) = legacy.filter(|p| Vault::exists(p)) else {
        return Ok(None);
    };

    fs::create_dir_all(data_dir).map_err(|e| format!("No se pudo crear carpeta de Escriba: {e}"))?;
    keep_private(data_dir, 0o700);

    // Copia atómica de `vault.db` (nunca borra `com.fischmati.escriba/vault.db`).
    let tmp = target.with_extension("db.migrate.tmp");
    fs::copy(&legacy_vault, &tmp)
        .map_err(|e| format!("No se pudo copiar la bóveda anterior: {e}"))?;
    // Si se puede, entera en el disco antes de ponerla en su lugar: después ya no se vuelve a copiar.
    let _ = fs::OpenOptions::new().write(true).open(&tmp).and_then(|f| f.sync_all());
    keep_private(&tmp, 0o600);
    fs::rename(&tmp, &target)
        .map_err(|e| format!("No se pudo instalar la bóveda anterior: {e}"))?;
    let _ = fs::write(&origin_marker, legacy_vault.to_string_lossy().as_bytes());

    // Preservar también licencia y registro de prueba si existen en la carpeta anterior.
    for extra in ["prueba.json", "licencia.txt"] {
        let src = legacy_vault.with_file_name(extra);
        let dst = data_dir.join(extra);
        if src.is_file() && !dst.exists() {
            let _ = fs::copy(&src, &dst);
        }
    }

    Ok(Some(legacy_vault))
}

pub fn status(data_dir: &Path, legacy_dir: Option<&Path>) -> Value {
    let guard = session().ok();
    let active = guard.as_ref().and_then(|g| g.as_ref());
    let created = active.is_some() || vault_exists(data_dir);
    let has_legacy = !created && legacy_dir.is_some_and(|d| Vault::exists(&vault_file(d)));

    json!({
        "exists": created || has_legacy,
        "unlocked": active.is_some(),
        "hasLegacy": has_legacy,
        "displayName": active.map(|s| &s.vault.profile().display_name),
        "identityFingerprint": active.map(|s| data_encoding::HEXLOWER.encode(&s.vault.identity().public().fingerprint())),
    })
}

pub fn create(
    data_dir: &Path,
    display_name: String,
    passphrase: String,
) -> Result<(String, Profile), String> {
    let target = vault_file(data_dir);
    Vault::check_passphrase(&passphrase)?;
    if vault_exists(data_dir) {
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

    let opened = keystore::get(&target).and_then(|secret| Ok(Vault::unlock(&target, &passphrase, &secret)?));
    let vault = opened.or_else(|e| {
        // Si la bóveda vino de `com.fischmati.escriba/vault.db`, su secreto puede estar en el llavero con esa ruta.
        let Some(secret) = legacy_vault.as_deref().and_then(|origin| keystore::get(origin).ok()) else {
            return Err(e);
        };
        let vault = Vault::unlock(&target, &passphrase, &secret)?;
        // Espejar secreto al nuevo path para que próximos desbloqueos sean directos.
        let _ = keystore::set(&target, &secret);
        Ok(vault)
    })?;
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
    // Con una llave nueva, si no se pudiera guardar la contraseña nueva, la anterior ya no abriría.
    let secret = keystore::get(&target).or_else(|_| keystore::create(&target))?;
    let vault = Vault::recover(&target, &recovery_code, &new_passphrase, &secret)?;
    keep_open(vault, data_dir, legacy_vault)
}

pub fn change_passphrase(current_passphrase: String, new_passphrase: String) -> Result<(), String> {
    with_vault(|s| {
        let target = vault_file(&s.data_dir);
        let secret = keystore::get(&target).or_else(|_| {
            keystore::get(s.legacy_vault_path.as_deref().ok_or("Falta secreto del dispositivo")?)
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
    session().is_ok_and(|mut open| open.take().is_some())
}

pub fn audio_master_key() -> Result<SecretKey, String> {
    with_vault(|s| Ok(s.vault.derive_subkey(AUDIO_CHUNKS_INFO)))
}

pub fn open_vault_store_db(db_path: &str) -> Result<SqlCipherDb, String> {
    let key_hex = with_vault(|s| {
        let key = s.vault.derive_subkey(SQLCIPHER_INFO);
        Ok(Zeroizing::new(data_encoding::HEXLOWER.encode(key.expose())))
    })?;
    SqlCipherDb::open_internal(db_path, Some(key_hex), false)
}

/// Las sesiones guardadas en `vault.db`, como las lee la app para poblar `yogurt.db` cifrado
/// sin perder ninguna sesión previa.
pub fn export_legacy_sessions(ids: Option<Vec<String>>, transcript_only: bool) -> Result<Vec<Value>, String> {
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

fn export_meeting(v: &UnlockedVault, m: Meeting, transcript_only: bool) -> Result<Value, String> {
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
    let segments: Vec<Value> =
        signed.into_iter().map(|seg| export_segment(seg, &notes, &aliases, &recorder, is_mine)).collect();
    Ok(json!({
        "id": m.id,
        "title": m.title,
        "language": m.language,
        "startedAt": m.started_at.unwrap_or(m.created_at),
        "endedAt": m.ended_at,
        "recording": m.status == MeetingStatus::Recording,
        "partial": m.partial_transcript,
        "isMine": is_mine,
        "hasAudio": !transcript_only && v.has_audio(&m.id).unwrap_or(false),
        "cuts": m.division.cuts,
        "summary": summary.as_ref().map(|x| &x.text),
        "summaryEdited": summary.as_ref().is_some_and(|x| x.edited),
        "speakerRevision": notes.revision,
        "segments": segments,
    }))
}

/// Las correcciones viajan separadas del texto firmado y de la pista de audio.
fn export_segment(
    seg: Segment, notes: &SpeakerNotes, aliases: &BTreeMap<String, String>, recorder: &str, is_mine: bool,
) -> Value {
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
        reading.iter().map(|t| (t.at, t.label)).collect()
    } else {
        Vec::new()
    };
    json!({
        "seq": seg.seq,
        "track": if is_mine && is_me { "me" } else { "them" },
        "startMs": seg.start_ms,
        "endMs": seg.end_ms,
        "text": seg.text,
        "speaker": speaker,
        "corrected": corrected,
        "turns": turns,
        "hidden": notes.hidden.contains(&seg.seq),
    })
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

/// La bóveda abierta es una sola para todo el proceso: las pruebas que la abren van de a una.
#[cfg(test)]
pub(crate) static ONE_SESSION: Mutex<()> = Mutex::new(());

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

    #[test]
    fn la_boveda_anterior_ocupa_el_lugar_de_una_creacion_cortada_y_nunca_el_de_una_boveda() {
        let root = std::env::temp_dir().join(format!("escriba-cortada-{}", Uuid::new_v4()));
        let (legacy_dir, data_dir) = (root.join("com.fischmati.escriba"), root.join("Escriba"));
        let secret = [42u8; 32];
        let profile = Profile { display_name: "Equipo".into(), created_at: 1000 };
        Vault::create(&vault_file(&legacy_dir), "frase-de-la-anterior", &secret, profile, KdfParams::INSECURE_FOR_TESTS).unwrap();
        fs::create_dir_all(&data_dir).unwrap();
        fs::write(vault_file(&data_dir), []).unwrap();
        assert!(!vault_exists(&data_dir));

        adopt_legacy_vault_if_needed(&data_dir, Some(&legacy_dir)).unwrap();
        assert!(vault_exists(&data_dir));
        Vault::unlock(&vault_file(&data_dir), "frase-de-la-anterior", &secret).unwrap()
            .change_passphrase("frase-de-la-nueva", &secret).unwrap();
        adopt_legacy_vault_if_needed(&data_dir, Some(&legacy_dir)).unwrap();
        Vault::unlock(&vault_file(&data_dir), "frase-de-la-nueva", &secret).unwrap();

        // Si perdió su contenido pero hay sesiones guardadas, tampoco se reemplaza.
        fs::write(vault_file(&data_dir), []).unwrap();
        fs::write(data_dir.join("yogurt.db"), [1; 64]).unwrap();
        assert!(vault_exists(&data_dir));
        adopt_legacy_vault_if_needed(&data_dir, Some(&legacy_dir)).unwrap();
        assert!(fs::read(vault_file(&data_dir)).unwrap().is_empty());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn lo_que_la_app_anterior_dejo_a_medias_no_traba_la_nueva() {
        let root = std::env::temp_dir().join(format!("escriba-anterior-{}", Uuid::new_v4()));
        let (legacy_dir, data_dir) = (root.join("com.fischmati.escriba"), root.join("Escriba"));
        let (legacy, secret) = (vault_file(&legacy_dir), [42u8; 32]);
        fs::create_dir_all(&legacy_dir).unwrap();

        // Se cortó mientras creaba la bóveda: no hay nada para traer.
        fs::write(&legacy, []).unwrap();
        assert_eq!(adopt_legacy_vault_if_needed(&data_dir, Some(&legacy_dir)).unwrap(), None);

        // Se cortó mientras guardaba: se trae hasta lo último que llegó a guardar entero.
        let profile = Profile { display_name: "Equipo".into(), created_at: 1000 };
        Vault::create(&legacy, "frase-de-la-anterior", &secret, profile, KdfParams::INSECURE_FOR_TESTS).unwrap();
        let files = [legacy.clone(), legacy.with_extension("db-journal")];
        let cut = {
            // Con tan poca memoria, escribe en el archivo antes de terminar.
            let db = rusqlite::Connection::open(&legacy).unwrap();
            db.execute_batch(
                "PRAGMA cache_size = 1; BEGIN;
                 INSERT OR REPLACE INTO header VALUES (1, randomblob(200000));
                 INSERT INTO records VALUES ('identity', 'otra', randomblob(200000));",
            ).unwrap();
            files.each_ref().map(|f| fs::read(f).unwrap())
        };
        for (file, bytes) in files.iter().zip(cut) {
            fs::write(file, bytes).unwrap();
        }
        adopt_legacy_vault_if_needed(&data_dir, Some(&legacy_dir)).unwrap();
        Vault::unlock(&vault_file(&data_dir), "frase-de-la-anterior", &secret).unwrap();

        let _ = fs::remove_dir_all(&root);
    }

    fn use_test_keychain() {
        // El del sistema se elige al pedir la primera entrada: este tiene que venir después.
        let _ = keyring::Entry::store_status();
        keyring_core::set_default_store(keyring_core::mock::Store::new().unwrap());
    }

    const BEFORE: &str = "frase-de-antes-inventada";
    const AFTER: &str = "frase-nueva-inventada";

    fn new_vault(dir: &Path, secret: &[u8]) -> String {
        let profile = Profile { display_name: "Equipo".into(), created_at: 1000 };
        Vault::create(&vault_file(dir), BEFORE, secret, profile, KdfParams::INSECURE_FOR_TESTS).unwrap().1
    }

    fn sql(dir: &Path, sql: &str) {
        rusqlite::Connection::open(vault_file(dir)).unwrap().execute_batch(sql).unwrap();
    }

    const DISK_FULL: &str = "CREATE TRIGGER lleno BEFORE UPDATE ON header BEGIN SELECT RAISE(ABORT, 'disco lleno'); END;";
    const DISK_FREE: &str = "DROP TRIGGER lleno;";

    #[test]
    fn si_la_recuperacion_no_se_puede_guardar_sigue_valiendo_la_contrasena_anterior() {
        let _session = ONE_SESSION.lock();
        use_test_keychain();
        let root = std::env::temp_dir().join(format!("escriba-recuperar-{}", Uuid::new_v4()));
        let (data_dir, legacy_dir) = (root.join("Escriba"), root.join("com.fischmati.escriba"));

        let code = new_vault(&data_dir, &keystore::create(&vault_file(&data_dir)).unwrap());
        sql(&data_dir, DISK_FULL);
        assert!(recover(&data_dir, code.clone(), AFTER.into(), None).is_err());
        unlock(&data_dir, BEFORE.into(), None).unwrap();
        sql(&data_dir, DISK_FREE);
        recover(&data_dir, code, AFTER.into(), None).unwrap();
        unlock(&data_dir, AFTER.into(), None).unwrap();
        assert!(unlock(&data_dir, BEFORE.into(), None).is_err());

        // La que viene de la app anterior tiene su llave con la ruta de allá.
        let adopted = root.join("Adoptada");
        let code = new_vault(&legacy_dir, &keystore::create(&vault_file(&legacy_dir)).unwrap());
        sql(&legacy_dir, DISK_FULL);
        assert!(recover(&adopted, code.clone(), AFTER.into(), Some(&legacy_dir)).is_err());
        unlock(&adopted, BEFORE.into(), Some(&legacy_dir)).unwrap();
        sql(&adopted, DISK_FREE);
        recover(&adopted, code, AFTER.into(), Some(&legacy_dir)).unwrap();
        unlock(&adopted, AFTER.into(), Some(&legacy_dir)).unwrap();
        lock();
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn se_recupera_aunque_la_llave_del_equipo_falte_este_danada_o_sea_de_otra_boveda() {
        let _session = ONE_SESSION.lock();
        use_test_keychain();
        let root = std::env::temp_dir().join(format!("escriba-llave-{}", Uuid::new_v4()));
        for (name, stored) in [("falta", None), ("danada", Some(&[1u8; 5][..])), ("otra", Some(&[1u8; 32][..]))] {
            let dir = root.join(name);
            let code = new_vault(&dir, &[42u8; 32]);
            if let Some(secret) = stored {
                keystore::set(&vault_file(&dir), secret).unwrap();
            }
            assert!(unlock(&dir, BEFORE.into(), None).is_err(), "{name}");
            recover(&dir, code, AFTER.into(), None).unwrap();
            unlock(&dir, AFTER.into(), None).unwrap();
        }
        lock();
        let _ = fs::remove_dir_all(&root);
    }
}
