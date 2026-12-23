use super::*;
use crate::speakers::{SegmentAssignment, SpeakerEdit, SpeakerNotes, Turn, VoiceProfile, nameable_group};

/// Los nombres que alguien puso a las voces: sin espacios de más y sin los que quedaron vacíos.
fn clean_voice_names(names: BTreeMap<String, String>) -> Result<BTreeMap<String, String>> {
    let valid = |voice: &str, name: &str| {
        nameable_group(voice) && name.chars().count() <= 80 && !name.chars().any(char::is_control)
    };
    if !names.iter().all(|(voice, name)| valid(voice, name)) {
        return Err(Error::Format("Nombre de voz inválido".into()));
    }
    Ok(names
        .into_iter()
        .map(|(voice, name)| (voice, name.trim().to_owned()))
        .filter(|(_, name)| !name.is_empty())
        .collect())
}

impl UnlockedVault {
    pub fn voice_profiles(&self, id: &Uuid) -> Result<Vec<VoiceProfile>> {
        if !self.is_mine(&self.meeting(id)?) {
            return Ok(Vec::new());
        }
        Ok(self.get("voice-profiles", &id.to_string())?.unwrap_or_default())
    }

    // Visibility updates don't need to decrypt every per-segment call label.
    fn stored_notes(&self, id: &Uuid) -> Result<SpeakerNotes> {
        let body: Option<Vec<u8>> = self
            .conn
            .query_row(
                "SELECT body FROM speaker_notes WHERE meeting_id = ?1",
                [id.to_string()],
                |r| r.get(0),
            )
            .optional()?;
        let notes = match body {
            None => SpeakerNotes::default(),
            Some(body) => {
                let plain = crypto::open(
                    &self.meeting_key(id)?,
                    &record_aad("speaker-notes", &id.to_string()),
                    &body,
                )?;
                serde_json::from_slice(&plain)?
            }
        };
        Ok(notes)
    }

    pub fn speaker_notes(&self, id: &Uuid) -> Result<SpeakerNotes> {
        let key = self.meeting_key(id)?;
        let mut notes = self.stored_notes(id)?;
        let mut stmt = self.conn.prepare("SELECT seq,body FROM call_names WHERE meeting_id = ?1")?;
        let mut rows = stmt.query([id.to_string()])?;
        while let Some(row) = rows.next()? {
            let seq: u32 = row.get(0)?;
            let body: Vec<u8> = row.get(1)?;
            let plain = crypto::open(&key, &record_aad("call-name", &format!("{id}/{seq}")), &body)?;
            let name = std::str::from_utf8(&plain).map_err(|_| Error::Format("Nombre de llamada inválido".into()))?;
            notes.call_names.insert(seq, name.to_owned());
        }
        Ok(notes)
    }

    pub fn edit_speakers(
        &self,
        id: &Uuid,
        revision: u64,
        edit: SpeakerEdit,
    ) -> Result<SpeakerNotes> {
        let tx = self.conn.unchecked_transaction()?;
        let key = self.meeting_key(id)?;
        let mut notes = self.speaker_notes(id)?;
        if notes.revision != revision {
            return Err(Error::Format(
                "Otra ventana cambió las voces. Volvé a abrir la sesión.".into(),
            ));
        }
        let meeting = self.meeting(id)?;
        meeting.division.verify_origins(id, &meeting.owner)?;
        let mut changed = false;
        let assignments = match edit {
            SpeakerEdit::Names { names, assignments } => {
                let names = clean_voice_names(names)?;
                changed = notes.names != names;
                notes.names = names;
                assignments
            }
            SpeakerEdit::Turns { seq, turns } => vec![SegmentAssignment { seq, turns }],
        };
        for SegmentAssignment { seq, turns } in assignments {
            let segment = self.stored_segment(id, &key, seq)?;
            verify_segment(&meeting, &segment)?;
            if notes.turns.get(&seq).map(Vec::as_slice).unwrap_or_default() != turns {
                notes.assign(&segment, turns)?;
                changed = true;
            }
        }
        if !changed {
            return Ok(notes);
        }
        notes.revision += 1;
        notes.updated_at = now_ms();
        self.store_speaker_notes(id, &key, &notes)?;
        self.queue_speakers_update(&meeting, &notes)?;
        tx.commit()?;
        Ok(notes)
    }

