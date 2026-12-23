//! Un corte local y su bandeja de salida se confirman juntos. En el otro
//! equipo, process_incoming abarca el corte completo y el recibo del sobre.
use super::*;
use std::collections::BTreeMap;
use crate::{
    division::{Cut, DivisionState, Origin, SharedSplit},
    speakers::{SpeakerNotes, Turn, voice_aliases},
};

impl UnlockedVault {
    pub fn dismiss_split(&self, id: &Uuid, seq: u32) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        let mut m = self.meeting(id)?;
        let segments = self.segments(id)?;
        let boundary = segments
            .windows(2)
            .find(|pair| pair[1].seq == seq)
            .ok_or(Error::NotFound("límite de la transcripción"))?;
        if m.division.pause_ms(&boundary[0], &boundary[1]) < LONG_PAUSE_MS {
            return Err(Error::Format("Ese límite no tiene una sugerencia".into()));
        }
        m.division.dismissed.insert(seq);
        self.put("meeting", &id.to_string(), &m)?;
        tx.commit()?;
        Ok(())
    }

    pub fn split_meeting(&self, id: &Uuid, first: u32) -> Result<Uuid> {
        let tx = self.conn.unchecked_transaction()?;
        let source = self.meeting(id)?;
        if !self.is_mine(&source) {
            return Err(Error::Forbidden("solo quien grabó puede dividir la sesión"));
        }
        if let Some(prior) = source.division.cuts.iter().find(|c| c.first == first) {
            return Ok(prior.child);
        }
        if source.status == MeetingStatus::Recording {
            return Err(Error::Forbidden("terminá la grabación antes de dividir"));
        }
        let segments = self.segments(id)?;
        segments
            .windows(2)
            .find(|pair| pair[1].seq == first)
            .ok_or(Error::Format(
                "Elegí un límite que deje texto en ambas sesiones.".into(),
            ))?;
        let child = self.split_at_boundary(source, first, segments)?;
        tx.commit()?;
        Ok(child)
    }

    /// Se sigue grabando a partir de `start_ms`: hasta ahí llega el audio que se llevaron los cortes. Después de un corte
    /// viejo se pudo haber seguido sin anotarlo: si la sesión no terminó antes (`closed`), ese queda como estaba.
    pub fn end_cuts(&self, id: &Uuid, closed: Option<i64>, start_ms: u64) -> Result<()> {
        let divided = self.get::<Meeting>("meeting", &id.to_string())?.filter(|m| !m.division.cuts.is_empty());
        let Some(mut m) = divided else { return Ok(()) };
        for cut in m.division.cuts.iter_mut() {
            if cut.to.is_none() && (cut.from.is_some() || closed.is_some_and(|end| end <= cut.at)) {
                cut.to = Some(start_ms);
            }
        }
        self.put("meeting", &id.to_string(), &m)
    }

    /// Deja la copia firmada de una sesión propia como se lee, que es como se divide: cada pausa, delante de lo primero
    /// que se dijo al seguir grabando. Mientras nadie más la tenga, las líneas ocultas se borran, porque viajarían igual
    /// al compartirla, y si los números no siguen el orden en que se habló, se firma con números nuevos.
    pub fn arrange(&self, id: &Uuid) -> Result<bool> {
        let tx = self.conn.unchecked_transaction()?;
        let changed = self.arrange_in_transaction(id)?;
        tx.commit()?;
        Ok(changed)
    }

    pub(super) fn arrange_in_transaction(&self, id: &Uuid) -> Result<bool> {
        let mut m = self.meeting(id)?;
        let private = m.shared_with.is_empty();
        if !self.is_mine(&m) || !private && m.division.pauses.is_empty() {
            return Ok(false);
        }
        let mut notes = self.speaker_notes(id)?;
        let before = self.segments(id)?;
        let mut lines = before.clone();
        lines.retain(|s| !private || !notes.hidden.contains(&s.seq));
        lines.sort_by_key(|s| (s.start_ms, s.seq));
        let mut number: BTreeMap<u32, u32> = lines.iter().map(|s| (s.seq, s.seq)).collect();
        if private && !lines.is_sorted_by_key(|s| s.seq) {
            for (s, seq) in lines.iter_mut().zip(self.next_seq(&m)?..) {
                number.insert(s.seq, seq);
                s.seq = seq;
                s.sig = self.identity.sign(&Segment::signing_bytes(
                    id, seq, s.start_ms, s.end_ms, s.speaker.as_deref(), &s.text,
                ));
            }
        }
        let rewritten = lines.len() < before.len() || number.iter().any(|(old, new)| old != new);
        if rewritten {
            let key = self.meeting_key(id)?;
            for table in ["segments", "call_names"] {
                self.conn.execute(&format!("DELETE FROM {table} WHERE meeting_id=?1"), [id.to_string()])?;
            }
            for s in &lines {
                self.store_segment(id, &key, s)?;
            }
            for (old, name) in std::mem::take(&mut notes.call_names) {
                if let Some(&seq) = number.get(&old) {
                    self.store_call_name(id, &key, seq, &name)?;
                }
            }
            notes.turns = notes.turns.into_iter()
                .filter_map(|(old, turns)| Some((*number.get(&old)?, turns)))
                .collect();
            notes.hidden.clear();
            self.store_speaker_notes(id, &key, &notes)?;
        }
        let free = self.next_seq(&m)?;
        let placed = m.division.follow(&lines, |old| match before.iter().find(|s| s.seq == old) {
            // todavía no se dijo nada
            None => Some(free),
            // una línea reemplazada deja su lugar a la que quedó ahí
            Some(line) => number.get(&old).copied()
                .or_else(|| lines.iter().find(|s| s.end_ms > line.start_ms).map(|s| s.seq)),
        });
        if !rewritten && !placed {
            return Ok(false);
        }
        self.put("meeting", &id.to_string(), &m)?;
        Ok(true)
    }

    /// El llamador ya comprobó el límite dentro de la misma transacción.
    pub(super) fn split_at_boundary(
        &self,
        source: Meeting,
        first: u32,
        segments: Vec<Segment>,
    ) -> Result<Uuid> {
        let resume = source.division.resumes.get(&first);
        let start = resume.map(|r| r.resumed_at);
        // En una sesión antigua puede faltar la fecha real del segundo encuentro.
        // Conservamos la fecha de archivo sin presentar una reanudación inventada.
        let mut split = SharedSplit {
            origin_signature: Vec::new(),
            source: source.id,
            child: Uuid::new_v4(),
            first,
            last: segments.last().unwrap().seq,
            count: segments.len(),
            prior_cuts: source.division.cuts.len(),
            revision: source.revision + 1,
            title: format!(
                "{} (continuación)",
                source.title.chars().take(65).collect::<String>()
            ),
            created_at: start.unwrap_or(source.created_at),
            started_at: start,
            ended_at: source.ended_at,
            left_end: resume.and_then(|r| r.closed_at),
            left_title: source.title.clone(),
            left_start: source.started_at,
        };
        let recipients = source.shared_with.clone();
        self.apply_split(source, &mut split, segments)?;
        for cid in &recipients {
            self.queue_shared_split(&self.contact(cid)?, &split)?;
        }
        // The split supersedes the source close if they arrive out of order.
        // Re-announce the current visibility. The child's normal delivery
        // dependency holds its update until the peer acknowledges the split.
        if !recipients.is_empty() {
            for id in [split.source, split.child] {
                let hidden = self.hidden_echoes(&id)?;
                if !hidden.is_empty() {
                    let update = Self::meeting_update(&self.meeting(&id)?, &hidden);
                    for cid in &recipients {
                        self.queue(&self.contact(cid)?, update.clone())?;
                    }
                }
            }
        }
        Ok(split.child)
    }

    pub(super) fn receive_split(&self, contact: &Contact, mut split: SharedSplit) -> Result<()> {
        if self.is_deleted(&split.source)? {
            return Err(Error::Forbidden("sesión borrada en este equipo"));
        }
        let source: Meeting = self
            .get("meeting", &split.source.to_string())?
            .ok_or(Error::SplitPending)?;
        if source.owner != contact.identity.sign_pk || !source.shared_with.contains(&contact.id) {
            return Err(Error::Forbidden("solo el autor puede dividir esta sesión"));
        }
        if let Some(cut) = source.division.cuts.get(split.prior_cuts) {
            return if cut.child == split.child && cut.first == split.first && cut.last == split.last
            {
                Ok(())
            } else {
                Err(Error::Format("Corte incompatible con el historial".into()))
            };
        }
        if source.division.cuts.len() < split.prior_cuts {
            return Err(Error::SplitPending);
        }
        if split.count < 2
            || split.first > split.last
            || split.child == split.source
            || self.is_deleted(&split.child)?
            || self
                .get::<Meeting>("meeting", &split.child.to_string())?
                .is_some()
        {
            return Err(Error::Format(
                "Destino o límite de división inválido".into(),
            ));
        }
        let segments = self.segments(&source.id)?;
        self.apply_split(source, &mut split, segments)
    }

    fn apply_split(
        &self,
        mut source: Meeting,
        split: &mut SharedSplit,
        segments: Vec<Segment>,
    ) -> Result<()> {
        // Un envío de una toma posterior puede haberse adelantado a este sobre.
        let present = segments.partition_point(|s| s.seq <= split.last);
        if present < split.count {
            return Err(Error::SplitPending);
        }
        let first = segments.partition_point(|s| s.seq < split.first);
        if present != split.count
            || first == 0
            || first >= present
            || segments[first].seq != split.first
            || segments[present - 1].seq != split.last
        {
            return Err(Error::Format(
                "El límite no coincide con la transcripción".into(),
            ));
        }
        source.division.verify_origins(&source.id, &source.owner)?;
        for s in &segments {
            verify_segment(&source, s)?;
        }
        let moved = &segments[first..present];
        let offset = moved
            .iter()
            .map(|s| s.start_ms.min(s.end_ms))
            .min()
            .unwrap();
        let hidden = self.hidden_echoes(&source.id)?;
        let kept = segments[..first]
            .iter()
            .filter(|s| s.start_ms <= offset && !hidden.contains(&s.seq))
            .map(|s| s.end_ms.min(offset))
            .max()
            .unwrap_or(0);
        let cut = Cut {
            at: now_ms(),
            first: split.first,
            last: split.last,
            child: split.child,
            offset,
            from: Some((kept + offset) / 2),
            to: None,
        };

        let mut child = Meeting {
            id: split.child,
            title: clean_name(&split.title),
            created_at: split.created_at,
            started_at: split.started_at,
            ended_at: split.ended_at,
            status: MeetingStatus::Ended,
            language: source.language.clone(),
            owner: source.owner,
            shared_with: source.shared_with.clone(),
            input_gaps: Vec::new(),
            partial_transcript: source.partial_transcript,
            division: DivisionState::default(),
            revision: 0,
        };
        // La clave de almacenamiento es nueva en cada bóveda. El transporte
        // entre contactos siempre pasa por el sobre firmado y cifrado por par.
        let key = SecretKey::random()?;
        self.store_meeting_key(&child.id, &key)?;
        for segment in moved {
            let (signed_id, prior_offset) =
                source.division.signed_coordinates(source.id, segment.seq);
            let signed_offset = prior_offset
                .checked_add(offset)
                .ok_or(Error::BadSignature)?;
            let origins = &mut child.division.origins;
            if let Some(last) = origins.last_mut()
                && last.signed_id == signed_id
                && last.offset == signed_offset
            {
                last.last = segment.seq;
            } else {
                origins.push(Origin {
                    first: segment.seq,
                    last: segment.seq,
                    signed_id,
                    offset: signed_offset,
                });
            }
            let rebased = Segment {
                start_ms: segment.start_ms - offset,
                end_ms: segment.end_ms - offset,
                ..segment.clone()
            };
            self.store_segment(&child.id, &key, &rebased)?;
        }

        // La firma original sigue atada a su sesión de origen. Este certificado
        // autoriza su lectura en las coordenadas de ESTA segunda sesión, incluso
        // después de borrar la primera o de olvidar el sobre de transporte.
        if self.is_mine(&source) {
            self.split_audio(&source.id, &child.id, offset)?;
            let profiles = self.voice_profiles(&source.id)?;
            if !profiles.is_empty() {
                let mut used = std::collections::BTreeSet::new();
                for segment in moved {
                    if let Some(label) = segment.speaker.as_deref() {
                        let base = label.strip_suffix(crate::speakers::PROVISIONAL).unwrap_or(label);
                        if let Some(n) = crate::speakers::voice_number(base) {
                            used.insert(n);
                        }
                    }
                }
                let child_profiles: Vec<_> = if used.is_empty() {
                    profiles
                } else {
                    profiles.into_iter().filter(|p| used.contains(&p.number)).collect()
                };
                if !child_profiles.is_empty() {
                    self.put("voice-profiles", &child.id.to_string(), &child_profiles)?;
                }
            }
            split.origin_signature = self
                .identity
                .sign(&child.division.origin_certificate(&child.id));
        }
        child
            .division
            .origin_signature
            .clone_from(&split.origin_signature);
        child.division.verify_origins(&child.id, &child.owner)?;

        let in_tail = |seq: u32| (cut.first..=cut.last).contains(&seq);
        let rebased = |r: &Resume| Resume { at_ms: r.at_ms.map(|at| at.saturating_sub(offset)), ..r.clone() };
        source.division.resumes.retain(|&seq, resume| {
            if in_tail(seq) && seq != cut.first {
                child.division.resumes.insert(seq, rebased(resume));
            }
            !in_tail(seq)
        });
        let after = source.division.pauses.partition_point(|r| r.at_ms <= Some(offset));
        child.division.pauses = source.division.pauses.split_off(after).iter().map(rebased).collect();
        source.division.dismissed.retain(|&seq| {
            if in_tail(seq) {
                child.division.dismissed.insert(seq);
            }
            !in_tail(seq)
        });
        // Un hueco que cruza el corte se reparte en las dos escalas de tiempo.
        for gap in &source.input_gaps {
            if gap.end_ms > offset {
                child.input_gaps.push(InputGap {
                    start_ms: gap.start_ms.saturating_sub(offset),
                    end_ms: gap.end_ms - offset,
                });
            }
        }
        source.input_gaps.retain_mut(|g| {
            g.end_ms = g.end_ms.min(offset);
            g.start_ms < g.end_ms
        });
        let notes = self.speaker_notes(&source.id)?;
        for (&seq, name) in notes.call_names.range(cut.first..=cut.last) {
            self.store_call_name(&child.id, &key, seq, name)?;
        }
        self.conn.execute(
            "DELETE FROM call_names WHERE meeting_id=?1 AND seq BETWEEN ?2 AND ?3",
            params![source.id.to_string(), cut.first, cut.last],
        )?;
        let aliases = voice_aliases(
            segments[..present]
                .iter()
                .filter_map(|s| s.speaker.as_deref()),
        );
        let left: Vec<_> = segments[..first]
            .iter()
            .chain(&segments[present..])
            .collect();
        let right: Vec<_> = moved.iter().collect();
        let mut left_notes = partition_notes(&notes, &aliases, &left);
        let mut right_notes = partition_notes(&notes, &aliases, &right);
        // Closing a later recording may precede delivery of its last lines.
        (right_notes.hidden, left_notes.hidden) = notes.hidden.iter().copied().partition(|&seq| in_tail(seq));
        // Un nombre guardado a mano puede no tener aún un turno asignado.
        for (voice, name) in &notes.names {
            if !right_notes.names.contains_key(voice) {
                left_notes.names.insert(voice.clone(), name.clone());
            }
        }
        let changed = left_notes.names != notes.names || left_notes.turns != notes.turns;
        if !changed {
            left_notes.revision = notes.revision;
            left_notes.updated_at = notes.updated_at;
        }
        if changed || left_notes.hidden != notes.hidden {
            self.store_speaker_notes(&source.id, &self.meeting_key(&source.id)?, &left_notes)?;
        }
        self.store_speaker_notes(&child.id, &key, &right_notes)?;
        self.conn.execute(
            "DELETE FROM segments WHERE meeting_id=?1 AND seq BETWEEN ?2 AND ?3",
            params![source.id.to_string(), cut.first, cut.last],
        )?;
        source.division.cuts.push(cut);
        if source.revision <= split.revision {
            source.title = clean_name(&split.left_title);
            source.started_at = split.left_start;
            source.status = MeetingStatus::Ended;
            source.ended_at = split.left_end;
            source.revision = split.revision;
        }
        self.put("meeting", &source.id.to_string(), &source)?;
        self.put("meeting", &child.id.to_string(), &child)?;
        Ok(())
    }
}

