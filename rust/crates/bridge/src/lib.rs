//! Puente `napi-rs` (Node-API v9) de Escriba para Electron. Acá solo se convierten los tipos
//! que cruzan a JavaScript: lo que resuelve la bóveda se le pide directo y lo demás lo hace cada módulo.

mod audio_crypto;
mod keystore;
mod licensing;
mod qwen3;
mod remembered;
mod sqlcipher;
mod sync_bridge;
mod vault_state;

use std::path::Path;

use napi::{
    Error, Result, Status,
    bindgen_prelude::{Buffer, Float32Array},
};
use napi_derive::napi;
use serde::Serialize;
use serde_json::Value;
use uuid::Uuid;

use escriba_core::{
    model::{MeetingStatus, Profile, RawSegment},
    vault::UnlockedVault,
};

pub use sqlcipher::{SqlCipherDb, SqlRunResult};

fn err(msg: impl ToString) -> Error {
    Error::new(Status::GenericFailure, msg.to_string())
}

/// Deja el archivo o la carpeta solo para la cuenta de quien usa el equipo. En Windows no hace nada.
fn keep_private(path: &Path, mode: u32) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode));
    }
    #[cfg(not(unix))]
    let _ = (path, mode);
}

/// Lo que tarda no puede ocupar el hilo de la ventana.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> std::result::Result<T, String> + Send + 'static,
) -> Result<T> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| err(format!("join error: {e}")))?
        .map_err(err)
}

/// Lo que la bóveda abierta resuelve sola.
fn in_vault<T>(work: impl FnOnce(&UnlockedVault) -> escriba_core::Result<T>) -> Result<T> {
    vault_state::with_vault(|s| Ok(work(&s.vault)?)).map_err(err)
}

fn to_json<T: Serialize>(result: std::result::Result<T, String>) -> Result<Value> {
    serde_json::to_value(result.map_err(err)?).map_err(err)
}

fn segments(json: &str) -> Result<Vec<RawSegment>> {
    serde_json::from_str(json).map_err(err)
}

fn session_id(id: &str) -> Result<Uuid> {
    Uuid::parse_str(id).map_err(err)
}

fn parse_id(id: &str, invalid: &str) -> Result<Uuid> {
    Uuid::parse_str(id).map_err(|_| err(invalid))
}

fn profile_json(p: Profile) -> Value {
    serde_json::json!({ "displayName": p.display_name, "createdAt": p.created_at })
}

#[napi(object)]
pub struct Qwen3LoadOpts {
    pub worker_path: Option<String>,
    pub model_path: String,
    pub mmproj_path: String,
    pub gpu: Option<bool>,
}

#[napi(object)]
pub struct Qwen3ReadyInfo {
    pub gpu: bool,
    pub model: String,
    pub n_ctx: u32,
    pub info: String,
    pub sandboxed: bool,
    pub pid: Option<u32>,
}

#[napi(object)]
pub struct Qwen3TranscribeOpts {
    pub pcm: Float32Array,
    pub language: Option<String>,
    pub prompt: Option<String>,
    pub partial: Option<bool>,
    pub max_tokens: Option<u32>,
}

#[napi(object)]
pub struct Qwen3Heard {
    pub language: String,
    pub probability: f64,
}

#[napi(object)]
pub struct Qwen3TranscriptResult {
    pub text: String,
    pub pieces: Vec<String>,
    pub logprobs: Vec<f64>,
    pub language: String,
    pub heard: Vec<Qwen3Heard>,
    pub looped: bool,
    pub elapsed_ms: f64,
    pub audio_ms: f64,
}

#[napi(object)]
pub struct Qwen3Status {
    pub loaded: bool,
    pub sandboxed: Option<bool>,
    pub pid: Option<u32>,
    pub model: Option<String>,
}

#[napi(object)]
pub struct AudioEncMeta {
    pub plain_size: f64,
    pub ext: String,
    pub chunk_size: u32,
}

impl From<audio_crypto::AudioEncHeader> for AudioEncMeta {
    fn from(h: audio_crypto::AudioEncHeader) -> Self {
        Self { plain_size: h.plain_size as f64, ext: h.ext, chunk_size: h.chunk_size }
    }
}

