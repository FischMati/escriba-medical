//! Los límites se identifican por la secuencia firmada, aun después de otros cortes.
use crate::model::Segment;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

pub const LONG_PAUSE_MS: u64 = 30 * 60_000;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Resume {
    pub closed_at: Option<i64>,
    pub resumed_at: i64,
    /// En qué momento del audio empieza lo que se grabó al seguir. Las pausas viejas no lo tienen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at_ms: Option<u64>,
}

impl Resume {
    pub fn pause_ms(&self) -> u64 {
        self.closed_at
            .map_or(0, |end| self.resumed_at.saturating_sub(end).max(0) as u64)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Cut {
    pub at: i64,
    pub first: u32,
    pub last: u32,
    pub child: Uuid,
    pub offset: u64,
    /// Qué parte del audio de la primera se llevó, que sigue en su grabación: desde la mitad de la pausa anterior
    /// hasta donde empieza lo que se grabó después de dividir. Los cortes viejos no lo tienen.
    #[serde(default)]
    pub from: Option<u64>,
    #[serde(default)]
    pub to: Option<u64>,
}

impl Cut {
    pub(crate) fn took(&self, seq: u32) -> bool {
        (self.first..=self.last).contains(&seq)
    }
}

/// Coordenadas originales de las firmas. Sólo el corte autenticado de una sesión
/// puede crear estos rangos. Los segmentos nuevos se firman en la sesión actual.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Origin {
    pub first: u32,
    pub last: u32,
    pub signed_id: Uuid,
    pub offset: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct DivisionState {
    /// Cada pausa, por el primer número de lo que se dijo después.
    pub resumes: BTreeMap<u32, Resume>,
    /// Las que se anotaron con su momento del audio. Lo de antes puede transcribirse después de seguir grabando:
    /// `follow` las ubica entre las líneas cada vez que cambian.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) pauses: Vec<Resume>,
    pub dismissed: BTreeSet<u32>,
    pub cuts: Vec<Cut>,
    /// En una sesión recibida, los cortes que ya tenía cuando se compartió. Quien la grabó numera los suyos desde ahí.
    #[serde(skip_serializing_if = "is_zero")]
    pub(crate) earlier_cuts: usize,
    pub(crate) origins: Vec<Origin>,
    #[serde(with = "crate::model::b64")]
    pub(crate) origin_signature: Vec<u8>,
}

fn is_zero(n: &usize) -> bool {
    *n == 0
}

impl DivisionState {
    pub(crate) fn cut_count(&self) -> usize {
        self.earlier_cuts.saturating_add(self.cuts.len())
    }

    pub(crate) fn shared(&self) -> Option<SharedDivision> {
        (self.cut_count() > 0 || !self.origins.is_empty()).then(|| SharedDivision {
            prior_cuts: self.cut_count(),
            origins: self.origins.clone(),
            origin_signature: self.origin_signature.clone(),
        })
    }

    pub(crate) fn received(shared: SharedDivision) -> Self {
        DivisionState {
            earlier_cuts: shared.prior_cuts,
            origins: shared.origins,
            origin_signature: shared.origin_signature,
            ..Default::default()
        }
    }

    pub(crate) fn record_resume(&mut self, seq: u32, end: Option<i64>, now: i64) {
        // Si una toma intermedia quedó sin texto, sigue siendo el mismo límite.
        self.resumes
            .entry(seq)
            .or_insert(Resume {
                closed_at: end,
                resumed_at: now,
                at_ms: None,
            })
            .resumed_at = now;
    }

    /// Las líneas cambiaron: `lines` son las que hay, en el orden en que se habló, y `number` dice dónde quedó cada una
    /// de las de antes. Una pausa sin su momento del audio, y lo que la persona descartó, siguen a su línea.
    pub(crate) fn follow(&mut self, lines: &[Segment], number: impl Fn(u32) -> Option<u32>) -> bool {
        let before = (self.resumes.clone(), self.dismissed.clone());
        let mut dismissed = BTreeSet::new();
        let mut resumes = BTreeMap::new();
        let mut silenced = Vec::new();
        for (seq, pause) in std::mem::take(&mut self.resumes) {
            let ignored = self.dismissed.remove(&seq);
            if pause.at_ms.is_some() {
                silenced.extend(ignored.then_some(pause.at_ms));
            } else if let Some(seq) = number(seq) {
                dismissed.extend(ignored.then_some(seq));
                resumes.insert(seq, pause);
            }
        }
        dismissed.extend(self.dismissed.iter().filter_map(|&seq| number(seq)));
        for pause in &self.pauses {
            let after = |s: &Segment| s.start_ms + s.end_ms >= 2 * pause.at_ms.unwrap_or(0);
            let (left, right) = lines.split_at(lines.iter().position(after).unwrap_or(lines.len()));
            let Some(seq) = right.iter().map(|s| s.seq).min() else { continue };
            // Lo que se corrigió en una sesión ya compartida lleva un número posterior: cortar ahí lo pasaría de lado.
            if left.iter().any(|s| s.seq > seq) {
                continue;
            }
            // Si una toma intermedia quedó sin texto, sigue siendo el mismo límite.
            resumes.entry(seq)
                .and_modify(|first: &mut Resume| {
                    first.resumed_at = pause.resumed_at;
                    first.at_ms = pause.at_ms;
                })
                .or_insert_with(|| pause.clone());
            dismissed.extend(silenced.contains(&pause.at_ms).then_some(seq));
        }
        self.resumes = resumes;
        self.dismissed = dismissed;
        before.0 != self.resumes || before.1 != self.dismissed
    }

    /// Se siguió grabando después de una pausa, aunque de lo nuevo todavía no haya texto.
    pub fn resumed(&self) -> bool {
        !self.resumes.is_empty() || !self.pauses.is_empty()
    }

    pub fn pause_ms(&self, left: &Segment, right: &Segment) -> u64 {
        let audio_gap = right.start_ms.saturating_sub(left.end_ms);
        let real_gap = self.resumes.get(&right.seq).map_or(0, Resume::pause_ms);
        audio_gap.max(real_gap)
    }

    pub(crate) fn was_moved(&self, seq: u32) -> bool {
        self.cuts.iter().any(|c| c.took(seq))
    }

    /// Las pausas y lo descartado del tramo que se lleva el corte pasan a la sesión nueva, con su reloj.
    pub(crate) fn hand_over(&mut self, cut: &Cut, child: &mut DivisionState) {
        let rebased = |r: &Resume| Resume { at_ms: r.at_ms.map(|at| at.saturating_sub(cut.offset)), ..r.clone() };
        self.resumes.retain(|&seq, resume| {
            if cut.took(seq) && seq != cut.first {
                child.resumes.insert(seq, rebased(resume));
            }
            !cut.took(seq)
        });
        let after = self.pauses.partition_point(|r| r.at_ms <= Some(cut.offset));
        child.pauses = self.pauses.split_off(after).iter().map(rebased).collect();
        self.dismissed.retain(|&seq| {
            if cut.took(seq) {
                child.dismissed.insert(seq);
            }
            !cut.took(seq)
        });
    }

    /// Los números que se llevó un corte, o que se firmaron en otra sesión, no se vuelven a usar.
    pub(crate) fn next_free(&self) -> u32 {
        let taken = self.cuts.iter().map(|c| c.last).chain(self.origins.iter().map(|o| o.last));
        taken.max().map_or(0, |last| last.saturating_add(1))
    }

    pub(crate) fn origin_certificate(&self, id: &Uuid) -> Vec<u8> {
        serde_json::to_vec(&("escriba/v1/split-origins", id, &self.origins))
            .expect("serializar coordenadas no falla")
    }

    pub(crate) fn verify_origins(&self, id: &Uuid, owner: &[u8; 32]) -> crate::Result<()> {
        if self.origins.is_empty() && self.origin_signature.is_empty() {
            return Ok(());
        }
        crate::identity::verify_with(owner, &self.origin_certificate(id), &self.origin_signature)
    }

    pub(crate) fn signed_coordinates(&self, id: Uuid, seq: u32) -> (Uuid, u64) {
        self.origins
            .iter()
            .find(|r| (r.first..=r.last).contains(&seq))
            .map_or((id, 0), |r| (r.signed_id, r.offset))
    }
}

/// Lo que necesita quien recibe una sesión que ya se dividió, para comprobar las firmas
/// de las líneas que vienen de otra y para aplicar los cortes que sigan.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SharedDivision {
    pub(crate) prior_cuts: usize,
    pub(crate) origins: Vec<Origin>,
    #[serde(with = "crate::model::b64")]
    pub(crate) origin_signature: Vec<u8>,
}

/// Sobre de tamaño constante. Cada bóveda ya recibe el texto firmado por su
/// canal habitual y conserva sus propias anotaciones al aplicar la operación.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SharedSplit {
    #[serde(with = "crate::model::b64")]
    pub origin_signature: Vec<u8>,
    pub source: Uuid,
    pub child: Uuid,
    pub first: u32,
    pub last: u32,
    pub count: usize,
    pub prior_cuts: usize,
    pub revision: u64,
    pub title: String,
    pub created_at: i64,
    pub started_at: Option<i64>,
    pub ended_at: Option<i64>,
    pub left_end: Option<i64>,
    pub left_title: String,
    pub left_start: Option<i64>,
}

