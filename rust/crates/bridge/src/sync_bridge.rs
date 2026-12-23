//! Puente de sincronización E2EE, contactos, invitaciones y división de sesiones sobre
//! `crates/core::UnlockedVault` + `crates/relay::client::RelayClient`.
//!
//! Mantiene todo el estado de protocolo/identidad/contactos/división aislado en `vault.db`
//! sin alterar el schema de `yogurt.db`.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    sync::OnceLock,
};

use escriba_core::{
    division::LONG_PAUSE_MS,
    identity::Identity,
    invite::InviteSecrets,
    model::{Contact, ContactStatus, MeetingStatus, RawSegment},
    now_ms,
    vault::{Incoming, UnlockedVault},
};
use escriba_relay::client::{ClientError, RelayClient};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::vault_state::with_vault;

pub const DEFAULT_RELAY_URL: &str = match option_env!("ESCRIBA_DEFAULT_RELAY") {
    Some(url) if !url.is_empty() => url,
    _ => "https://escriba-relay.escriba-relay-cf.workers.dev",
};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncSettings {
    #[serde(default = "default_sync_enabled")]
    pub sync_enabled: bool,
    #[serde(default = "default_relay_url")]
    pub relay_url: String,
}

fn default_sync_enabled() -> bool {
    true
}