#[napi]
pub async fn qwen3_asr_load(opts: Qwen3LoadOpts) -> Result<Qwen3ReadyInfo> {
    let gpu = opts.gpu.unwrap_or(true);
    let ready = blocking(move || {
        qwen3::load_blocking(opts.worker_path, opts.model_path, opts.mmproj_path, gpu)
    })
    .await?;
    Ok(Qwen3ReadyInfo {
        gpu: ready.gpu,
        model: ready.model,
        n_ctx: ready.n_ctx,
        info: ready.info,
        sandboxed: ready.sandboxed,
        pid: ready.pid,
    })
}

#[napi]
pub async fn qwen3_asr_transcribe(opts: Qwen3TranscribeOpts) -> Result<Qwen3TranscriptResult> {
    let pcm = opts.pcm.to_vec();
    let partial = opts.partial.unwrap_or(false);
    let res = blocking(move || {
        qwen3::transcribe_blocking(pcm, opts.language, opts.prompt, partial, opts.max_tokens)
    })
    .await?;
    Ok(Qwen3TranscriptResult {
        text: res.text,
        pieces: res.pieces,
        logprobs: res.logprobs,
        language: res.language,
        heard: res.heard.into_iter().map(|(language, probability)| Qwen3Heard { language, probability }).collect(),
        looped: res.looped,
        elapsed_ms: res.elapsed_ms as f64,
        audio_ms: res.audio_ms as f64,
    })
}

#[napi]
pub async fn qwen3_asr_unload() -> Result<bool> {
    blocking(|| Ok(qwen3::unload_blocking())).await
}

#[napi]
pub fn qwen3_asr_status() -> Qwen3Status {
    let s = qwen3::status_snapshot();
    Qwen3Status {
        loaded: s.loaded,
        sandboxed: s.sandboxed,
        pid: s.pid,
        model: s.model,
    }
}

// ---------- bóveda, base cifrada y audio ----------

#[napi]
pub fn vault_status(data_dir: String, legacy_dir: Option<String>) -> Result<Value> {
    to_json(Ok(vault_state::status(Path::new(&data_dir), legacy_dir.as_deref().map(Path::new))))
}

#[napi]
pub async fn vault_create(data_dir: String, display_name: String, passphrase: String) -> Result<Value> {
    let (recovery_code, profile) =
        blocking(move || vault_state::create(Path::new(&data_dir), display_name, passphrase)).await?;
    Ok(serde_json::json!({ "recoveryCode": recovery_code, "profile": profile_json(profile) }))
}

#[napi]
pub fn vault_seal_access(data_dir: String, passphrase: String) -> Result<Buffer> {
    remembered::seal(Path::new(&data_dir), passphrase).map(Buffer::from).map_err(err)
}

#[napi]
pub fn vault_forget_access(data_dir: String) -> Result<()> {
    remembered::forget(Path::new(&data_dir)).map_err(err)
}

#[napi]
pub async fn vault_open_access(data_dir: String, sealed: Buffer) -> Result<()> {
    tokio::task::spawn_blocking(move || remembered::unlock(Path::new(&data_dir), &sealed))
        .await
        .map_err(|_| err("No se pudo abrir el acceso guardado"))?
        .map_err(err)
}

#[napi]
pub async fn vault_unlock(data_dir: String, passphrase: String, legacy_dir: Option<String>) -> Result<Value> {
    let profile = blocking(move || {
        vault_state::unlock(Path::new(&data_dir), passphrase, legacy_dir.as_deref().map(Path::new))
    })
    .await?;
    Ok(serde_json::json!({ "profile": profile_json(profile) }))
}

#[napi]
pub async fn vault_recover(
    data_dir: String,
    recovery_code: String,
    new_passphrase: String,
    legacy_dir: Option<String>,
) -> Result<Value> {
    let profile = blocking(move || {
        vault_state::recover(Path::new(&data_dir), recovery_code, new_passphrase, legacy_dir.as_deref().map(Path::new))
    })
    .await?;
    Ok(profile_json(profile))
}