    pub fn hidden_echoes(&self, id: &Uuid) -> Result<BTreeSet<u32>> {
        Ok(self.stored_notes(id)?.hidden)
    }

    /// La visibilidad sigue la revisión de la sesión, independiente de las voces.
    pub(super) fn apply_echo_visibility(&self, id: &Uuid, hidden: BTreeSet<u32>) -> Result<bool> {
        let mut notes = self.stored_notes(id)?;
        if notes.hidden == hidden {
            return Ok(false);
        }
        notes.hidden = hidden;
        self.store_speaker_notes(id, &self.meeting_key(id)?, &notes)?;
        Ok(true)
    }

    pub fn set_echo_visibility(&self, id: &Uuid, hidden: BTreeSet<u32>) -> Result<bool> {
        let tx = self.conn.unchecked_transaction()?;
        let mut meeting = self.meeting(id)?;
        if !self.is_mine(&meeting) {
            return Err(Error::Forbidden("solo quien grabó puede corregir el eco"));
        }
        let changed = self.apply_echo_visibility(id, hidden)?;
        // The close carries the full set. Later restorations need a new revision.
        if changed && meeting.status != MeetingStatus::Recording {
            self.save_meeting_and_notify(&mut meeting)?;
        }
        tx.commit()?;
        Ok(changed)
    }

    pub(super) fn queue_speakers_update(&self, meeting: &Meeting, notes: &SpeakerNotes) -> Result<()> {
        for cid in &meeting.shared_with {
            let Ok(contact) = self.contact(cid) else { continue };
            if contact.status == ContactStatus::Active {
                self.queue_speaker_notes(&contact, &meeting.id, notes)?;
            }
        }
        Ok(())
    }

    pub(super) fn queue_speaker_notes(&self, contact: &Contact, id: &Uuid, notes: &SpeakerNotes) -> Result<()> {
        self.queue(contact, Body::SpeakersUpdate {
            meeting_id: *id,
            revision: notes.revision,
            updated_at: notes.updated_at,
            names: notes.names.clone(),
            turns: notes.turns.clone().into_iter().collect(),
        })
    }

    pub(super) fn receive_speakers_update(
        &self,
        contact: &Contact,
        meeting_id: Uuid,
        revision: u64,
        updated_at: i64,
        names: BTreeMap<String, String>,
        turns: Vec<(u32, Vec<Turn>)>,
    ) -> Result<Incoming> {
        let meeting = self.received_meeting(&meeting_id)?;
        if !meeting.shared_with.contains(&contact.id) {
            return Err(Error::Forbidden("no participa de esa sesión"));
        }
        meeting.division.verify_origins(&meeting_id, &meeting.owner)?;
        let names = clean_voice_names(names)?;
        let current = self.stored_notes(&meeting_id)?;
        // Entre dos cambios de la misma revisión vale el último. Si coinciden, el de quien grabó.
        let from_owner = contact.identity.sign_pk == meeting.owner;
        let tie = revision == current.revision && revision > 0;
        if revision < current.revision
            || tie && (updated_at < current.updated_at || updated_at == current.updated_at && !from_owner)
        {
            return Ok(Incoming::SpeakersUpdated { meeting_id });
        }

        let key = self.meeting_key(&meeting_id)?;
        let mut next = SpeakerNotes { revision, updated_at, names, hidden: current.hidden, ..Default::default() };
        for (seq, seg_turns) in turns {
            if meeting.division.was_moved(seq) {
                continue;
            }
            let segment = match self.stored_segment(&meeting_id, &key, seq) {
                Ok(s) => s,
                Err(Error::Db(rusqlite::Error::QueryReturnedNoRows)) => return Err(Error::Deferred),
                Err(e) => return Err(e),
            };
            verify_segment(&meeting, &segment)?;
            next.assign(&segment, seg_turns)?;
        }
        self.store_speaker_notes(&meeting_id, &key, &next)?;
        Ok(Incoming::SpeakersUpdated { meeting_id })
    }