fn default_relay_url() -> String {
    std::env::var("ESCRIBA_RELAY_URL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_RELAY_URL.to_string())
}

impl Default for SyncSettings {
    fn default() -> Self {
        Self {
            sync_enabled: default_sync_enabled(),
            relay_url: default_relay_url(),
        }
    }
}

fn relay_client() -> &'static RelayClient {
    static CLIENT: OnceLock<RelayClient> = OnceLock::new();
    CLIENT.get_or_init(RelayClient::new)
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactDto {
    pub id: String,
    pub display_name: String,
    pub relay_url: String,
    pub status: String,
    pub verified: bool,
    pub paired_at: i64,
    pub safety_number: String,
}

fn to_contact_dto(v: &escriba_core::vault::UnlockedVault, c: &Contact) -> ContactDto {
    ContactDto {
        id: c.id.to_string(),
        display_name: c.display_name.clone(),
        relay_url: c.relay_url.clone(),
        status: match c.status {
            ContactStatus::Pending => "pending",
            ContactStatus::Active => "active",
        }
        .into(),
        verified: c.verified,
        paired_at: c.paired_at,
        safety_number: v.safety_number(c),
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InviteDto {
    pub invite_id: String,
    pub label: Option<String>,
    pub created_at: i64,
    pub expires_at: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatusDto {
    pub online: bool,
    pub disabled: bool,
    pub pending: usize,
    pub inactive_contacts: Vec<String>,
    pub error: Option<String>,
    pub at: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", tag = "kind")]
pub enum SyncEventDto {
    Paired { name: String, contact_id: String },
    PairConfirmed { name: String, contact_id: String },
    ContactNameChanged { contact_id: String },
    MeetingShared { meeting_id: String, title: String, from: String },
    MeetingUpdated { meeting_id: String },
    SpeakersUpdated { meeting_id: String },
    TitleUpdated { meeting_id: String, previous: String },
    Segments { meeting_id: String, count: usize },
    SummaryShared { meeting_id: String, from: String },
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncTickResult {
    pub status: SyncStatusDto,
    pub events: Vec<SyncEventDto>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MirrorSegmentInput {
    pub start_ms: u64,
    pub end_ms: u64,
    pub speaker: Option<String>,
    pub text: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DivisionInfoDto {
    pub meeting_id: String,
    pub mine: bool,
    pub recording: bool,
    pub participants: Vec<ParticipantDto>,
    pub threshold_ms: u64,
    pub dismissed: Vec<u32>,
    pub hidden_echoes: Vec<u32>,
    pub resumes: BTreeMap<u32, u64>,
    pub pending_split_request: Option<PendingSplitDto>,
    pub segments: Vec<DivisionSegmentDto>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParticipantDto {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingSplitDto {
    pub seq: u32,
    pub status: String,
    pub author: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DivisionSegmentDto {
    pub seq: u32,
    pub start_ms: u64,
    pub end_ms: u64,
    pub speaker: Option<String>,
    pub text: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitResultDto {
    pub child_id: String,
    pub child_title: String,
    pub child_started_at: i64,
    pub parent_segments: Vec<DivisionSegmentDto>,
    pub child_segments: Vec<DivisionSegmentDto>,
}

pub fn get_settings() -> Result<SyncSettings, String> {
    with_vault(|s| {
        let mut st: SyncSettings = s.vault.settings().map_err(|e| e.to_string())?;
        if st.relay_url.trim().is_empty() {
            st.relay_url = default_relay_url();
        }
        Ok(st)
    })
}

pub fn save_settings(sync_enabled: Option<bool>, relay_url: Option<String>) -> Result<SyncSettings, String> {
    with_vault(|s| {
        let mut st: SyncSettings = s.vault.settings().map_err(|e| e.to_string())?;
        if let Some(en) = sync_enabled {
            st.sync_enabled = en;
        }
        if let Some(url) = relay_url {
            let trimmed = url.trim().trim_end_matches('/').to_string();
            if !escriba_core::vault::valid_relay_url(&trimmed) {
                return Err("La URL del relay debe empezar con https://".into());
            }
            st.relay_url = trimmed;
        } else if st.relay_url.trim().is_empty() {
            st.relay_url = default_relay_url();
        }
        s.vault.save_settings(&st).map_err(|e| e.to_string())?;
        Ok(st)
    })
}

pub fn contacts_list() -> Result<Vec<ContactDto>, String> {
    with_vault(|s| {
        let list = s.vault.contacts().map_err(|e| e.to_string())?;
        Ok(list.iter().map(|c| to_contact_dto(&s.vault, c)).collect())
    })
}

pub fn invites_list() -> Result<Vec<InviteDto>, String> {
    with_vault(|s| {
        let list = s.vault.invites().map_err(|e| e.to_string())?;
        Ok(list
            .into_iter()
            .map(|i| InviteDto {
                invite_id: i.invite_id,
                label: i.label,
                created_at: i.created_at,
                expires_at: i.created_at + 7 * 86_400_000,
            })
            .collect())
    })
}

pub async fn invite_create(label: Option<String>) -> Result<(String, String), String> {
    let settings = get_settings()?;
    let created = with_vault(|s| {
        s.vault
            .create_invite(&settings.relay_url, label)
            .map_err(|e| e.to_string())
    })?;
    let published = relay_client()
        .put_slot(
            &settings.relay_url,
            &created.invite_id,
            created.sealed_offer,
            &created.delete_token,
        )
        .await;
    if let Err(e) = published {
        let _ = with_vault(|s| {
            let _ = s.vault.cancel_invite(&created.invite_id);
            Ok(())
        });
        return Err(e.to_string());
    }
    Ok((created.invite_id, created.display_code))
}

pub fn invite_code(invite_id: &str) -> Result<String, String> {
    with_vault(|s| {
        s.vault
            .invite_code(invite_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "La invitación ya no está disponible".to_string())
    })
}

pub async fn invite_cancel(invite_id: String) -> Result<bool, String> {
    let settings = get_settings()?;
    let token = with_vault(|s| s.vault.cancel_invite(&invite_id).map_err(|e| e.to_string()))?;
    if let Some(delete_token) = token {
        let _ = relay_client()
            .delete_slot(&settings.relay_url, &invite_id, &delete_token)
            .await;
        return Ok(true);
    }
    Ok(false)
}

pub async fn invite_join(code: String) -> Result<ContactDto, String> {
    let settings = get_settings()?;
    let secrets = InviteSecrets::from_code(&code).map_err(|e| e.to_string())?;
    let sealed = relay_client()
        .get_slot(&settings.relay_url, &secrets.invite_id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Ese código no existe, ya fue usado o venció".to_string())?;
    let offer = secrets.open_offer(&sealed).map_err(|e| e.to_string())?;
    let dto = with_vault(|s| {
        let c = s
            .vault
            .accept_offer(&secrets, &offer, &settings.relay_url)
            .map_err(|e| e.to_string())?;
        Ok(to_contact_dto(&s.vault, &c))
    })?;
    Ok(dto)
}

pub fn contact_verify(id: &str, verified: bool) -> Result<ContactDto, String> {
    let uid = Uuid::parse_str(id).map_err(|_| "ID de contacto inválido".to_string())?;
    with_vault(|s| {
        let c = s
            .vault
            .set_contact_verified(&uid, verified)
            .map_err(|e| e.to_string())?;
        Ok(to_contact_dto(&s.vault, &c))
    })
}

pub fn contact_delete(id: &str) -> Result<bool, String> {
    let uid = Uuid::parse_str(id).map_err(|_| "ID de contacto inválido".to_string())?;
    with_vault(|s| {
        s.vault.delete_contact(&uid).map_err(|e| e.to_string())?;
        Ok(true)
    })
}

fn sync_summary_into_vault(
    vault: &escriba_core::vault::UnlockedVault,
    uid: &Uuid,
    summary: Option<&str>,
    summary_edited: bool,
    share_to_participants: bool,
) -> Result<bool, String> {
    let Some(raw_text) = summary else {
        return Ok(false);
    };
    let text = raw_text.trim();
    if text.is_empty() {
        return Ok(false);
    }
    let summaries = vault.summaries(uid).map_err(|e| e.to_string())?;
    let selected_id = vault.selected_summary(uid).map_err(|e| e.to_string())?;
    let current = selected_id
        .and_then(|sid| summaries.iter().find(|sum| sum.id == sid))
        .or_else(|| summaries.iter().max_by_key(|sum| sum.created_at));

    let same_text = current.is_some_and(|c| c.text.trim() == text);
    let already_shared = current.is_some_and(|c| c.shared);
    if same_text && (!share_to_participants || already_shared) {
        return Ok(false);
    }

    let saved = if same_text {
        current.unwrap().clone()
    } else if summary_edited
        && let Some(cur) = current
        && cur.author == vault.identity().public().sign_pk
    {
        vault.edit_summary(&cur.id, text).map_err(|e| e.to_string())?
    } else {
        vault
            .save_summary(uid, "escriba", text, "local")
            .map_err(|e| e.to_string())?
    };

    if share_to_participants {
        let m = vault.meeting(uid).map_err(|e| e.to_string())?;
        if !m.shared_with.is_empty() {
            vault.share_summary(&saved.id).map_err(|e| e.to_string())?;
        }
    }
    Ok(true)
}

impl From<&MirrorSegmentInput> for RawSegment {
    fn from(seg: &MirrorSegmentInput) -> Self {
        Self {
            start_ms: seg.start_ms,
            end_ms: seg.end_ms,
            speaker: seg.speaker.clone(),
            text: seg.text.clone(),
        }
    }
}

/// Las dos pistas pueden terminar de transcribirse en distinto orden. El índice
/// temporal de SQL no es la secuencia firmada. Conservamos también repeticiones
/// legítimas y excluimos el nombre, que se puede corregir por separado.
pub(crate) fn append_missing(v: &UnlockedVault, id: &Uuid, segments: &[MirrorSegmentInput]) -> Result<bool, String> {
    reconcile_snapshot(v, id, segments, &[], false)
}

// Only the local bridge sees this fingerprint. No hidden text is sent or signed.
// The sequence number, already known to the recipient, is the only wire change.
pub(crate) type EchoTag = (u64, u64, [u8; 32]);

fn reconcile_snapshot(
    v: &UnlockedVault, id: &Uuid, segments: &[MirrorSegmentInput], echoes: &[EchoTag], complete: bool,
) -> Result<bool, String> {
    let signed = v.segments(id).map_err(|e| e.to_string())?;
    let previous = v.hidden_echoes(id).map_err(|e| e.to_string())?;
    let mut hidden = previous.clone();
    let mut candidates = HashMap::new();
    for tag in echoes {
        *candidates.entry(*tag).or_insert(0usize) += 1;
    }
    let mut seen = HashMap::new();
    for seg in &signed {
        if !candidates.is_empty() && seg.speaker.as_deref() == Some("me") {
            let tag = (seg.start_ms, seg.end_ms, escriba_core::crypto::sha256(&[seg.text.as_bytes()]));
            if let Some(n) = candidates.get_mut(&tag) && *n > 0 {
                *n -= 1;
                hidden.insert(seg.seq);
                // This signed microphone copy is explicitly hidden in SQL.
                // It cannot stand in for a simultaneous late remote line.
                continue;
            }
        }
        seen.entry((seg.start_ms, seg.end_ms, seg.text.as_str())).or_insert_with(Vec::new).push(seg.seq);
    }
    // If both tracks have identical words and timing, match visible rows first.
    // Only an extra visible occurrence can restore an already hidden copy.
    for seqs in seen.values_mut().filter(|s| s.len() > 1) {
        seqs.sort_unstable_by_key(|seq| !hidden.contains(seq));
    }
    let mut missing = Vec::new();
    for seg in segments {
        let text = seg.text.trim();
        if text.is_empty() {
            continue;
        }
        match seen.get_mut(&(seg.start_ms, seg.end_ms, text)).and_then(Vec::pop) {
            Some(seq) => { hidden.remove(&seq); }
            None => missing.push(RawSegment::from(seg)),
        }
    }
    // Only a completed transcript can supersede previously signed lines.
    // Preserve their signatures and publish the visible set on the same
    // revision channel as late echoes. Retry safely if the second write fails.
    if complete && !segments.is_empty() {
        hidden.extend(seen.into_values().flatten());
    }
    if !missing.is_empty() {
        v.append_transcript(id, &missing).map_err(|e| e.to_string())?;
    }
    let visibility_changed = hidden != previous && v.set_echo_visibility(id, hidden).map_err(|e| e.to_string())?;
    let arranged = v.arrange(id).map_err(|e| e.to_string())?;
    Ok(visibility_changed || arranged || !missing.is_empty())
}

pub fn begin_live(id: &str, title: &str, language: &str, started_at: i64, recipients: Vec<String>) -> Result<(), String> {
    let id = Uuid::parse_str(id).map_err(|_| "Sesión inválida".to_string())?;
    let contacts: Vec<Uuid> = recipients.iter().map(|s| Uuid::parse_str(s))
        .collect::<Result<_, _>>().map_err(|_| "Contacto inválido".to_string())?;
    with_vault(|s| {
        let v = &s.vault;
        if !v.settings::<SyncSettings>().map_err(|e| e.to_string())?.sync_enabled {
            return Err("Activá la sincronización antes de compartir en vivo.".into());
        }
        v.ensure_local_meeting_with_id(id, title, language, started_at, None).map_err(|e| e.to_string())?;
        v.start_live_share(&id, &contacts).map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn live_transcript(
    id: &str, segments: &[MirrorSegmentInput], snapshot: bool, ended_at: Option<i64>, partial: bool, echoes: &[EchoTag],
) -> Result<(), String> {
    let id = Uuid::parse_str(id).map_err(|_| "Sesión inválida".to_string())?;
    with_vault(|s| {
        let v = &s.vault;
        let m = v.meeting(&id).map_err(|e| e.to_string())?;
        if v.is_mine(&m) && m.status == MeetingStatus::Ended && ended_at.is_some() && m.ended_at == ended_at {
            // The close transaction may have succeeded even if its caller lost the response.
            return Ok(());
        }
        if !v.is_mine(&m) || m.status != MeetingStatus::Recording {
            return Err("Esta sesión ya no se está compartiendo en vivo.".into());
        }
        if !m.shared_with.is_empty() {
            if snapshot || ended_at.is_some() {
                reconcile_snapshot(v, &id, segments, echoes, ended_at.is_some() && !partial)?;
            } else if !segments.is_empty() {
                let raw: Vec<_> = segments.iter().map(RawSegment::from).collect();
                v.append_transcript(&id, &raw).map_err(|e| e.to_string())?;
            }
        }
        if let Some(stopped_at) = ended_at {
            v.finish_recording_at(&id, partial, Vec::new(), stopped_at).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
}

pub fn open_live_ids() -> Result<Vec<String>, String> {
    with_vault(|s| {
        Ok(s.vault.meetings().map_err(|e| e.to_string())?.into_iter()
            .filter(|m| s.vault.is_mine(m) && m.status == MeetingStatus::Recording)
            .map(|m| m.id.to_string()).collect())
    })
}

/// Espeja una sesión de `yogurt.db` en `vault.db` (mismo UUID, firma Ed25519 en segmentos)
/// y opcionalmente la comparte con los contactos activos indicados (incluyendo resumen si existe).
pub fn mirror_and_share_meeting(
    meeting_id: &str,
    title: &str,
    language: &str,
    started_at: i64,
    ended_at: Option<i64>,
    segments: &[MirrorSegmentInput],
    share_with_ids: &[String],
    summary: Option<&str>,
    summary_edited: bool,
) -> Result<usize, String> {
    let uid = Uuid::parse_str(meeting_id).map_err(|_| "ID de sesión inválido".to_string())?;
    let contact_uuids: Vec<Uuid> = share_with_ids
        .iter()
        .map(|s| Uuid::parse_str(s).map_err(|_| "ID de contacto inválido".to_string()))
        .collect::<Result<_, _>>()?;

    with_vault(|s| {
        let m = s
            .vault
            .ensure_local_meeting_with_id(uid, title, language, started_at, ended_at)
            .map_err(|e| e.to_string())?;
        if s.vault.is_mine(&m) {
            if !title.trim().is_empty() && m.title != title.trim() {
                s.vault.rename_meeting(&uid, title).map_err(|e| e.to_string())?;
            }
            // Its callers wait for a finished transcript: what it no longer has was replaced.
            reconcile_snapshot(&s.vault, &uid, segments, &[], true)?;
            if !contact_uuids.is_empty() {
                s.vault
                    .share_existing_meeting(&uid, &contact_uuids)
                    .map_err(|e| e.to_string())?;
            }
            let updated_m = s.vault.meeting(&uid).map_err(|e| e.to_string())?;
            sync_summary_into_vault(
                &s.vault,
                &uid,
                summary,
                summary_edited,
                !updated_m.shared_with.is_empty(),
            )?;
        }
        let verified_count = s.vault.verify_transcript(&uid).map_err(|e| e.to_string())?;
        Ok(verified_count)
    })
}

/// Si una sesión YA fue compartida con contactos en `vault.db` y pertenece a esta bóveda,
/// propaga automáticamente cambios locales (renombrado, segmentos nuevos tras reanudar,
/// y resúmenes generados/editados) hacia la bandeja de salida E2EE. No crea registros nuevos
/// para sesiones privadas no compartidas: si ya tenían copia firmada, una transcripción
/// completa reemplaza sus líneas.
pub fn sync_update_shared_meeting(
    meeting_id: &str,
    title: &str,
    segments: &[MirrorSegmentInput],
    summary: Option<&str>,
    summary_edited: bool,
    ended_at: Option<i64>,
    complete_transcript: bool,
) -> Result<bool, String> {
    let uid = Uuid::parse_str(meeting_id).map_err(|_| "ID de sesión inválido".to_string())?;
    with_vault(|s| {
        let Ok(m) = s.vault.meeting(&uid) else {
            return Ok(false);
        };
        if !s.vault.is_mine(&m) || (!complete_transcript && m.shared_with.is_empty() && !m.division.resumed()) {
            return Ok(false);
        }
        let mut changed = false;
        if !title.trim().is_empty() && m.title != title.trim() {
            s.vault.rename_meeting(&uid, title).map_err(|e| e.to_string())?;
            changed = true;
        }
        changed |= reconcile_snapshot(&s.vault, &uid, segments, &[], complete_transcript)?;
        // A delayed resume never announces Recording. It still needs the new
        // end time, including a stop for which no more words were recognized.
        if let Some(at) = ended_at.filter(|at| m.ended_at.is_none_or(|old| *at > old)) {
            s.vault.finish_recording_at(&uid, false, Vec::new(), at).map_err(|e| e.to_string())?;
            changed = true;
        }
        if !m.shared_with.is_empty() && sync_summary_into_vault(&s.vault, &uid, summary, summary_edited, true)? {
            changed = true;
        }
        Ok(changed)
    })
}

pub fn request_title(id: &str, contact: &str, previous: &str, title: &str) -> Result<(), String> {
    let id = Uuid::parse_str(id).map_err(|_| "Sesión inválida".to_string())?;
    let contact = Uuid::parse_str(contact).map_err(|_| "Contacto inválido".to_string())?;
    with_vault(|s| s.vault.request_meeting_title(&id, contact, previous, title).map_err(|e| e.to_string()))
}

/// Corrige turnos sin tocar el texto firmado, las voces no seleccionadas ni el audio.
pub fn edit_speakers(
    meeting_id: &str,
    revision: u32,
    changes: BTreeMap<u32, Vec<(usize, String)>>,
) -> Result<(), String> {
    use escriba_core::speakers::{SegmentAssignment, SpeakerEdit, Turn};
    let uid = Uuid::parse_str(meeting_id).map_err(|_| "Sesión inválida".to_owned())?;
    with_vault(|s| {
        let v = &s.vault;
        let notes = v.speaker_notes(&uid).map_err(|e| e.to_string())?;
        let mut names = notes.names;
        let mut assignments = Vec::new();
        let mut next = 1u32;
        for (seq, labels) in changes {
            if labels.is_empty() {
                return Err("Falta la voz de un turno".to_owned());
            }
            let mut turns = Vec::with_capacity(labels.len());
            for (at, label) in labels {
                let label = label.trim();
                if label.is_empty() || label == "me" || label.chars().count() > 60 {
                    return Err("Nombre de voz inválido".to_owned());
                }
                let voice = match names.iter().find(|(_, n)| n.as_str() == label) {
                    Some((key, _)) => key.clone(),
                    None => {
                        while names.contains_key(&format!("Persona {next}")) { next += 1; }
                        let key = format!("Persona {next}");
                        names.insert(key.clone(), label.to_owned());
                        key
                    }
                };
                turns.push(Turn { at, voice: Some(voice) });
            }
            assignments.push(SegmentAssignment { seq, turns });
        }
        v.edit_speakers(&uid, u64::from(revision), SpeakerEdit::Names { names, assignments })
            .map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn division_info(meeting_id: &str, metadata_only: bool) -> Result<Option<DivisionInfoDto>, String> {
    let uid = Uuid::parse_str(meeting_id).map_err(|_| "ID de sesión inválido".to_string())?;
    with_vault(|s| {
        let Ok(m) = s.vault.meeting(&uid) else {
            return Ok(None);
        };
        let mine = s.vault.is_mine(&m);
        let segs = if metadata_only {
            Vec::new()
        } else {
            s.vault.segments(&uid).map_err(|e| e.to_string())?
        };
        let participants: Vec<ParticipantDto> = m
            .shared_with
            .iter()
            .filter_map(|cid| {
                s.vault.contact(cid).ok().map(|c| ParticipantDto {
                    id: c.id.to_string(),
                    name: c.display_name,
                })
            })
            .collect();
        let author_name = if mine {
            None
        } else {
            participants.first().map(|p| p.name.clone())
        };
        let pending_split_request = s
            .vault
            .split_request_view(&uid)
            .map_err(|e| e.to_string())?
            .map(|req| PendingSplitDto {
                seq: req.first,
                status: serde_json::to_value(req.status)
                    .ok()
                    .and_then(|v| v.as_str().map(str::to_owned))
                    .unwrap_or_else(|| "queued".into()),
                author: author_name.clone(),
            });
        let resumes = m
            .division
            .resumes
            .iter()
            .map(|(&seq, r)| (seq, r.pause_ms()))
            .collect();
        Ok(Some(DivisionInfoDto {
            meeting_id: m.id.to_string(),
            mine,
            recording: m.status == MeetingStatus::Recording,
            participants,
            threshold_ms: LONG_PAUSE_MS,
            dismissed: m.division.dismissed.iter().copied().collect(),
            hidden_echoes: if metadata_only { Vec::new() } else {
                s.vault.hidden_echoes(&uid).map_err(|e| e.to_string())?.into_iter().collect()
            },
            resumes,
            pending_split_request,
            segments: segs
                .into_iter()
                .map(|seg| DivisionSegmentDto {
                    seq: seg.seq,
                    start_ms: seg.start_ms,
                    end_ms: seg.end_ms,
                    speaker: seg.speaker,
                    text: seg.text,
                })
                .collect(),
        }))
    })
}

pub fn division_split(meeting_id: &str, seq: u32) -> Result<SplitResultDto, String> {
    let uid = Uuid::parse_str(meeting_id).map_err(|_| "ID de sesión inválido".to_string())?;
    with_vault(|s| {
        let child_id = s.vault.split_meeting(&uid, seq).map_err(|e| e.to_string())?;
        let child = s.vault.meeting(&child_id).map_err(|e| e.to_string())?;
        let parent_segs = s.vault.segments(&uid).map_err(|e| e.to_string())?;
        let child_segs = s.vault.segments(&child_id).map_err(|e| e.to_string())?;
        Ok(SplitResultDto {
            child_id: child_id.to_string(),
            child_title: child.title,
            child_started_at: child.started_at.unwrap_or(child.created_at),
            parent_segments: parent_segs
                .into_iter()
                .map(|seg| DivisionSegmentDto {
                    seq: seg.seq,
                    start_ms: seg.start_ms,
                    end_ms: seg.end_ms,
                    speaker: seg.speaker,
                    text: seg.text,
                })
                .collect(),
            child_segments: child_segs
                .into_iter()
                .map(|seg| DivisionSegmentDto {
                    seq: seg.seq,
                    start_ms: seg.start_ms,
                    end_ms: seg.end_ms,
                    speaker: seg.speaker,
                    text: seg.text,
                })
                .collect(),
        })
    })
}

pub fn division_request_split(meeting_id: &str, seq: u32) -> Result<bool, String> {
    let uid = Uuid::parse_str(meeting_id).map_err(|_| "ID de sesión inválido".to_string())?;
    with_vault(|s| {
        s.vault
            .request_meeting_split(&uid, seq)
            .map_err(|e| e.to_string())?;
        Ok(true)
    })
}

pub fn division_dismiss_split(meeting_id: &str, seq: u32) -> Result<bool, String> {
    let uid = Uuid::parse_str(meeting_id).map_err(|_| "ID de sesión inválido".to_string())?;
    with_vault(|s| {
        s.vault.dismiss_split(&uid, seq).map_err(|e| e.to_string())?;
        Ok(true)
    })
}

// Network awaits release the vault. A new decision to pause must take
// effect on the next envelope without losing already committed events.
fn still_enabled(v: &UnlockedVault, identity: &Identity) -> Result<bool, String> {
    if v.identity().public() != identity.public() {
        return Err("Cambió la bóveda".into());
    }
    Ok(v.settings::<SyncSettings>().map_err(|e| e.to_string())?.sync_enabled)
}

fn paused_sync(events: Vec<SyncEventDto>, pending: usize) -> SyncTickResult {
    SyncTickResult {
        status: SyncStatusDto { online: false, disabled: true, pending, inactive_contacts: vec![], error: None, at: now_ms() },
        events,
    }
}

// Resolve a failed mailbox to local contact IDs only. Never expose mailbox
// addresses or mark an unrelated live session as interrupted.
fn inactive_ids(contacts: &[Contact], failed: &HashSet<(String, String)>) -> Vec<String> {
    contacts.iter()
        .filter(|c| failed.contains(&(c.relay_url.clone(), c.identity.mailbox_id())))
        .map(|c| c.id.to_string())
        .collect()
}

/// Un ciclo completo de sincronización E2EE contra el relay:
/// 1) Aplica solicitudes de división pendientes en bóveda.
/// 2) Envía sobres cifrados de la bandeja de salida (respetando orden por destino).
/// 3) Descarga, verifica firmas Ed25519, descifra HPKE y aplica sobres entrantes + ACK.
pub async fn sync_tick() -> Result<SyncTickResult, String> {
    let (outbox, identity, settings, split_events) = with_vault(|s| {
        let mut st: SyncSettings = s.vault.settings().map_err(|e| e.to_string())?;
        if st.relay_url.trim().is_empty() {
            st.relay_url = default_relay_url();
        }
        if !st.sync_enabled {
            return Ok((Vec::new(), None, st, Vec::new()));
        }
        let changed = s
            .vault
            .apply_waiting_split_requests()
            .map_err(|e| e.to_string())?;
        let split_evs: Vec<SyncEventDto> = changed
            .into_iter()
            .map(|id| SyncEventDto::MeetingUpdated {
                meeting_id: id.to_string(),
            })
            .collect();
        let id = Identity::from_secret_bytes(&s.vault.identity().to_secret_bytes())
            .map_err(|e| e.to_string())?;
        let ob = s.vault.sync_outbox().map_err(|e| e.to_string())?;
        Ok((ob, Some(id), st, split_evs))
    })?;

    if !settings.sync_enabled {
        return Ok(paused_sync(split_events, 0));
    }
    let identity = identity.ok_or_else(|| "Bóveda bloqueada".to_string())?;
    let client = relay_client();

    let mut pending = outbox.len();
    let mut failed_dest: HashSet<(String, String)> = HashSet::new();
    let mut send_error: Option<String> = None;
    let mut inactive = HashSet::new();

    for item in outbox {
        let dest = (item.relay_url.clone(), item.mailbox.clone());
        if failed_dest.contains(&dest) {
            continue;
        }
        // The snapshot can outlive the contact or even this unlock. Never
        // dispatch the remaining backlog after disabling sync or unlinking.
        let Some(pending_here) = with_vault(|s| {
            if !still_enabled(&s.vault, &identity)? {
                return Ok(None);
            }
            s.vault.outbox_pending(&item.id).map(Some).map_err(|e| e.to_string())
        })? else {
            return Ok(paused_sync(split_events, pending));
        };
        if !pending_here {
            pending = pending.saturating_sub(1);
            continue;
        }
        match client
            .send(&item.relay_url, &item.mailbox, item.envelope.clone())
            .await
        {
            Ok(()) => {
                pending = pending.saturating_sub(1);
                with_vault(|s| {
                    if s.vault.identity().public() != identity.public() {
                        return Err("Cambió la bóveda".into());
                    }
                    s.vault.outbox_done(&item.id).map_err(|e| e.to_string())
                })?;
            }
            Err(e) => {
                if matches!(e, ClientError::RecipientInactive) {
                    inactive.insert(dest.clone());
                } else {
                    send_error.get_or_insert_with(|| e.to_string());
                }
                failed_dest.insert(dest);
            }
        }
    }

    if !with_vault(|s| still_enabled(&s.vault, &identity))? {
        return Ok(paused_sync(split_events, pending));
    }
    let inactive_contacts = if inactive.is_empty() {
        Vec::new()
    } else {
        with_vault(|s| {
            let contacts = s.vault.contacts().map_err(|e| e.to_string())?;
            Ok(inactive_ids(&contacts, &inactive))
        })?
    };
    let messages = match client.fetch(&settings.relay_url, &identity).await {
        Ok(msgs) => msgs,
        Err(e) => {
            return Ok(SyncTickResult {
                status: SyncStatusDto {
                    online: false,
                    disabled: false,
                    pending,
                    inactive_contacts,
                    error: Some(e.to_string()),
                    at: now_ms(),
                },
                events: split_events,
            });
        }
    };

    let mut events = split_events;
    let mut slots_to_delete: Vec<(String, String)> = Vec::new();
    let mut acknowledgements = Vec::new();
    for m in messages {
        let Some(processed) = with_vault(|s| {
            if !still_enabled(&s.vault, &identity)? {
                return Ok(None);
            }
            Ok(Some(s.vault.process_incoming(&m.data)))
        })? else {
            return Ok(paused_sync(events, pending));
        };
        match processed {
            Ok(ev) => {
                acknowledgements.push(m.id);
                match ev {
                    Incoming::DeliveryConfirmed => {}
                    Incoming::ContactNameChanged { contact_id } => {
                        events.push(SyncEventDto::ContactNameChanged { contact_id: contact_id.to_string() });
                    }
                    Incoming::Paired {
                        contact,
                        invite_id,
                        delete_token,
                    } => {
                        slots_to_delete.push((invite_id, delete_token));
                        events.push(SyncEventDto::Paired {
                            name: contact.display_name,
                            contact_id: contact.id.to_string(),
                        });
                    }
                    Incoming::PairConfirmed { contact } => {
                        events.push(SyncEventDto::PairConfirmed {
                            name: contact.display_name,
                            contact_id: contact.id.to_string(),
                        });
                    }
                    Incoming::MeetingShared { meeting, from } => {
                        events.push(SyncEventDto::MeetingShared {
                            meeting_id: meeting.id.to_string(),
                            title: meeting.title,
                            from: from.display_name,
                        });
                    }
                    Incoming::TitleUpdated { meeting_id, previous } => {
                        events.push(SyncEventDto::TitleUpdated { meeting_id: meeting_id.to_string(), previous });
                    }
                    Incoming::SpeakersUpdated { meeting_id } => {
                        events.push(SyncEventDto::SpeakersUpdated {
                            meeting_id: meeting_id.to_string(),
                        });
                    }
                    Incoming::MeetingUpdated { meeting_id } => {
                        events.push(SyncEventDto::MeetingUpdated {
                            meeting_id: meeting_id.to_string(),
                        });
                    }
                    Incoming::Segments { meeting_id, count } => {
                        events.push(SyncEventDto::Segments {
                            meeting_id: meeting_id.to_string(),
                            count,
                        });
                    }
                    Incoming::SummaryShared { meeting_id, from } => {
                        events.push(SyncEventDto::SummaryShared {
                            meeting_id: meeting_id.to_string(),
                            from: from.display_name,
                        });
                    }
                }
            }
            Err(e) if e.is_transient() => {} // esperar la clave, el corte o la base local
            Err(_) => {
                // Un ACK perdido o un sobre inválido no deben bloquear la página siguiente.
                acknowledgements.push(m.id);
            }
        }
    }

    // Apply everything in order first. A backlog of 100 envelopes should not
    // delay the reader by 100 network round trips. A missing ACK is safe to
    // retry on the next fetch because the vault deduplicates signed envelopes.
    let acknowledge = async {
        for batch in acknowledgements.chunks(4) {
            if !with_vault(|s| still_enabled(&s.vault, &identity)).unwrap_or(false) {
                break;
            }
            let base = &settings.relay_url;
            let signer = &identity;
            let ack = |i: usize| async move {
                if let Some(id) = batch.get(i) {
                    let _ = client.ack(base, signer, id).await;
                }
            };
            tokio::join!(ack(0), ack(1), ack(2), ack(3));
        }
    };
    let _ = tokio::time::timeout(std::time::Duration::from_secs(3), acknowledge).await;

    for (invite_id, delete_token) in slots_to_delete {
        let _ = client
            .delete_slot(&settings.relay_url, &invite_id, &delete_token)
            .await;
    }

    Ok(SyncTickResult {
        status: SyncStatusDto {
            online: send_error.is_none(),
            disabled: false,
            pending,
            inactive_contacts,
            error: send_error,
            at: now_ms(),
        },
        events,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault_state::{VaultSession, slot};
    use escriba_core::{
        crypto::KdfParams,
        model::Profile,
        vault::{Incoming, Vault},
    };

    fn paired() -> (std::path::PathBuf, UnlockedVault, UnlockedVault, Uuid) {
        let dir = std::env::temp_dir().join(format!("escriba-sync-update-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let dev = [9u8; 32];
        let (va, _) = Vault::create(
            &dir.join("a.db"),
            "clave-alicia-1234",
            &dev,
            Profile { display_name: "Alicia".into(), created_at: 1 },
            KdfParams::INSECURE_FOR_TESTS,
        )
        .unwrap();
        let (vb, _) = Vault::create(
            &dir.join("b.db"),
            "clave-bruno-1234",
            &dev,
            Profile { display_name: "Bruno".into(), created_at: 1 },
            KdfParams::INSECURE_FOR_TESTS,
        )
        .unwrap();

        // Emparejar Alicia <-> Bruno
        let created = va.create_invite("https://relay.example", Some("Bruno".into())).unwrap();
        let secrets = InviteSecrets::from_code(&created.display_code).unwrap();
        let offer = secrets.open_offer(&created.sealed_offer).unwrap();
        let c_alicia_en_bruno = vb.accept_offer(&secrets, &offer, "https://relay.example").unwrap();
        assert_eq!(c_alicia_en_bruno.display_name, "Alicia");
        for item in vb.outbox().unwrap() {
            va.process_incoming(&item.envelope).unwrap();
            vb.outbox_done(&item.id).unwrap();
        }
        for item in va.outbox().unwrap() {
            vb.process_incoming(&item.envelope).unwrap();
            va.outbox_done(&item.id).unwrap();
        }
        let bruno_id = va.contacts().unwrap()[0].id;

        (dir, va, vb, bruno_id)
    }

    #[test]
    fn inactive_recipient_is_scoped_to_the_matching_relay_and_contact() {
        let (dir, va, _vb, bruno) = paired();
        let contacts = va.contacts().unwrap();
        let c = &contacts[0];
        let mailbox = c.identity.mailbox_id();
        let mut failed = HashSet::from([("https://other.example".into(), mailbox.clone())]);
        assert!(inactive_ids(&contacts, &failed).is_empty());
        failed.insert((c.relay_url.clone(), mailbox));
        assert_eq!(inactive_ids(&contacts, &failed), vec![bruno.to_string()]);
        drop((va, _vb));
        let _ = std::fs::remove_dir_all(dir);
    }

    fn deliver(sender: &UnlockedVault, receiver: &UnlockedVault) -> usize {
        let batch = sender.outbox().unwrap();
        for item in &batch {
            assert!(item.envelope.len() <= escriba_relay::MAX_MESSAGE_BYTES);
            receiver.process_incoming(&item.envelope).unwrap();
            sender.outbox_done(&item.id).unwrap();
        }
        batch.len()
    }

    #[test]
    fn live_is_explicit_preserves_order_and_retries_without_duplicate_text() {
        let (dir, a, b, contact) = paired();
        let id = Uuid::new_v4();
        a.ensure_local_meeting_with_id(id, "Sesión", "es", 100, None).unwrap();
        assert!(a.start_live_share(&id, &[]).is_err());
        assert!(a.start_live_share(&id, &[Uuid::new_v4()]).is_err());
        assert!(a.outbox().unwrap().is_empty());
        assert!(a.meeting(&id).unwrap().shared_with.is_empty());
        a.start_live_share(&id, &[contact]).unwrap();
        a.start_live_share(&id, &[contact]).unwrap();
        assert_eq!(deliver(&a, &b), 1);
        assert_eq!(b.meeting(&id).unwrap().status, MeetingStatus::Recording);
        assert!(b.start_live_share(&id, &[b.contacts().unwrap()[0].id]).is_err());
        assert!(a.start_live_share(&id, &[contact, Uuid::new_v4()]).is_err());

        let early = MirrorSegmentInput { start_ms: 0, end_ms: 300, speaker: Some("me".into()), text: "  Hola  ".into() };
        let late = MirrorSegmentInput { start_ms: 700, end_ms: 900, speaker: None, text: "Sí".into() };
        a.append_transcript(&id, &[RawSegment::from(&late)]).unwrap();
        assert_eq!(deliver(&a, &b), 1);
        let snapshot = [early.clone(), late.clone()];
        assert!(append_missing(&a, &id, &snapshot).unwrap());
        assert!(!append_missing(&a, &id, &snapshot).unwrap());
        assert_eq!(deliver(&a, &b), 1);
        let signed = b.segments(&id).unwrap();
        assert_eq!(signed.iter().map(|s| s.text.as_str()).collect::<Vec<_>>(), vec!["Sí", "Hola"]);
        assert_eq!(signed[0].seq, 0);
        // Legitimate identical occurrences remain distinct. Renaming a voice does not fork the text.
        let mut renamed = early.clone();
        renamed.speaker = Some("Alicia".into());
        assert!(!append_missing(&a, &id, &[renamed, late.clone()]).unwrap());
        assert!(append_missing(&a, &id, &[early, late.clone(), late]).unwrap());
        a.finish_recording_at(&id, false, vec![], 2000).unwrap();
        assert_eq!(deliver(&a, &b), 2);
        let received = b.meeting(&id).unwrap();
        assert_eq!(received.ended_at, Some(2000));
        assert_eq!(received.status, MeetingStatus::Ended);
        assert_eq!(b.verify_transcript(&id).unwrap(), 3);
        a.start_live_share(&id, &[contact]).unwrap();
        assert_eq!(deliver(&a, &b), 1);
        assert_eq!(b.meeting(&id).unwrap().status, MeetingStatus::Recording);
        b.delete_meeting(&id).unwrap();
        assert!(b.ensure_local_meeting_with_id(id, "Nueva", "es", 100, None).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn late_echo_is_hidden_on_both_sides_without_rewriting_a_signed_line() {
        let (dir, a, b, contact) = paired();
        let id = Uuid::new_v4();
        a.ensure_local_meeting_with_id(id, "Sesión", "es", 100, None).unwrap();
        a.start_live_share(&id, &[contact]).unwrap();
        let mic = MirrorSegmentInput { start_ms: 20, end_ms: 760, speaker: Some("me".into()), text: "Nos vemos el jueves".into() };
        let other = MirrorSegmentInput { start_ms: 0, end_ms: 740, speaker: None, text: mic.text.clone() };
        let lines = a.append_transcript(&id, &[RawSegment::from(&mic), RawSegment::from(&other)]).unwrap();
        deliver(&a, &b);
        assert!(b.speaker_notes(&id).unwrap().hidden.is_empty());
        let echo = lines[0].seq;
        a.hide_echo_segments(&id, &[echo]).unwrap();
        a.finish_recording_at(&id, false, vec![], 1_000).unwrap();
        deliver(&a, &b);
        assert!(b.speaker_notes(&id).unwrap().hidden.contains(&echo));
        assert_eq!(b.segments(&id).unwrap(), lines);
        assert_eq!(b.verify_transcript(&id).unwrap(), 2);
        assert!(b.set_echo_visibility(&id, Default::default()).is_err());
        // A delayed title update carrying the previous state may arrive after restoration.
        a.rename_meeting(&id, "Cambio").unwrap();
        let old = a.outbox().unwrap().pop().unwrap();
        a.outbox_done(&old.id).unwrap();
        assert!(append_missing(&a, &id, &[other, mic]).unwrap());
        deliver(&a, &b);
        b.process_incoming(&old.envelope).unwrap();
        assert!(b.hidden_echoes(&id).unwrap().is_empty());
        assert_eq!(b.segments(&id).unwrap(), lines);
        drop((a, b));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn replacement_hides_only_superseded_text_after_completion() {
        let (dir, a, b, contact) = paired();
        let id = Uuid::new_v4();
        a.ensure_local_meeting_with_id(id, "Sesión", "es", 100, None).unwrap();
        a.start_live_share(&id, &[contact]).unwrap();
        let old = MirrorSegmentInput { start_ms: 90, end_ms: 300, speaker: None, text: "Hola".into() };
        let new = MirrorSegmentInput { start_ms: 91, text: "Hola.".into(), ..old.clone() };
        append_missing(&a, &id, &[old]).unwrap();
        deliver(&a, &b);
        let rows = std::slice::from_ref(&new);
        assert!(reconcile_snapshot(&a, &id, rows, &[], false).unwrap());
        assert!(a.hidden_echoes(&id).unwrap().is_empty());
        assert!(reconcile_snapshot(&a, &id, rows, &[], true).unwrap());
        a.finish_recording_at(&id, false, vec![], 1_000).unwrap();
        deliver(&a, &b);
        for client in [&a, &b] {
            assert_eq!(client.verify_transcript(&id).unwrap(), 2);
            assert_eq!(client.hidden_echoes(&id).unwrap(), [0].into_iter().collect());
        }
        let revised = [MirrorSegmentInput { text: "Hola!".into(), ..new }];
        assert!(reconcile_snapshot(&a, &id, &revised, &[], true).unwrap());
        assert!(!reconcile_snapshot(&a, &id, &revised, &[], true).unwrap());
        deliver(&a, &b);
        assert_eq!(b.hidden_echoes(&id).unwrap(), [0, 1].into_iter().collect());
        assert_eq!(b.segments(&id).unwrap()[2].text, "Hola!");
        drop((a, b));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_private_copy_keeps_only_the_lines_of_the_last_complete_transcript() {
        let (dir, vault, b, contact) = paired();
        *slot().lock().unwrap() = Some(VaultSession { vault, data_dir: dir.clone(), legacy_vault_path: None });
        let line = |start_ms, text: &str| MirrorSegmentInput { start_ms, end_ms: start_ms + 900, speaker: Some("me".into()), text: text.into() };
        let old = [line(0, "Hola"), line(1_000, "Frase vieja")];
        let new = [line(0, "Hola"), line(1_000, "Frase nueva"), line(2_000, "Y otra")];
        let mirror = |id: &str, rows: &[MirrorSegmentInput]| mirror_and_share_meeting(id, "Sesión", "es", 100, Some(9_000), rows, &[], None, false).unwrap();
        let update = |id: &str, rows: &[MirrorSegmentInput], complete| sync_update_shared_meeting(id, "Sesión", rows, None, false, Some(9_000), complete).unwrap();
        let shown = |id: &str| with_vault(|s| {
            let id = id.parse().unwrap();
            let hidden = s.vault.hidden_echoes(&id).unwrap();
            Ok(s.vault.segments(&id).unwrap().into_iter().filter(|x| !hidden.contains(&x.seq)).map(|x| x.text).collect::<Vec<_>>())
        }).unwrap();

        // Never opened for editing: nothing to update, and no copy is made.
        let id = Uuid::new_v4();
        assert!(!update(&id.to_string(), &old, true));
        assert!(with_vault(|s| Ok(s.vault.meeting(&id).is_err())).unwrap());

        let id = id.to_string();
        mirror(&id, &old);
        assert!(!update(&id, &new, false));
        assert_eq!(shown(&id), ["Hola", "Frase vieja"]);
        assert!(update(&id, &new, true));
        assert_eq!(shown(&id), ["Hola", "Frase nueva", "Y otra"]);
        assert!(!update(&id, &new, true));

        // One replaced before this fix: opening or sharing it leaves the old lines out too.
        let id = Uuid::new_v4().to_string();
        mirror(&id, &old);
        mirror(&id, &new);
        assert_eq!(shown(&id), ["Hola", "Frase nueva", "Y otra"]);
        assert!(with_vault(|s| Ok(s.vault.outbox().unwrap().is_empty())).unwrap());

        // Sharing it hands over nothing else, not even hidden: a replaced line can hold another patient's words.
        mirror_and_share_meeting(&id, "Sesión", "es", 100, Some(9_000), &new, &[contact.to_string()], None, false).unwrap();
        with_vault(|s| Ok(deliver(&s.vault, &b))).unwrap();
        let received: Vec<_> = b.segments(&id.parse().unwrap()).unwrap().into_iter().map(|x| x.text).collect();
        assert_eq!(received, ["Hola", "Frase nueva", "Y otra"]);

        *slot().lock().unwrap() = None;
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn final_echo_tags_only_affect_matching_mic_lines_even_if_close_arrives_first() {
        let (dir, a, b, contact) = paired();
        let id = Uuid::new_v4();
        a.ensure_local_meeting_with_id(id, "Sesión", "es", 100, None).unwrap();
        a.start_live_share(&id, &[contact]).unwrap();
        deliver(&a, &b);
        let mic = MirrorSegmentInput { start_ms: 100, end_ms: 900, speaker: Some("me".into()), text: "Lo vemos mañana".into() };
        let other = MirrorSegmentInput { speaker: None, ..mic.clone() };
        let lines = a.append_transcript(&id, &[RawSegment::from(&mic), RawSegment::from(&other)]).unwrap();
        let tag = (100, 900, escriba_core::crypto::sha256(&[mic.text.as_bytes()]));
        let unrelated = (90, 300, [7; 32]);
        let visible = std::slice::from_ref(&other);
        assert!(reconcile_snapshot(&a, &id, visible, &[tag, unrelated], true).unwrap());
        assert!(!reconcile_snapshot(&a, &id, visible, &[tag], true).unwrap());
        a.finish_recording_at(&id, false, vec![], 1_000).unwrap();
        let batch = a.outbox().unwrap();
        assert_eq!(batch.len(), 2);
        for item in batch.iter().rev() {
            b.process_incoming(&item.envelope).unwrap();
            a.outbox_done(&item.id).unwrap();
        }
        assert_eq!(b.hidden_echoes(&id).unwrap(), [lines[0].seq].into_iter().collect());
        assert_eq!(b.segments(&id).unwrap(), lines);
        assert!(!append_missing(&a, &id, visible).unwrap());
        assert!(append_missing(&a, &id, &[other, mic]).unwrap());
        deliver(&a, &b);
        assert!(b.hidden_echoes(&id).unwrap().is_empty());
        assert_eq!(b.verify_transcript(&id).unwrap(), 2);
        drop((a, b));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn mic_echo_cannot_consume_the_last_remote_phrase_when_both_timestamps_match() {
        let (dir, a, b, contact) = paired();
        let id = Uuid::new_v4();
        a.ensure_local_meeting_with_id(id, "Sesión", "es", 100, None).unwrap();
        a.start_live_share(&id, &[contact]).unwrap();
        let mic = MirrorSegmentInput { start_ms: 0, end_ms: 750, speaker: Some("me".into()), text: "El jueves".into() };
        let other = MirrorSegmentInput { speaker: Some("Bruno".into()), ..mic.clone() };
        let echo = a.append_transcript(&id, &[RawSegment::from(&mic)]).unwrap()[0].seq;
        deliver(&a, &b);
        let tags = [(0, 750, escriba_core::crypto::sha256(&[mic.text.as_bytes()]))];
        let final_rows = [other];
        assert!(reconcile_snapshot(&a, &id, &final_rows, &tags, true).unwrap());
        assert!(!reconcile_snapshot(&a, &id, &final_rows, &tags, true).unwrap());
        a.finish_recording_at(&id, false, vec![], 1_000).unwrap();
        deliver(&a, &b);
        assert_eq!(b.hidden_echoes(&id).unwrap(), [echo].into_iter().collect());
        assert_eq!(b.verify_transcript(&id).unwrap(), 2);
        assert_eq!(b.segments(&id).unwrap()[1].speaker.as_deref(), Some("Bruno"));
        drop((a, b));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_split_before_or_after_close_keeps_the_echoes_in_their_own_session() {
        for split_first in [true, false] {
            let (dir, a, b, contact) = paired();
            let id = Uuid::new_v4();
            a.ensure_local_meeting_with_id(id, "Sesión", "es", 100, None).unwrap();
            a.start_live_share(&id, &[contact]).unwrap();
            let lines = (0..4).map(|i| RawSegment {
                start_ms: i * 1000, end_ms: i * 1000 + 900,
                speaker: Some("me".into()), text: format!("Línea {i}"),
            }).collect::<Vec<_>>();
            a.append_transcript(&id, &lines).unwrap();
            deliver(&a, &b);
            a.hide_echo_segments(&id, &[1, 3]).unwrap();
            a.finish_recording_at(&id, false, vec![], 5100).unwrap();
            let close = a.outbox().unwrap().pop().unwrap();
            a.outbox_done(&close.id).unwrap();
            if !split_first {
                b.process_incoming(&close.envelope).unwrap();
            }
            let child = a.split_meeting(&id, 2).unwrap();
            for item in a.sync_outbox().unwrap() {
                b.process_incoming(&item.envelope).unwrap();
                a.outbox_done(&item.id).unwrap();
            }
            if split_first {
                b.process_incoming(&close.envelope).unwrap();
            }
            deliver(&b, &a);
            deliver(&a, &b);
            for v in [&b, &a] {
                assert_eq!(v.hidden_echoes(&id).unwrap(), [1].into_iter().collect());
                assert_eq!(v.hidden_echoes(&child).unwrap(), [3].into_iter().collect());
                assert_eq!(v.verify_transcript(&id).unwrap(), 2);
                assert_eq!(v.verify_transcript(&child).unwrap(), 2);
            }
            drop((a, b));
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn delayed_resume_remembers_the_pause_without_announcing_or_sending_it() {
        let (dir, a, b, contact) = paired();
        let id = Uuid::new_v4();
        a.ensure_local_meeting_with_id(id, "Sesión", "es", 100, Some(500)).unwrap();
        let line = RawSegment { start_ms: 0, end_ms: 200, speaker: None, text: "Antes".into() };
        a.append_transcript(&id, &[line]).unwrap();
        a.share_existing_meeting(&id, &[contact]).unwrap();
        deliver(&a, &b);
        a.remember_pause(&id, 500, 10_000, 200).unwrap();
        assert!(a.meeting(&id).unwrap().division.resumes.is_empty());
        a.remember_pause(&id, 500, 2_000_500, 200).unwrap();
        assert!(a.outbox().unwrap().is_empty());
        assert!(b.meeting(&id).unwrap().division.resumes.is_empty());
        // The first take can finish transcribing only now. The pause still goes where the audio went on.
        let line = |start_ms, end_ms, text: &str| MirrorSegmentInput { start_ms, end_ms, speaker: None, text: text.into() };
        append_missing(&a, &id, &[line(110, 190, "Tarde"), line(201, 400, "Después")]).unwrap();
        a.finish_recording_at(&id, false, vec![], 2_001_000).unwrap();
        deliver(&a, &b);
        assert_eq!(b.meeting(&id).unwrap().division.resumes[&2].pause_ms(), 2_000_000);
        b.dismiss_split(&id, 2).unwrap();
        assert!(b.meeting(&id).unwrap().division.dismissed.contains(&2));
        assert!(a.meeting(&id).unwrap().division.dismissed.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_interrupted_transcript_stays_partial_for_live_and_late_readers() {
        let (dir, a, b, contact) = paired();
        for live in [true, false] {
            let recipients = if live { vec![contact] } else { Vec::new() };
            let id = a.create_meeting("Prueba", "es", &recipients).unwrap().id;
            a.start_meeting(&id).unwrap();
            deliver(&a, &b);
            a.append_transcript(&id, &[RawSegment { start_ms: 0, end_ms: 200, speaker: None, text: "Inicio".into() }]).unwrap();
            a.finish_recording(&id, true).unwrap();
            if !live {
                a.share_existing_meeting(&id, &[contact]).unwrap();
            }
            deliver(&a, &b);
            let saved = b.meeting(&id).unwrap();
            assert!(saved.partial_transcript);
            assert_eq!(saved.status, MeetingStatus::Ended);
            assert_eq!(b.verify_transcript(&id).unwrap(), 1);
        }
        drop((a, b));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn pausing_a_batch_preserves_committed_changes_and_unsent_messages() {
        let (dir, a, b, contact) = paired();
        let m = a.create_meeting("Prueba", "es", &[contact]).unwrap();
        let snapshot = a.sync_outbox().unwrap();
        assert!(!snapshot.is_empty());
        assert!(still_enabled(&a, a.identity()).unwrap());
        assert!(still_enabled(&a, b.identity()).is_err());
        a.save_settings(&SyncSettings { sync_enabled: false, ..Default::default() }).unwrap();
        assert!(!still_enabled(&a, a.identity()).unwrap());
        let result = paused_sync(vec![SyncEventDto::MeetingUpdated { meeting_id: m.id.to_string() }], snapshot.len());
        assert!(result.status.disabled && !result.status.online && result.status.error.is_none());
        assert_eq!(result.events.len(), 1);
        a.save_settings(&SyncSettings::default()).unwrap();
        assert!(still_enabled(&a, a.identity()).unwrap());
        assert!(snapshot.iter().all(|x| a.outbox_pending(&x.id).unwrap()));
        drop((a, b));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn unlink_cancels_pending_live_envelopes_even_if_already_selected() {
        let (dir, a, _, contact) = paired();
        let id = Uuid::new_v4();
        a.ensure_local_meeting_with_id(id, "Sesión", "es", 100, None).unwrap();
        a.start_live_share(&id, &[contact]).unwrap();
        let queued = a.outbox().unwrap();
        assert!(!queued.is_empty());
        assert!(queued.iter().all(|item| a.outbox_pending(&item.id).unwrap()));
        a.delete_contact(&contact).unwrap();
        assert!(queued.iter().all(|item| !a.outbox_pending(&item.id).unwrap()));
        assert!(a.meeting(&id).unwrap().shared_with.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn long_history_is_chunked_and_keeps_each_signed_name() {
        let (dir, a, b, contact) = paired();
        let id = Uuid::new_v4();
        a.ensure_local_meeting_with_id(id, "Larga", "es", 100, None).unwrap();
        let lines: Vec<_> = (0..800u64).map(|i| RawSegment {
            start_ms: i * 5000,
            end_ms: i * 5000 + 4500,
            speaker: None,
            text: format!("{i} {}", if i < 400 { "Prueba. ".repeat(75) } else { "\"frase\"\n".repeat(120) }),
        }).collect();
        let names: Vec<_> = (0..lines.len()).map(|i| Some(format!("Contacto {i}"))).collect();
        a.append_recording(&id, &lines, &names).unwrap();
        a.start_live_share(&id, &[contact]).unwrap();
        assert!(deliver(&a, &b) > 2);
        assert_eq!(b.verify_transcript(&id).unwrap(), lines.len());
        let notes = b.speaker_notes(&id).unwrap();
        assert_eq!(notes.call_names.len(), names.len());
        assert_eq!(notes.call_names[&799], "Contacto 799");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn shared_meeting_propagates_resumed_segments_renamed_title_and_edited_summary_e2ee() {
        let (dir, va, vb, bruno_id) = paired();
        // 1) Alicia crea sesión por UUID, agrega 2 segmentos + resumen v1 y comparte con Bruno.
        let mid = Uuid::new_v4();
        va.ensure_local_meeting_with_id(mid, "Sesión 1", "es", 1_000, Some(5_000)).unwrap();
        va.append_transcript(
            &mid,
            &[
                RawSegment { start_ms: 0, end_ms: 1000, speaker: Some("me".into()), text: "Hola Bruno".into() },
                RawSegment { start_ms: 1500, end_ms: 3000, speaker: Some("Bruno".into()), text: "Todo bien".into() },
            ],
        )
        .unwrap();
        va.share_existing_meeting(&mid, &[bruno_id]).unwrap();
        assert!(sync_summary_into_vault(&va, &mid, Some("## Resumen v1"), false, true).unwrap());
        // Llamar de nuevo sin cambios no duplica ni re-encola.
        assert!(!sync_summary_into_vault(&va, &mid, Some("## Resumen v1"), false, true).unwrap());

        for item in va.outbox().unwrap() {
            vb.process_incoming(&item.envelope).unwrap();
            va.outbox_done(&item.id).unwrap();
        }
        assert_eq!(vb.segments(&mid).unwrap().len(), 2);
        assert_eq!(vb.summaries(&mid).unwrap().last().unwrap().text, "## Resumen v1");

        // 2) Alicia reanuda sesión (agrega segmento 3), renombra y edita el resumen a v2.
        va.rename_meeting(&mid, "Sesión 1 (actualizada)").unwrap();
        va.append_transcript(
            &mid,
            &[RawSegment { start_ms: 4000, end_ms: 6000, speaker: Some("me".into()), text: "Seguimiento final".into() }],
        )
        .unwrap();
        assert!(sync_summary_into_vault(&va, &mid, Some("## Resumen v2 editado"), true, true).unwrap());

        let mut saw_update = false;
        let mut saw_segs = false;
        let mut saw_summary = false;
        for item in va.outbox().unwrap() {
            match vb.process_incoming(&item.envelope).unwrap() {
                Incoming::MeetingUpdated { .. } => saw_update = true,
                Incoming::Segments { count, .. } => saw_segs = count == 1,
                Incoming::SummaryShared { .. } => saw_summary = true,
                _ => {}
            }
            va.outbox_done(&item.id).unwrap();
        }
        assert!(saw_update && saw_segs && saw_summary);
        assert_eq!(vb.meeting(&mid).unwrap().title, "Sesión 1 (actualizada)");
        assert_eq!(vb.segments(&mid).unwrap().len(), 3);
        assert_eq!(vb.summaries(&mid).unwrap().last().unwrap().text, "## Resumen v2 editado");

        // Una corrección hecha en la bóveda receptora vuelve al autor sin
        // modificar los segmentos firmados, su orden o su contenido.
        use escriba_core::speakers::{SegmentAssignment, SpeakerEdit, Turn};
        let original = va.segments(&mid).unwrap();
        let correction = SpeakerEdit::Names {
            names: BTreeMap::from([("Persona 1".into(), "Alicia".into())]),
            assignments: vec![SegmentAssignment {
                seq: 0,
                turns: vec![Turn { at: 0, voice: Some("Persona 1".into()) }],
            }],
        };
        vb.edit_speakers(&mid, 0, correction).unwrap();
        for item in vb.outbox().unwrap() {
            va.process_incoming(&item.envelope).unwrap();
            vb.outbox_done(&item.id).unwrap();
        }
        let received = va.speaker_notes(&mid).unwrap();
        assert_eq!(received.revision, 1);
        assert_eq!(received.reading(&original[0], &BTreeMap::new())[0].label, "Alicia");
        assert_eq!(va.segments(&mid).unwrap(), original);
        assert_eq!(va.verify_transcript(&mid).unwrap(), 3);
        assert!(va.edit_speakers(&mid, 0, SpeakerEdit::Turns { seq: 0, turns: vec![] }).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