#[napi]
pub async fn vault_change_passphrase(current_passphrase: String, new_passphrase: String) -> Result<()> {
    blocking(move || vault_state::change_passphrase(current_passphrase, new_passphrase)).await
}

#[napi]
pub fn vault_rename_profile(expected: String, name: String) -> Result<String> {
    vault_state::rename_profile(&expected, &name).map_err(err)
}

#[napi]
pub fn vault_lock() -> bool {
    vault_state::lock()
}

/// Abre `yogurt.db` con la clave SQLCipher derivada en Rust desde la bóveda abierta (la clave nunca toca JS).
#[napi]
pub fn open_vault_store_db(db_path: String) -> Result<SqlCipherDb> {
    vault_state::open_vault_store_db(&db_path).map_err(err)
}

/// Exporta sesiones de `vault.db` (bóveda legacy o compartidas) para poblar `yogurt.db` sin perder ninguna.
#[napi]
pub fn vault_export_legacy_sessions(ids: Option<Vec<String>>, transcript_only: Option<bool>) -> Result<Value> {
    to_json(vault_state::export_legacy_sessions(ids, transcript_only.unwrap_or(false)))
}

#[napi]
pub async fn vault_export_legacy_audio_enc(meeting_id: String, dest_enc_path: String) -> Result<bool> {
    blocking(move || vault_state::export_legacy_audio_encrypted(&meeting_id, Path::new(&dest_enc_path))).await
}

#[napi]
pub async fn encrypt_audio_file(plain_path: String, enc_path: String, ext: String) -> Result<f64> {
    let key = vault_state::audio_master_key().map_err(err)?;
    let size = blocking(move || audio_crypto::encrypt_file(&key, Path::new(&plain_path), Path::new(&enc_path), &ext)).await?;
    Ok(size as f64)
}

#[napi]
pub fn audio_enc_meta(enc_path: String) -> Result<AudioEncMeta> {
    Ok(audio_crypto::read_header(Path::new(&enc_path)).map_err(err)?.into())
}

#[napi]
pub fn decrypt_audio_range(enc_path: String, start: f64, end: f64) -> Result<Buffer> {
    if start < 0.0 || end < start {
        return Err(err("Rango de audio inválido"));
    }
    let key = vault_state::audio_master_key().map_err(err)?;
    let bytes = audio_crypto::decrypt_range(&key, Path::new(&enc_path), start as u64, end as u64).map_err(err)?;
    Ok(Buffer::from(bytes))
}

#[napi]
pub async fn decrypt_audio_to_file(enc_path: String, dest_path: String) -> Result<AudioEncMeta> {
    let key = vault_state::audio_master_key().map_err(err)?;
    let header =
        blocking(move || audio_crypto::decrypt_to_file(&key, Path::new(&enc_path), Path::new(&dest_path))).await?;
    Ok(header.into())
}

// ---------- licencia, contactos, sincronización y división ----------

#[napi]
pub fn license_status(data_dir: String, pubkey_hex: Option<String>) -> Result<Value> {
    to_json(Ok(licensing::status(Path::new(&data_dir), pubkey_hex.as_deref())))
}

#[napi]
pub fn license_activate(data_dir: String, key: String, pubkey_hex: Option<String>) -> Result<Value> {
    to_json(licensing::activate(Path::new(&data_dir), &key, pubkey_hex.as_deref()))
}

#[napi]
pub fn license_remove(data_dir: String, pubkey_hex: Option<String>) -> Result<Value> {
    to_json(Ok(licensing::remove(Path::new(&data_dir), pubkey_hex.as_deref())))
}

#[napi]
pub fn sync_get_settings() -> Result<Value> {
    to_json(sync_bridge::get_settings())
}

#[napi]
pub fn sync_save_settings(sync_enabled: Option<bool>, relay_url: Option<String>) -> Result<Value> {
    to_json(sync_bridge::save_settings(sync_enabled, relay_url))
}

#[napi]
pub fn contacts_list() -> Result<Vec<Value>> {
    in_vault(|v| Ok(v.contacts()?.iter().map(|c| sync_bridge::contact_json(v, c)).collect()))
}