/// El sobre autentica al solicitante. Estas dos firmas identifican el límite
/// que vio, incluso si mientras tanto el autor renombró o prolongó la sesión.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SplitRequest {
    pub id: Uuid,
    pub source: Uuid,
    pub prior_cuts: usize,
    pub first: u32,
    #[serde(with = "crate::model::b64")]
    pub left_signature: Vec<u8>,
    #[serde(with = "crate::model::b64")]
    pub right_signature: Vec<u8>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RequestStatus {
    Queued,
    Recording,
    Unavailable,
}

#[derive(Clone, Debug, Serialize)]
pub struct SplitRequestView {
    pub status: RequestStatus,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn el_certificado_vincula_firmante_destino_y_coordenadas() {
        let owner = crate::identity::Identity::generate().unwrap();
        let child = Uuid::new_v4();
        let mut state = DivisionState::default();
        state.origins.push(Origin {
            first: 1,
            last: 3,
            signed_id: Uuid::new_v4(),
            offset: 2000,
        });
        state.origin_signature = owner.sign(&state.origin_certificate(&child));
        let author = &owner.public().sign_pk;
        assert!(state.verify_origins(&child, author).is_ok());
        assert!(state.verify_origins(&Uuid::new_v4(), author).is_err());
        state.origins[0].offset += 1;
        assert!(state.verify_origins(&child, author).is_err());
    }

    #[test]
    fn pausa_reconstruible_y_reanudaciones_sin_palabras() {
        let mut state = DivisionState::default();
        let segment = |seq, start_ms, end_ms| Segment {
            seq,
            start_ms,
            end_ms,
            text: "Prueba".into(),
            speaker: None,
            author: [0; 32],
            sig: vec![],
        };
        let left = segment(0, 500, 1000);
        let mut right = segment(1, 1000, 2000);
        assert_eq!(state.pause_ms(&left, &right), 0);
        right.start_ms += LONG_PAUSE_MS - 1;
        assert!(state.pause_ms(&left, &right) < LONG_PAUSE_MS);
        right.start_ms += 1;
        assert_eq!(state.pause_ms(&left, &right), LONG_PAUSE_MS);
        right.start_ms = 1000;
        state.record_resume(1, Some(9000), 8000);
        assert_eq!(state.pause_ms(&left, &right), 0);
        state.record_resume(1, Some(12_000), 9000 + LONG_PAUSE_MS as i64);
        assert_eq!(state.pause_ms(&left, &right), LONG_PAUSE_MS);
        assert_eq!(state.resumes.len(), 1);
    }
}