    /// Reenvía las correcciones de voces ya guardadas en sesiones compartidas con este contacto
    /// cuando actualiza a una versión que soporta sincronización de voces.
    pub(super) fn resend_speaker_notes(&self, contact: &Contact) -> Result<()> {
        let mut stmt = self.conn.prepare("SELECT meeting_id FROM speaker_notes")?;
        let ids = stmt.query_map([], |row| row.get::<_, String>(0))?;
        for id in ids {
            let sid = id?;
            let Some(meeting) = self.get::<Meeting>("meeting", &sid)? else { continue };
            if !meeting.shared_with.contains(&contact.id) {
                continue;
            }
            let notes = self.stored_notes(&meeting.id)?;
            if notes.revision == 0 || (notes.names.is_empty() && notes.turns.is_empty()) {
                continue;
            }
            self.queue_speaker_notes(contact, &meeting.id, &notes)?;
        }
        Ok(())
    }

    pub(super) fn store_call_name(&self, id: &Uuid, key: &SecretKey, seq: u32, name: &str) -> Result<()> {
        let body = crypto::seal(key, &record_aad("call-name", &format!("{id}/{seq}")), name.as_bytes())?;
        self.conn.execute(
            "INSERT INTO call_names(meeting_id,seq,body) VALUES (?1,?2,?3) ON CONFLICT(meeting_id,seq) DO NOTHING",
            params![id.to_string(), seq, body],
        )?;
        Ok(())
    }

    pub(super) fn stored_segment(&self, id: &Uuid, key: &SecretKey, seq: u32) -> Result<Segment> {
        let body: Vec<u8> = self.conn.query_row(
            "SELECT body FROM segments WHERE meeting_id=?1 AND seq=?2", params![id.to_string(), seq], |row| row.get(0),
        )?;
        let plain = crypto::open(key, &segment_aad(id, seq), &body)?;
        Ok(serde_json::from_slice(&plain)?)
    }

    /// Un contacto puede haber recibido el texto con una versión que ignoraba los
    /// nombres de la reunión. Solo se reenvían fragmentos con un nombre de llamada.
    pub(super) fn resend_call_names(&self, contact: &Contact) -> Result<()> {
        let mut stmt = self.conn.prepare("SELECT DISTINCT meeting_id FROM call_names")?;
        let ids = stmt.query_map([], |row| row.get::<_, String>(0))?;
        for id in ids {
            let sid = id?;
            let meeting: Meeting = self.get("meeting", &sid)?.ok_or(Error::Deferred)?;
            if !self.is_mine(&meeting) || !meeting.shared_with.contains(&contact.id) {
                continue;
            }
            let key = self.meeting_key(&meeting.id)?;
            let names: Vec<_> = self.speaker_notes(&meeting.id)?.call_names.into_iter().collect();
            for batch in names.chunks(32) {
                let segments = batch.iter().map(|(seq, _)| self.stored_segment(&meeting.id, &key, *seq))
                    .collect::<Result<Vec<_>>>()?;
                self.queue_segments(contact, &meeting.id, &segments, batch)?;
            }
        }
        Ok(())
    }

    pub(super) fn store_speaker_notes(&self, id: &Uuid, key: &SecretKey, notes: &SpeakerNotes) -> Result<()> {
        let plain = Zeroizing::new(serde_json::to_vec(notes)?);
        let body = crypto::seal(key, &record_aad("speaker-notes", &id.to_string()), &plain)?;
        self.conn.execute(
            "INSERT OR REPLACE INTO speaker_notes(meeting_id,body) VALUES (?1,?2)",
            params![id.to_string(), body],
        )?;
        Ok(())
    }
}
