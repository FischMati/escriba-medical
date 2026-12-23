//! El relay puede entregar el sobre a una versión anterior que todavía no sabe
//! dividir. Se conserva la operación hasta que la bóveda del contacto confirma
//! haberla aplicado. Mientras tanto, los envíos de la sesión nueva esperan.
use super::*;
use crate::division::SharedSplit;

const PENDING: &str = "pending-meeting-split";

/// Un envío que se repite, cada vez más espaciado, hasta que el otro equipo contesta.
#[derive(Serialize, Deserialize)]
pub(super) struct Delivery {
    pub item: Uuid,
    attempts: u8,
    pub retry_at: i64,
}

fn next_retry(now: i64, attempts: u8) -> i64 {
    let delay = (60_000_i64 << attempts.min(11)).min(86_400_000);
    now.saturating_add(delay)
}

#[derive(Serialize, Deserialize)]
struct PendingSplit {
    contact: Uuid,
    split: SharedSplit,
    #[serde(flatten)]
    delivery: Delivery,
}

fn delivery_key(contact: Uuid, child: Uuid) -> String {
    format!("{contact}/{child}")
}

impl UnlockedVault {
    pub(super) fn deliver(&self, to: &Contact, body: Body) -> Result<Delivery> {
        Ok(Delivery { item: self.queue_item(to, body)?, attempts: 0, retry_at: next_retry(now_ms(), 0) })
    }

    pub(super) fn redeliver(&self, to: &Contact, body: Body, delivery: &mut Delivery, now: i64) -> Result<()> {
        // Un envío que todavía está en la bandeja ya se reintenta al sincronizar.
        if !self.outbox_pending(&delivery.item)? {
            delivery.item = self.queue_item(to, body)?;
            delivery.attempts = delivery.attempts.saturating_add(1);
        }
        delivery.retry_at = next_retry(now, delivery.attempts);
        Ok(())
    }

    pub(super) fn queue_shared_split(&self, to: &Contact, split: &SharedSplit) -> Result<()> {
        let delivery = self.deliver(to, Body::MeetingSplit { split: split.clone() })?;
        let pending = PendingSplit { contact: to.id, split: split.clone(), delivery };
        self.put(PENDING, &delivery_key(to.id, split.child), &pending)
    }

    pub(super) fn split_dependency(&self, contact: Uuid, body: &Body) -> Option<String> {
        let meeting = match body {
            Body::MeetingSplit { split } => split.source,
            Body::MeetingUpdate { meeting_id, .. }
            | Body::RequestMeetingTitle { meeting_id, .. }
            | Body::Segments { meeting_id, .. }
            | Body::SpeakersUpdate { meeting_id, .. } => *meeting_id,
            Body::SummaryShare { summary } => summary.meeting_id,
            _ => return None,
        };
        Some(delivery_key(contact, meeting))
    }

    pub(super) fn confirm_split(&self, contact: Uuid, child: Uuid) -> Result<()> {
        let key = delivery_key(contact, child);
        if let Some(pending) = self.get::<PendingSplit>(PENDING, &key)? {
            self.outbox_done(&pending.delivery.item)?;
            self.delete(PENDING, &key)?;
        }
        Ok(())
    }

    pub(super) fn forget_split_deliveries(&self, contact: Uuid) -> Result<()> {
        for pending in self.list::<PendingSplit>(PENDING)? {
            if pending.contact == contact {
                self.confirm_split(contact, pending.split.child)?;
            }
        }
        Ok(())
    }

    /// La primera sincronización tras actualizar pide los cortes pendientes.
    /// Si el otro equipo sigue con una versión anterior, los cortes futuros
    /// se enviarán normalmente desde la aplicación actualizada.
    pub fn sync_outbox(&self) -> Result<Vec<OutboxItem>> {
        let tx = self.conn.unchecked_transaction()?;
        if self
            .get::<bool>("migration", "shared-speakers-sync-v1")?
            .is_none()
        {
            for contact in self.contacts()? {
                if contact.status == ContactStatus::Active {
                    self.queue(
                        &contact,
                        Body::RequestPendingSplits {
                            include_call_names: true,
                            include_speakers: true,
                        },
                    )?;
                }
            }
            self.put("migration", "shared-transcript-splits-requests-and-names-v1", &true)?;
            self.put("migration", "shared-speakers-sync-v1", &true)?;
        }
        let mut waiting = HashSet::new();
        let now = now_ms();
        for mut p in self.list::<PendingSplit>(PENDING)? {
            waiting.insert(delivery_key(p.contact, p.split.child));
            if now >= p.delivery.retry_at {
                let contact = self.contact(&p.contact)?;
                self.retry_split(&contact, &mut p, now)?;
            }
        }
        self.retry_split_requests(now, None)?;
        let mut ready = self.outbox()?;
        ready.retain(|item| {
            !item
                .after_split
                .as_ref()
                .is_some_and(|k| waiting.contains(k))
        });
        tx.commit()?;
        Ok(ready)
    }

    pub(super) fn resend_pending_splits(&self, contact: &Contact) -> Result<()> {
        for mut p in self.list::<PendingSplit>(PENDING)? {
            if p.contact == contact.id {
                self.retry_split(contact, &mut p, now_ms())?;
            }
        }
        Ok(())
    }

    pub(super) fn resend_one_split(&self, contact: &Contact, child: Uuid) -> Result<()> {
        if let Some(mut pending) =
            self.get::<PendingSplit>(PENDING, &delivery_key(contact.id, child))?
        {
            self.retry_split(contact, &mut pending, now_ms())?;
        }
        Ok(())
    }

    fn retry_split(&self, contact: &Contact, p: &mut PendingSplit, now: i64) -> Result<()> {
        self.redeliver(contact, Body::MeetingSplit { split: p.split.clone() }, &mut p.delivery, now)?;
        self.put(PENDING, &delivery_key(contact.id, p.split.child), p)
    }
}