// Las atribuciones corregidas pertenecen a cada bóveda. Una sugerencia de voz
// que dependía de evidencia en la otra mitad conserva su lectura anterior.
fn partition_notes(
    notes: &SpeakerNotes,
    before: &std::collections::BTreeMap<String, String>,
    segments: &[&Segment],
) -> SpeakerNotes {
    let after = voice_aliases(segments.iter().filter_map(|s| s.speaker.as_deref()));
    let mut kept = SpeakerNotes {
        revision: notes.revision + 1,
        ..Default::default()
    };
    for s in segments {
        if let Some(turns) = notes.turns.get(&s.seq) {
            kept.turns.insert(s.seq, turns.clone());
        } else if let Some(voice) = s.speaker.as_ref()
            && before.get(voice) != after.get(voice)
            && let Some(label) = before.get(voice)
        {
            kept.turns.insert(
                s.seq,
                vec![Turn {
                    at: 0,
                    voice: Some(label.clone()),
                }],
            );
        }
        // El nombre de la atribución original también permite restaurarla.
        let original = s
            .speaker
            .as_ref()
            .map(|v| before.get(v).unwrap_or(v).as_str());
        for voice in original.into_iter().chain(
            notes
                .turns
                .get(&s.seq)
                .into_iter()
                .flatten()
                .filter_map(|t| t.voice.as_deref()),
        ) {
            if let Some(name) = notes.names.get(voice) {
                kept.names.insert(voice.to_owned(), name.clone());
            }
        }
    }
    kept
}