#[napi]
pub fn invites_list() -> Result<Vec<Value>> {
    let invites = in_vault(UnlockedVault::invites)?;
    Ok(invites.into_iter().map(|i| serde_json::json!({ "inviteId": i.invite_id, "label": i.label })).collect())
}

#[napi]
pub async fn invite_create(label: Option<String>) -> Result<Value> {
    let (invite_id, code) = sync_bridge::invite_create(label).await.map_err(err)?;
    Ok(serde_json::json!({ "inviteId": invite_id, "code": code }))
}

#[napi]
pub fn invite_code(invite_id: String) -> Result<String> {
    in_vault(|v| v.invite_code(&invite_id))?.ok_or_else(|| err("La invitación ya no está disponible"))
}

#[napi]
pub async fn invite_cancel(invite_id: String) -> Result<bool> {
    sync_bridge::invite_cancel(invite_id).await.map_err(err)
}

#[napi]
pub async fn invite_join(code: String) -> Result<Value> {
    sync_bridge::invite_join(code).await.map_err(err)
}

#[napi]
pub fn contact_verify(id: String, verified: bool) -> Result<Value> {
    let id = parse_id(&id, "ID de contacto inválido")?;
    in_vault(|v| Ok(sync_bridge::contact_json(v, &v.set_contact_verified(&id, verified)?)))
}

#[napi]
pub fn contact_delete(id: String) -> Result<bool> {
    let id = parse_id(&id, "ID de contacto inválido")?;
    in_vault(|v| v.delete_contact(&id))?;
    Ok(true)
}

#[napi]
pub fn sync_mirror_and_share(
    meeting_id: String,
    title: String,
    language: String,
    started_at: f64,
    ended_at: Option<f64>,
    segments_json: String,
    share_with_ids: Vec<String>,
    summary: Option<String>,
    summary_edited: Option<bool>,
) -> Result<u32> {
    let n = sync_bridge::mirror_and_share_meeting(
        &meeting_id,
        &title,
        &language,
        started_at as i64,
        ended_at.map(|v| v as i64),
        &segments(&segments_json)?,
        &share_with_ids,
        summary.as_deref(),
        summary_edited.unwrap_or(false),
    )
    .map_err(err)?;
    Ok(n as u32)
}

#[napi]
pub fn vault_delete_local_data(meeting_id: String, audio_only: bool) -> Result<()> {
    let id = session_id(&meeting_id)?;
    in_vault(|v| {
        if audio_only {
            return v.delete_meeting_audio(&id);
        }
        match v.delete_meeting(&id) {
            Err(escriba_core::Error::NotFound(_)) => Ok(()),
            result => result,
        }
    })
}

#[napi]
pub fn sync_local_capture(id: String, active: bool) -> Result<()> {
    let id = session_id(&id)?;
    in_vault(|v| {
        v.set_local_capture(id, active);
        Ok(())
    })
}

#[napi]
pub fn sync_remember_pause(
    id: String,
    title: String,
    language: String,
    started_at: f64,
    closed: f64,
    resumed: f64,
    start_ms: f64,
    segments_json: String,
) -> Result<()> {
    let id = session_id(&id)?;
    let rows = segments(&segments_json)?;
    vault_state::with_vault(|s| {
        let v = &s.vault;
        let m = v.ensure_local_meeting_with_id(id, &title, &language, started_at as i64, Some(closed as i64))?;
        // Sign previous private rows solely for the local boundary. Never
        // transmit anything as a side effect of resuming a delayed session.
        if v.is_mine(&m) && m.shared_with.is_empty() {
            sync_bridge::append_missing(v, &id, &rows)?;
        }
        Ok(v.remember_pause(&id, closed as i64, resumed as i64, start_ms as u64)?)
    }).map_err(err)
}

#[napi]
pub fn sync_begin_live(id: String, title: String, language: String, started_at: f64, recipients: Vec<String>) -> Result<()> {
    sync_bridge::begin_live(&id, &title, &language, started_at as i64, recipients).map_err(err)
}

#[napi]
pub fn sync_live_transcript(
    id: String, segments_json: String, snapshot: bool, ended_at: Option<f64>,
    partial: Option<bool>, echoes_json: Option<String>,
) -> Result<()> {
    let segs = segments(&segments_json)?;
    let echoes: Vec<sync_bridge::EchoTag> = serde_json::from_str(echoes_json.as_deref().unwrap_or("[]")).map_err(err)?;
    sync_bridge::live_transcript(&id, &segs, snapshot, ended_at.map(|t| t as i64), partial.unwrap_or(false), &echoes).map_err(err)
}

#[napi]
pub fn sync_open_live_ids() -> Result<Vec<String>> {
    in_vault(|v| {
        let live = v.meetings()?.into_iter().filter(|m| v.is_mine(m) && m.status == MeetingStatus::Recording);
        Ok(live.map(|m| m.id.to_string()).collect())
    })
}

#[napi]
pub fn sync_update_shared_meeting(
    meeting_id: String,
    title: String,
    segments_json: String,
    summary: Option<String>,
    summary_edited: Option<bool>,
    ended_at: Option<f64>,
    complete_transcript: Option<bool>,
) -> Result<bool> {
    sync_bridge::sync_update_shared_meeting(
        &meeting_id,
        &title,
        &segments(&segments_json)?,
        summary.as_deref(),
        summary_edited.unwrap_or(false),
        ended_at.map(|at| at as i64),
        complete_transcript.unwrap_or(false),
    )
    .map_err(err)
}

#[napi]
pub fn sync_request_title(id: String, contact: String, previous: String, title: String) -> Result<()> {
    let id = parse_id(&id, "Sesión inválida")?;
    let contact = parse_id(&contact, "Contacto inválido")?;
    in_vault(|v| v.request_meeting_title(&id, contact, &previous, &title))
}

#[napi]
pub fn sync_correct_transcript(meeting_id: String, revision: u32, seq: u32, before: String, text: String, offsets: Vec<u32>) -> Result<()> {
    let id = session_id(&meeting_id)?;
    let offsets: Vec<usize> = offsets.into_iter().map(|v| v as usize).collect();
    in_vault(|v| v.correct_transcript(&id, u64::from(revision), seq, &before, &text, &offsets))
}

#[napi]
pub fn sync_edit_speakers(meeting_id: String, revision: u32, changes_json: String) -> Result<()> {
    let changes = serde_json::from_str(&changes_json).map_err(err)?;
    sync_bridge::edit_speakers(&meeting_id, revision, changes).map_err(err)
}

#[napi]
pub fn division_info(meeting_id: String, metadata_only: Option<bool>) -> Result<Option<Value>> {
    sync_bridge::division_info(&meeting_id, metadata_only.unwrap_or(false)).map_err(err)
}

#[napi]
pub fn division_split(meeting_id: String, seq: u32) -> Result<String> {
    let id = parse_id(&meeting_id, "ID de sesión inválido")?;
    Ok(in_vault(|v| v.split_meeting(&id, seq))?.to_string())
}

/// Se sigue grabando una sesión que terminó en `closed` (ninguno: se había cortado). Lo nuevo empieza en `start_ms` de su audio.
#[napi]
pub fn division_resumed(id: String, closed: Option<f64>, start_ms: f64) -> Result<()> {
    let id = session_id(&id)?;
    in_vault(|v| v.end_cuts(&id, closed.map(|end| end as i64), start_ms as u64))
}

#[napi]
pub fn division_request_split(meeting_id: String, seq: u32) -> Result<bool> {
    let id = parse_id(&meeting_id, "ID de sesión inválido")?;
    in_vault(|v| v.request_meeting_split(&id, seq))?;
    Ok(true)
}

#[napi]
pub fn division_dismiss_split(meeting_id: String, seq: u32) -> Result<bool> {
    let id = parse_id(&meeting_id, "ID de sesión inválido")?;
    in_vault(|v| v.dismiss_split(&id, seq))?;
    Ok(true)
}

#[napi]
pub async fn sync_tick() -> Result<Value> {
    to_json(sync_bridge::sync_tick().await)
}
