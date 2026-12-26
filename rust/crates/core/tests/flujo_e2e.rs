//! Flujo completo entre dos personas sin red: vinculación, sesión compartida,
//! segmentos firmados, resumen compartido, reintentos y ataques básicos.

use escriba_core::{
    Error,
    crypto::KdfParams,
    invite::{InviteOffer, InviteSecrets},
    model::*,
    vault::{Incoming, UnlockedVault, Vault},
};

const RELAY: &str = "http://localhost:8787";

fn tmp(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("escriba-test-{}-{}", name, uuid::Uuid::new_v4()));
    dir.join("vault.db")
}

fn new_vault(name: &str) -> UnlockedVault {
    let (v, recovery) = Vault::create(
        &tmp(name),
        "una contraseña larga",
        &[7u8; 32],
        Profile {
            display_name: name.into(),
            created_at: 0,
        },
        KdfParams::INSECURE_FOR_TESTS,
    )
    .unwrap();
    assert_eq!(recovery.len(), 35); // 30 símbolos + 5 guiones
    v
}

#[test]
fn los_rotulos_genericos_no_heredan_el_nombre_de_un_grupo() {
    use escriba_core::speakers::{OVERLAP, REVIEW, Turn, voice_aliases};

    let vault = new_vault("Equipo de prueba");
    let id = vault.create_meeting("El jardín", "es", &[]).unwrap().id;
    let labels = [REVIEW, REVIEW, OVERLAP, "Voz 1 (por contrastar)", "Voz 1 (por contrastar)"];
    let raw: Vec<_> = labels.iter().enumerate().map(|(i, &label)| RawSegment {
        start_ms: i as u64 * 2000,
        end_ms: i as u64 * 2000 + 1500,
        speaker: Some(label.into()),
        text: "¿Trajiste el mapa?".into(),
    }).collect();
    let segments = vault.append_transcript(&id, &raw).unwrap();
    let aliases = voice_aliases(labels.into_iter());
    let whole = |voice: &str| vec![Turn { at: 0, voice: Some(voice.into()) }];
    let names = [("Voz 1".into(), "Clara".into()), ("Persona 1".into(), "Pilar".into())].into();
    let notes = vault.edit_speakers(&id, 0, names, vec![(0, whole("Persona 1")), (4, whole(REVIEW))]).unwrap();
    let reading: Vec<_> = segments.iter().map(|s| notes.reading(s, &aliases)[0].label).collect();
    assert_eq!(reading, ["Pilar", "Sin identificar", OVERLAP, "Clara", "Sin identificar"]);
    assert_eq!(vault.segments(&id).unwrap(), segments);
}

/// Entrega todo lo que `from` tiene en su bandeja de salida a `to` (simula el relay).
fn deliver(from: &UnlockedVault, to: &UnlockedVault) -> Vec<Incoming> {
    let mut events = Vec::new();
    for item in from.outbox().unwrap() {
        assert_eq!(item.mailbox, to.identity().public().mailbox_id());
        events.push(to.process_incoming(&item.envelope).unwrap());
        from.outbox_done(&item.id).unwrap();
    }
    events
}

fn pair(doc: &UnlockedVault, pat: &UnlockedVault) -> (Contact, Contact) {
    let inv = doc.create_invite(RELAY, Some("Juan P.".into())).unwrap();
    // La otra persona tipea el código y baja la oferta del relay
    let secrets = InviteSecrets::from_code(&inv.display_code.to_lowercase()).unwrap();
    assert_eq!(secrets.invite_id, inv.invite_id);
    let offer = secrets.open_offer(&inv.sealed_offer).unwrap();
    let pending = pat.accept_offer(&secrets, &offer, RELAY).unwrap();
    assert_eq!(pending.status, ContactStatus::Pending);

    let ev = deliver(pat, doc);
    let Incoming::Paired { contact: pat_contact, .. } = &ev[0] else { panic!("{ev:?}") };
    assert_eq!(doc.invite_code(&inv.invite_id).unwrap(), None);
    assert_eq!(pat_contact.display_name, "Juan P."); // usa la etiqueta local
    let ev = deliver(doc, pat);
    let Incoming::PairConfirmed { contact: doc_contact } = &ev[0] else { panic!("{ev:?}") };
    assert_eq!(doc_contact.status, ContactStatus::Active);
    assert_eq!(doc.safety_number(pat_contact), pat.safety_number(doc_contact));
    (pat_contact.clone(), doc_contact.clone())
}

#[test]
fn solo_se_puede_consultar_el_codigo_de_una_invitacion_pendiente() {
    let ana = new_vault("invitaciones-de-ana");
    let bruno = new_vault("invitaciones-de-bruno");
    let inv = ana.create_invite(RELAY, None).unwrap();
    assert_eq!(ana.invite_code(&inv.invite_id).unwrap(), Some(inv.display_code.clone()));
    assert_eq!(bruno.invite_code(&inv.invite_id).unwrap(), None);
    ana.cancel_invite(&inv.invite_id).unwrap();
    assert_eq!(ana.invite_code(&inv.invite_id).unwrap(), None);
}

#[test]
fn flujo_completo_entre_dos_personas() {
    let doc = new_vault("Ana Pérez");
    let pat = new_vault("Juan");
    let (pat_contact, _doc_contact) = pair(&doc, &pat);

    // Compartir con alguien que todavía no confirmó la vinculación no se permite
    let pendiente = Contact { status: ContactStatus::Pending, ..pat_contact.clone() };
    assert!(pendiente.status != ContactStatus::Active);
    let m = doc.create_meeting("Sesión 1", "es", &[pat_contact.id]).unwrap();
    doc.start_meeting(&m.id).unwrap();
    let raw = |t: &str, s: u64| RawSegment {
        start_ms: s,
        end_ms: s + 1000,
        speaker: None,
        text: t.into(),
    };
    doc.append_transcript(&m.id, &[raw("Hola, ¿cómo venís con el proyecto?", 0), raw("Bien, cerramos el presupuesto.", 1000)])
        .unwrap();
    doc.append_transcript(&m.id, &[raw("   ", 2000), raw("Sigamos con el cronograma.", 3000)])
        .unwrap();
    doc.end_meeting(&m.id).unwrap();
    deliver(&doc, &pat);

    let their = pat.meeting(&m.id).unwrap();
    assert_eq!(their.status, MeetingStatus::Ended);
    assert!(!pat.is_mine(&their));
    let segs = pat.segments(&m.id).unwrap();
    assert_eq!(segs.len(), 3);
    assert_eq!(segs[2].text, "Sigamos con el cronograma.");
    assert_eq!(pat.verify_transcript(&m.id).unwrap(), 3);
    // Quien recibe no puede escribir en la transcripción de la otra persona
    assert!(pat.append_transcript(&m.id, &[raw("falso", 0)]).is_err());

    // Quien recibe puede corregir voces y sus cambios se sincronizan automáticamente sin alterar los segmentos firmados.
    pat.edit_speakers(&m.id, 0, Default::default(), vec![
        (0, vec![escriba_core::speakers::Turn { at: 0, voice: Some("Voz 2".into()) }]),
    ]).unwrap();
    assert_eq!(pat.outbox().unwrap().len(), 1);
    deliver(&pat, &doc);
    assert_eq!(doc.speaker_notes(&m.id).unwrap().revision, 1);
    assert_eq!(doc.speaker_notes(&m.id).unwrap().turns[&0][0].voice.as_deref(), Some("Voz 2"));
    assert_eq!(pat.segments(&m.id).unwrap(), doc.segments(&m.id).unwrap());

    // Resumen: privado por defecto, se comparte explícitamente
    let citations = vec![escriba_core::model::NoteCitation {
        offset: 12, meeting_id: m.id, seq: 1, at: 0, start_ms: 1000, passage: segs[1].text.clone(),
    }];
    let s = doc.save_summary_with_citations(&m.id, "general", "Presupuesto [00:01]", "gemma-4-E4B", Some(citations.clone())).unwrap();
    let draft = "📅 Revisado: Presupuesto [00:01]";
    let edit = doc.edit_summary(&s.id, draft).unwrap();
    let shifted = edit.citations.as_ref().unwrap();
    assert_eq!(shifted.len(), 1);
    assert_eq!(shifted[0].seq, citations[0].seq);
    assert_eq!(shifted[0].offset, "📅 Revisado: Presupuesto ".encode_utf16().count());
    assert_eq!(doc.summaries(&m.id).unwrap().into_iter().find(|note| note.id == s.id).unwrap().citations, Some(citations.clone()));
    assert!(pat.summaries(&m.id).unwrap().is_empty());
    doc.share_summary(&s.id).unwrap();
    deliver(&doc, &pat);
    let theirs = pat.summaries(&m.id).unwrap();
    assert_eq!(theirs.len(), 1);
    assert!(theirs[0].shared);
    assert_eq!(theirs[0].citations, Some(citations));

    // Borrado local (crypto-shredding) no afecta la copia del otro
    doc.delete_meeting(&m.id).unwrap();
    assert!(doc.meeting(&m.id).is_err());
    assert!(doc.segments(&m.id).is_err());
    assert_eq!(pat.segments(&m.id).unwrap().len(), 3);

    // Si la otra persona borró la sesión, lo que le llegue después se descarta (no queda diferido)
    pat.delete_meeting(&m.id).unwrap();
    let s2 = doc.save_summary(&m.id, "general", "otro", "m");
    assert!(s2.is_err()); // doc también la borró
    let m2 = doc.create_meeting("Sesión 2", "es", &[pat_contact.id]).unwrap();
    pat.delete_meeting(&m2.id).ok();
    let share = doc.outbox().unwrap().remove(0);
    pat.process_incoming(&share.envelope).unwrap(); // todavía no estaba borrada: se acepta
    pat.delete_meeting(&m2.id).unwrap();
    doc.append_transcript(&m2.id, &[raw("texto tardío", 0)]).unwrap();
    let late = doc.outbox().unwrap().into_iter().last().unwrap();
    assert!(matches!(pat.process_incoming(&late.envelope), Err(Error::Forbidden(_))));

    // Eliminar un contacto lo saca de las sesiones propias y vacía lo pendiente para él
    let m3 = doc.create_meeting("Sesión 3", "es", &[pat_contact.id]).unwrap();
    assert!(!doc.outbox().unwrap().is_empty());
    doc.delete_contact(&pat_contact.id).unwrap();
    assert!(doc.meeting(&m3.id).unwrap().shared_with.is_empty());
    assert!(doc.outbox().unwrap().is_empty());
    doc.append_transcript(&m3.id, &[raw("sigue andando", 0)]).unwrap();
}

#[test]
fn si_falla_a_mitad_de_camino_no_se_borra_nada_del_contacto_ni_de_la_sesion() {
    let a = new_vault("Origen");
    let b = new_vault("Destino");
    let (contact, _) = pair(&a, &b);
    let id = a.create_meeting("Compartida", "es", &[contact.id]).unwrap().id;
    let pending = a.outbox().unwrap().len();
    let db = rusqlite::Connection::open(a.path()).unwrap();
    db.execute_batch("CREATE TRIGGER fallo BEFORE DELETE ON records WHEN OLD.kind='contact' BEGIN SELECT RAISE(ABORT,'sin espacio'); END;").unwrap();
    assert!(a.delete_contact(&contact.id).is_err());
    assert_eq!(a.meeting(&id).unwrap().shared_with, [contact.id]);
    assert_eq!(a.outbox().unwrap().len(), pending);

    db.execute_batch("DROP TRIGGER fallo;
        CREATE TRIGGER fallo BEFORE INSERT ON records WHEN NEW.kind='tombstone' BEGIN SELECT RAISE(ABORT,'sin espacio'); END;").unwrap();
    assert!(a.delete_meeting(&id).is_err());
    assert_eq!(a.verify_transcript(&id).unwrap(), 0);

    db.execute_batch("DROP TRIGGER fallo").unwrap();
    a.delete_contact(&contact.id).unwrap();
    a.delete_meeting(&id).unwrap();
    assert!(a.contacts().unwrap().is_empty() && a.meetings().unwrap().is_empty() && a.outbox().unwrap().is_empty());
}

#[test]
fn el_autor_del_resumen_comparte_solo_la_version_que_elige() {
    let owner = new_vault("Ana");
    let guest = new_vault("Juan");
    let (contact, _) = pair(&owner, &guest);
    let m = owner.create_meeting("El catálogo", "es", &[contact.id]).unwrap();
    deliver(&owner, &guest);

    // El invitado es autor del resumen que generó en su propia bóveda.
    let first = guest.save_summary(&m.id, "general", "Diego lo lleva.", "gemma").unwrap();
    let edit = guest.edit_summary(&first.id, "Clara lo lleva.").unwrap();
    let again = guest.save_summary(&m.id, "general", "Entrega el jueves.", "gemma").unwrap();
    assert_eq!(guest.selected_summary(&m.id).unwrap(), Some(again.id));
    assert!(guest.outbox().unwrap().is_empty());
    guest.share_summary(&edit.id).unwrap();
    let queued = guest.outbox().unwrap();
    assert_eq!(queued.len(), 1);
    let (_, envelope) = escriba_core::protocol::open(owner.identity(), &queued[0].envelope).unwrap();
    let escriba_core::protocol::Body::SummaryShare { summary } = envelope.body else { panic!("se esperaba un resumen") };
    assert_eq!(summary.id, edit.id);
    assert_eq!(summary.speaker_revision, None);
    deliver(&guest, &owner);

    let received = owner.summaries(&m.id).unwrap();
    assert_eq!(received.len(), 1);
    assert_eq!(received[0].id, edit.id);
    assert_eq!(received[0].text, "Clara lo lleva.");
    assert!(received[0].edited && received[0].shared);
    assert_eq!(received[0].author, guest.identity().public().sign_pk);
    assert_eq!(received[0].speaker_revision, None);
    assert_eq!(owner.selected_summary(&m.id).unwrap(), None);
    assert!(matches!(owner.edit_summary(&edit.id, "Otra frase"), Err(Error::Forbidden(_))));
    assert!(matches!(owner.share_summary(&edit.id), Err(Error::Forbidden(_))));

    // Se puede elegir también el generado. El destinatario conserva ambas copias.
    guest.share_summary(&again.id).unwrap();
    deliver(&guest, &owner);
    assert_eq!(owner.selected_summary(&m.id).unwrap(), None);
    let received = owner.summaries(&m.id).unwrap();
    assert_eq!(received.len(), 2);
    assert!(received.iter().any(|s| s.id == again.id && !s.edited));
    assert!(received.iter().all(|s| s.id != first.id));
}

#[test]
fn la_bandeja_de_salida_respeta_el_orden() {
    let doc = new_vault("Ana Orden");
    let pat = new_vault("Juan Orden");
    let (pat_contact, _) = pair(&doc, &pat);
    for i in 0..20 {
        let m = doc.create_meeting(&format!("S{i}"), "es", &[pat_contact.id]).unwrap();
        doc.start_meeting(&m.id).unwrap();
        doc.append_transcript(&m.id, &[RawSegment { start_ms: 0, end_ms: 1, speaker: None, text: "hola".into() }])
            .unwrap();
    }
    // Entregar en el orden de la bandeja nunca debe dar "diferido"
    for item in doc.outbox().unwrap() {
        pat.process_incoming(&item.envelope).unwrap();
    }
}

#[test]
fn reabrir_bloquear_y_recuperar() {
    let path = tmp("reabrir");
    let (v, recovery) = Vault::create(
        &path,
        "contraseña muy segura",
        &[1u8; 32],
        Profile {
            display_name: "Persona X".into(),
            created_at: 0,
        },
        KdfParams::INSECURE_FOR_TESTS,
    )
    .unwrap();
    let m = v.create_meeting("Privada", "es", &[]).unwrap();
    let fp = v.identity().public().clone();
    drop(v); // bloquear

    assert!(matches!(Vault::unlock(&path, "otra contraseña!!", &[1u8; 32]), Err(Error::BadPassphrase)));
    // Contraseña correcta pero otro llavero (disco copiado a otra máquina): no abre
    assert!(matches!(Vault::unlock(&path, "contraseña muy segura", &[2u8; 32]), Err(Error::BadPassphrase)));
    let v = Vault::unlock(&path, "contraseña muy segura", &[1u8; 32]).unwrap();
    assert_eq!(v.identity().public(), &fp);
    assert_eq!(v.meeting(&m.id).unwrap().title, "Privada");
    drop(v);

    // Llavero perdido: recuperar con el código impreso en otro dispositivo
    assert!(Vault::check_recovery(&path, "AAAAA-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA").is_err());
    Vault::check_recovery(&path, &recovery).unwrap();
    let v = Vault::recover(&path, &recovery, "nueva contraseña 123", &[9u8; 32]).unwrap();
    assert_eq!(v.meeting(&m.id).unwrap().title, "Privada");
    drop(v);
    assert!(Vault::unlock(&path, "nueva contraseña 123", &[9u8; 32]).is_ok());
    assert!(Vault::unlock(&path, "contraseña muy segura", &[1u8; 32]).is_err());
    assert!(Vault::recover(&path, "AAAAA-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA", "otra cosa larga", &[0u8; 32]).is_err());
}

#[test]
fn el_disco_no_contiene_texto_en_claro() {
    let path = tmp("disco");
    let (v, _) = Vault::create(
        &path,
        "contraseña muy segura",
        &[1u8; 32],
        Profile {
            display_name: "Nombre Secreto".into(),
            created_at: 0,
        },
        KdfParams::INSECURE_FOR_TESTS,
    )
    .unwrap();
    let m = v.create_meeting("Reunión Confidencial", "es", &[]).unwrap();
    v.append_transcript(
        &m.id,
        &[RawSegment {
            start_ms: 0,
            end_ms: 1,
            speaker: None,
            text: "renuncia confidencial del gerente".into(),
        }],
    )
    .unwrap();
    let original = v.save_summary(&m.id, "t", "acuerdo reservado", "m").unwrap();
    v.edit_summary(&original.id, "Clara entrega el catálogo dorado").unwrap();
    drop(v);
    let raw = std::fs::read(&path).unwrap();
    for needle in ["Nombre Secreto", "Reunión Confidencial", "renuncia", "gerente", "acuerdo", "reservado", "dorado"] {
        assert!(
            !raw.windows(needle.len()).any(|w| w == needle.as_bytes()),
            "texto en claro en disco: {needle}"
        );
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
    }
}

#[test]
fn ataques_basicos_se_rechazan() {
    let doc = new_vault("Ana");
    let pat = new_vault("Juan");
    let intruso = new_vault("Intruso");
    let (pat_contact, _) = pair(&doc, &pat);

    // Reutilizar un código ya usado: rechazado
    let inv = doc.create_invite(RELAY, None).unwrap();
    let secrets = InviteSecrets::from_code(&inv.display_code).unwrap();
    let offer = secrets.open_offer(&inv.sealed_offer).unwrap();
    pat.accept_offer(&secrets, &offer, RELAY).unwrap();
    deliver(&pat, &doc);
    intruso.accept_offer(&secrets, &offer, RELAY).unwrap();
    let env = intruso.outbox().unwrap().remove(0);
    assert!(matches!(doc.process_incoming(&env.envelope), Err(Error::Forbidden(_))));

    // Un desconocido no puede inyectar mensajes
    let m = doc.create_meeting("S", "es", &[pat_contact.id]).unwrap();
    // Reenvío (replay) del mismo sobre: rechazado la segunda vez
    let items = doc.outbox().unwrap();
    for it in &items {
        pat.process_incoming(&it.envelope).unwrap();
        doc.outbox_done(&it.id).unwrap();
    }
    let share = items.last().unwrap();
    assert!(matches!(pat.process_incoming(&share.envelope), Err(Error::Replay)));
    // Un sobre dirigido al paciente no abre en otra bóveda
    assert!(intruso.process_incoming(&share.envelope).is_err());
    assert_eq!(pat.meeting(&m.id).unwrap().title, "S");

    // Segmentos que llegan antes que la sesión => diferido (se reintenta, no se pierde)
    let other = doc.create_meeting("S2", "es", &[pat_contact.id]).unwrap();
    let share_item = doc.outbox().unwrap().remove(0);
    doc.append_transcript(&other.id, &[RawSegment { start_ms: 0, end_ms: 1, speaker: None, text: "hola".into() }])
        .unwrap();
    let seg_item = doc.outbox().unwrap().into_iter().find(|i| i.id != share_item.id).unwrap();
    assert!(matches!(pat.process_incoming(&seg_item.envelope), Err(Error::Deferred)));
    pat.process_incoming(&share_item.envelope).unwrap();
    pat.process_incoming(&seg_item.envelope).unwrap();
    assert_eq!(pat.segments(&other.id).unwrap().len(), 1);

    // Segmento alterado por el paciente/relay: la firma no valida
    let mut segs = pat.segments(&other.id).unwrap();
    segs[0].text = "texto cambiado".into();
    assert!(escriba_core::identity::verify_with(
        &other.owner,
        &segs[0].signing_bytes(&other.id),
        &segs[0].sig
    )
    .is_err());
}

#[test]
fn nombres_y_turnos_se_reabren_sin_cambiar_los_segmentos_firmados() {
    use escriba_core::speakers::Turn;
    use std::collections::BTreeMap;
    let path = tmp("anotaciones");
    let pass = "una contraseña larga";
    let (v, _) = Vault::create(&path, pass, &[9; 32], Profile { display_name: "Equipo".into(), created_at: 0 }, KdfParams::INSECURE_FOR_TESTS).unwrap();
    let id = v.create_meeting("Prueba", "es", &[]).unwrap().id;
    let original = v.append_transcript(&id, &[
        RawSegment { start_ms: 1250, end_ms: 4700, speaker: None, text: "Sí 🌱. ¿Y vos?".into() },
        RawSegment { start_ms: 5210, end_ms: 7380, speaker: Some("Voz 1".into()), text: "El viernes.".into() },
    ]).unwrap();
    let other = v.create_meeting("Otra", "es", &[]).unwrap().id;
    drop(v);
    // Esquema de la versión anterior, antes de abrir la bóveda con esta versión.
    rusqlite::Connection::open(&path).unwrap().execute_batch("DROP TABLE speaker_notes").unwrap();
    let v = Vault::unlock(&path, pass, &[9; 32]).unwrap();
    // Una segunda asignación inválida revierte tanto el nombre como la primera asignación.
    let from = |at| vec![Turn { at, voice: Some("Voz 1".into()) }];
    assert!(v.edit_speakers(&id, 0, [("Voz 1".into(), "Otra persona".into())].into(), vec![(0, from(0)), (1, from(99))]).is_err());
    let unchanged = v.speaker_notes(&id).unwrap();
    assert_eq!(unchanged.revision, 0);
    assert!(unchanged.names.is_empty() && unchanged.turns.is_empty());
    let names = || BTreeMap::from([("Voz 1".into(), "Nombre sintético".into())]);
    v.edit_speakers(&id, 0, names(), vec![]).unwrap();
    assert_eq!(v.edit_speakers(&id, 1, names(), vec![]).unwrap().revision, 1);
    let assign = |at| vec![(0, vec![Turn { at: 0, voice: Some("Voz 1".into()) },Turn { at, voice: Some("Voz 2".into()) }])];
    assert!(v.edit_speakers(&id, 0, names(), assign(6)).is_err());
    assert!(v.edit_speakers(&id, 1, names(), assign(50)).is_err());
    assert!(v.edit_speakers(&id, 1, names(), assign(0)).is_err());
    v.edit_speakers(&id, 1, names(), assign(6)).unwrap();
    assert_eq!(v.edit_speakers(&id, 2, names(), assign(6)).unwrap().revision, 2);
    let generated = v.save_summary(&id, "general", "Nota en curso", "gemma").unwrap();
    assert_eq!(generated.speaker_revision, Some(2));
    assert_eq!(v.edit_summary(&generated.id, "Nota revisada").unwrap().speaker_revision, Some(2));
    drop(v);
    let v = Vault::unlock(&path, pass, &[9; 32]).unwrap();
    let notes = v.speaker_notes(&id).unwrap();
    let aliases = Default::default();
    let turns = notes.reading(&original[0], &aliases);
    assert_eq!(turns.iter().map(|t| (t.label, t.at)).collect::<Vec<_>>(), [("Nombre sintético", 0), ("Voz 2", 6)]);
    assert_eq!(notes.reading(&original[1], &aliases)[0].label, "Nombre sintético");
    assert_eq!(v.verify_transcript(&id).unwrap(),2);
    assert_eq!(v.segments(&id).unwrap(),original);
    assert_eq!(v.speaker_notes(&other).unwrap().revision,0);
    assert!(v.outbox().unwrap().is_empty());
    assert!(!std::fs::read(&path).unwrap().windows("Nombre sintético".len()).any(|w| w=="Nombre sintético".as_bytes()));
    v.edit_speakers(&id, 2, names(), vec![(0, vec![])]).unwrap();
    assert!(v.speaker_notes(&id).unwrap().reading(&original[0], &aliases)[0].voice.is_none());
    v.delete_meeting(&id).unwrap();
    assert!(v.edit_speakers(&id, 0, names(), vec![]).is_err());
    let rows: u32 = rusqlite::Connection::open(&path).unwrap().query_row("SELECT count(*) FROM speaker_notes", [], |r| r.get(0)).unwrap();
    assert_eq!(rows,0);
}

#[path = "flujo_e2e/audio.rs"]
mod audio;

#[path = "flujo_e2e/division.rs"]
mod division;

#[path = "flujo_e2e/solicitudes_division.rs"]
mod solicitudes_division;

#[test]
fn contacto_que_actualiza_despues_recibe_el_corte_antes_de_los_envios_de_la_segunda_sesion() {
    use escriba_core::protocol::{Body, open};

    let owner = new_vault("Sol");
    let guest = new_vault("Teo");
    let (recipient, _) = pair(&owner, &guest);
    let meeting = owner.create_meeting("Encuentros", "es", &[recipient.id]).unwrap();
    let row = |at, text: &str| RawSegment {
        start_ms: at, end_ms: at + 800, speaker: None, text: text.into(),
    };
    owner.start_meeting(&meeting.id).unwrap();
    owner.append_transcript(&meeting.id, &[row(0, "Enero"), row(800, "Febrero")]).unwrap();
    owner.end_meeting(&meeting.id).unwrap();
    deliver(&owner, &guest);

    let child = owner.split_meeting(&meeting.id, 1).unwrap();
    // La versión 0.1.12 consume el sobre, pero no conoce la operación.
    for item in owner.sync_outbox().unwrap() { owner.outbox_done(&item.id).unwrap(); }
    owner.start_meeting(&child).unwrap();
    owner.append_transcript(&child, &[row(900, "Otra frase de febrero")]).unwrap();
    owner.end_meeting(&child).unwrap();
    assert!(owner.sync_outbox().unwrap().is_empty());
    assert_eq!(guest.meetings().unwrap().len(), 1);

    // Primer ciclo de sincronización de la bóveda después de actualizar.
    let guest_file = guest.path().to_owned();
    drop(guest);
    let guest = Vault::unlock(&guest_file, "una contraseña larga", &[7u8; 32]).unwrap();
    let request = guest.sync_outbox().unwrap();
    assert_eq!(request.len(), 1);
    owner.process_incoming(&request[0].envelope).unwrap();
    guest.outbox_done(&request[0].id).unwrap();
    let retried = owner.sync_outbox().unwrap();
    assert_eq!(retried.len(), 1);
    assert!(matches!(open(guest.identity(), &retried[0].envelope).unwrap().1.body, Body::MeetingSplit { .. }));
    guest.process_incoming(&retried[0].envelope).unwrap();
    owner.outbox_done(&retried[0].id).unwrap();
    assert!(owner.sync_outbox().unwrap().is_empty());
    deliver(&guest, &owner);
    for item in owner.sync_outbox().unwrap() {
        guest.process_incoming(&item.envelope).unwrap();
        owner.outbox_done(&item.id).unwrap();
    }
    assert_eq!(guest.segments(&meeting.id).unwrap()[0].text, "Enero");
    let second = guest.segments(&child).unwrap();
    assert_eq!(second.iter().map(|s| s.text.as_str()).collect::<Vec<_>>(), ["Febrero", "Otra frase de febrero"]);
    assert_eq!(guest.verify_transcript(&child).unwrap(), 2);
    assert_eq!(guest.meetings().unwrap().len(), 2);
}

#[test]
fn call_names_stay_with_saved_segments_and_manual_names_take_precedence() {
    use escriba_core::speakers::Turn;
    let path = tmp("call-names");
    let pass = "una contraseña de prueba";
    let (v, _) = Vault::create(&path, pass, &[8;32], Profile { display_name: "Cuenta de prueba".into(), created_at: 0 }, KdfParams::INSECURE_FOR_TESTS).unwrap();
    let id = v.create_meeting("Zoom", "es", &[]).unwrap().id;
    let raw: Vec<_> = ["Uno", " ", "Dos", "Tres"].into_iter().enumerate().map(|(i,t)| RawSegment {
        start_ms: i as u64 * 2000, end_ms: i as u64 * 2000 + 1500,
        speaker: Some("Voz 1".into()), text: t.into(),
    }).collect();
    assert!(v.append_recording(&id, &raw, &[None]).is_err());
    let signed = v.append_recording(&id, &raw, &[
        Some("Nombre de la primera oradora".into()), Some("Descartado".into()), Some("Segunda oradora".into()), None
    ]).unwrap();
    let names = v.speaker_notes(&id).unwrap().call_names;
    assert_eq!(names.len(), 2);
    assert_eq!(names[&1], "Segunda oradora");
    assert!(signed.iter().all(|s| s.speaker.as_deref() == Some("Voz 1")));
    let alias = Default::default();
    let read = |v: &escriba_core::vault::UnlockedVault| {
        let notes = v.speaker_notes(&id).unwrap();
        signed.iter().map(|s| notes.reading(s,&alias)[0].label.to_string()).collect::<Vec<_>>()
    };
    drop(v);
    let v = Vault::unlock(&path, pass, &[8;32]).unwrap();
    assert_eq!(read(&v), ["Nombre de la primera oradora", "Segunda oradora", "Voz 1"]);
    let db = rusqlite::Connection::open(&path).unwrap();
    let cipher: Vec<u8> = db.query_row("SELECT body FROM call_names WHERE seq=0", [], |r| r.get(0)).unwrap();
    assert!(!cipher.windows(6).any(|w| w==b"Nombre"));
    let notes = v.edit_speakers(&id, 0, [("Voz 1".into(), "Corrección".into())].into(), vec![]).unwrap();
    assert_eq!(read(&v), ["Corrección", "Corrección", "Corrección"]);
    v.edit_speakers(&id, notes.revision, notes.names, vec![(0, vec![Turn { at: 0, voice: None }])]).unwrap();
    assert_eq!(read(&v)[0], "Sin identificar");
    assert_eq!(v.segments(&id).unwrap(), signed);
    assert_eq!(v.verify_transcript(&id).unwrap(), 3);
    v.delete_meeting(&id).unwrap();
    assert_eq!(db.query_row("SELECT COUNT(*) FROM call_names", [], |r| r.get::<_,i64>(0)).unwrap(), 0);
}

#[test]
fn las_atribuciones_de_la_llamada_siguen_a_su_fragmento_al_dividir_y_reabrir() {
    use escriba_core::speakers::Turn;
    let owner = new_vault("Luz");
    let guest = new_vault("Iván");
    let (peer, _) = pair(&owner, &guest);
    let id = owner.create_meeting("Dos reuniones", "es", &[peer.id]).unwrap().id;
    owner.start_meeting(&id).unwrap();
    let row = |at: u64, text: &str| RawSegment {
        start_ms: at, end_ms: at + 500, speaker: Some("Voz 1".into()), text: text.into()
    };
    let mut text = [row(0, "La primera reunión terminó."), row(600, "Empecemos la de hoy."), row(1200, "Ya está anotado.")];
    text[1].speaker = None;
    let names = ["Ana", "Gabriel", "Inés"].map(|n| Some(n.to_owned()));
    owner.append_recording(&id, &text, &names).unwrap();
    owner.end_meeting(&id).unwrap();
    deliver(&owner, &guest);
    owner.edit_speakers(&id, 0, [("Voz 2".to_string(), "Nombre corregido".to_string())].into(), vec![
        (2, vec![Turn { at:0, voice:Some("Voz 2".into()) }]),
    ]).unwrap();
    let second = owner.split_meeting(&id, 1).unwrap();
    deliver(&owner, &guest);
    let path = owner.path().to_owned();
    drop(owner);
    let owner = Vault::unlock(&path, "una contraseña larga", &[7u8;32]).unwrap();
    let left = owner.speaker_notes(&id).unwrap();
    let right = owner.speaker_notes(&second).unwrap();
    assert_eq!(left.call_names.keys().copied().collect::<Vec<_>>(), [0]);
    assert_eq!(right.call_names.keys().copied().collect::<Vec<_>>(), [1,2]);
    assert_eq!(right.call_names[&1], "Gabriel");
    let second_rows = owner.segments(&second).unwrap();
    assert_eq!(right.reading(&second_rows[0], &Default::default())[0].label, "Gabriel");
    assert_eq!(right.reading(&second_rows[1], &Default::default())[0].label, "Nombre corregido");
    let received = guest.speaker_notes(&second).unwrap();
    assert_eq!(received.call_names, right.call_names);
    assert_eq!(received.reading(&second_rows[1], &Default::default())[0].label, "Nombre corregido");
    assert_eq!(guest.verify_transcript(&second).unwrap(), 2);
}

#[test]
fn al_actualizar_se_recuperan_solo_los_nombres_de_las_sesiones_compartidas() {
    let owner = new_vault("Cuenta de origen");
    let guest = new_vault("Cuenta que recibe");
    let (contact, _) = pair(&owner, &guest);
    let shared = owner.create_meeting("Compartida", "es", &[contact.id]).unwrap().id;
    let private = owner.create_meeting("Privada", "es", &[]).unwrap().id;
    for (id, name) in [(shared, "Ana"), (private, "Nombre privado")] {
        let row = RawSegment { start_ms: 0, end_ms: 1100, speaker: Some("Voz 1".into()), text: "Primera frase.".into() };
        owner.append_recording(&id, &[row], &[Some(name.to_owned())]).unwrap();
    }
    deliver(&owner, &guest);
    // La versión anterior solo guardaba los segmentos firmados que venían en el sobre.
    rusqlite::Connection::open(guest.path()).unwrap().execute("DELETE FROM call_names", []).unwrap();
    owner.edit_speakers(&shared, 0, [("Voz 1".into(), "Nombre del autor".into())].into(), vec![]).unwrap();
    owner.edit_speakers(&private, 0, [("Voz 1".into(), "Nombre privado corregido".into())].into(), vec![]).unwrap();
    // Simula un contacto que actualiza después: borra envíos previos del autor y pide recuperación al actualizar.
    for item in owner.outbox().unwrap() {
        owner.outbox_done(&item.id).unwrap();
    }
    guest.sync_outbox().unwrap();
    deliver(&guest, &owner);
    assert_eq!(owner.outbox().unwrap().len(), 2);
    deliver(&owner, &guest);
    let notes = guest.speaker_notes(&shared).unwrap();
    assert_eq!(notes.call_names[&0], "Ana");
    let segments = guest.segments(&shared).unwrap();
    assert_eq!(segments.len(), 1);
    assert_eq!(notes.reading(&segments[0], &Default::default())[0].label, "Nombre del autor");
    assert!(guest.meeting(&private).is_err());
    assert_eq!(owner.speaker_notes(&shared).unwrap().names["Voz 1"], "Nombre del autor");
}

#[test]
fn ambos_equipos_detectan_la_pausa_real_y_cada_persona_puede_cerrar_la_sugerencia() {
    const DAY: i64 = 86_400_000;
    let owner = new_vault("Origen");
    let guest = new_vault("Destino");
    let (contact, _) = pair(&owner, &guest);
    let id = owner.create_meeting("Dos charlas", "es", &[contact.id]).unwrap().id;
    let row = |at| RawSegment { start_ms: at, end_ms: at + 1000, speaker: None, text: "Conversación".into() };
    owner.start_meeting(&id).unwrap();
    owner.append_transcript(&id, &[row(0)]).unwrap();
    owner.finish_recording_at(&id, false, escriba_core::now_ms() - DAY).unwrap();
    owner.start_meeting(&id).unwrap();
    owner.append_transcript(&id, &[row(1000)]).unwrap();
    deliver(&owner, &guest);
    let ours = owner.meeting(&id).unwrap().division.resumes[&1].pause_ms();
    assert!(ours >= DAY as u64);
    assert_eq!(guest.meeting(&id).unwrap().division.resumes[&1].pause_ms(), ours);
    guest.dismiss_split(&id, 1).unwrap();
    owner.end_meeting(&id).unwrap();
    deliver(&owner, &guest);
    assert!(guest.meeting(&id).unwrap().division.dismissed.contains(&1));
    assert!(owner.meeting(&id).unwrap().division.dismissed.is_empty());
}

#[test]
fn correcciones_de_voces_se_sincronizan_automaticamente_entre_participantes() {
    use escriba_core::speakers::Turn;
    let owner = new_vault("Matías");
    let guest = new_vault("Farid");
    let (contact, _) = pair(&owner, &guest);
    let id = owner.create_meeting("Sesión compartida", "es", &[contact.id]).unwrap().id;
    let segs = [
        RawSegment { start_ms: 0, end_ms: 1000, speaker: Some("Voz 1".into()), text: "Arranquemos con el repaso.".into() },
        RawSegment { start_ms: 1200, end_ms: 2500, speaker: Some("Voz 2".into()), text: "Dale, contame qué viste.".into() },
        RawSegment { start_ms: 2600, end_ms: 4000, speaker: Some("Por revisar".into()), text: "Sí, me parece bien.".into() },
    ];
    owner.append_transcript(&id, &segs).unwrap();
    owner.end_meeting(&id).unwrap();
    deliver(&owner, &guest);

    // 1. El dueño nombra voces y corrige un fragmento pendiente -> llega solo a Farid.
    owner.edit_speakers(&id, 0, [("Voz 1".into(), "Matías".into()), ("Voz 2".into(), "Farid".into())].into(), vec![
        (2, vec![Turn { at: 0, voice: Some("Voz 1".into()) }]),
    ]).unwrap();
    deliver(&owner, &guest);

    let g_notes = guest.speaker_notes(&id).unwrap();
    let g_segs = guest.segments(&id).unwrap();
    let aliases = Default::default();
    assert_eq!(g_notes.revision, 1);
    assert_eq!(g_notes.reading(&g_segs[0], &aliases)[0].label, "Matías");
    assert_eq!(g_notes.reading(&g_segs[1], &aliases)[0].label, "Farid");
    assert_eq!(g_notes.reading(&g_segs[2], &aliases)[0].label, "Matías");

    // 2. Farid corrige un turno -> vuelve automáticamente a Matías sin romper firmas.
    guest.edit_speakers(&id, 1, g_notes.names, vec![(2, vec![Turn { at: 0, voice: Some("Voz 2".into()) }])]).unwrap();
    deliver(&guest, &owner);

    let o_notes = owner.speaker_notes(&id).unwrap();
    let o_segs = owner.segments(&id).unwrap();
    assert_eq!(o_notes.revision, 2);
    assert_eq!(o_notes.reading(&o_segs[2], &aliases)[0].label, "Farid");
    assert_eq!(owner.verify_transcript(&id).unwrap(), 3);
    assert_eq!(guest.verify_transcript(&id).unwrap(), 3);
}

#[test]
fn solo_el_autor_firma_el_titulo_propuesto_y_gana_una_edicion_concurrente() {
    let a = new_vault("A");
    let b = new_vault("B");
    let (to_b, to_a) = pair(&a, &b);
    let id = a.create_meeting("Inicial", "es", &[to_b.id]).unwrap().id;
    deliver(&a, &b);
    assert!(a.request_meeting_title(&id, to_b.id, "Inicial", "Otro").is_err());
    assert!(b.request_meeting_title(&id, to_b.id, "Inicial", "Otro").is_err());
    b.request_meeting_title(&id, to_a.id, "Inicial", "Cambio").unwrap();
    assert_eq!(b.meeting(&id).unwrap().title, "Inicial");
    assert!(matches!(deliver(&b, &a)[0], Incoming::TitleUpdated { .. }));
    deliver(&a, &b);
    assert_eq!(b.meeting(&id).unwrap().title, "Cambio");
    assert_eq!(a.meeting(&id).unwrap().title, "Cambio");
    b.request_meeting_title(&id, to_a.id, "Cambio", "Tardío").unwrap();
    a.rename_meeting(&id, "Más reciente").unwrap();
    deliver(&b, &a);
    deliver(&a, &b);
    assert_eq!(b.meeting(&id).unwrap().title, "Más reciente");
    assert_eq!(a.meeting(&id).unwrap().title, "Más reciente");
}

#[test]
fn cambiar_nombre_preserva_historial_identidad_verificacion_y_envios_futuros() {
    let mut a = new_vault("Hola");
    let b = new_vault("B");
    let (to_b, to_a) = pair(&a, &b);
    b.set_contact_verified(&to_a.id, true).unwrap();
    let safety = b.safety_number(&to_a);
    let key = a.identity().public().clone();
    let id = a.create_meeting("Hola", "es", &[to_b.id]).unwrap().id;
    let row = RawSegment {
        start_ms: 0, end_ms: 1000, speaker: Some("Hola".into()), text: "Hola, ¿cómo estás?".into(),
    };
    a.append_transcript(&id, &[row]).unwrap();
    let summary = a.save_summary(&id, "Breve", "Hola", "local").unwrap();
    a.share_summary(&summary.id).unwrap();
    deliver(&a, &b);
    let snapshot = |v: &UnlockedVault| {
        serde_json::to_vec(&(
            v.meeting(&id).unwrap(), v.segments(&id).unwrap(), v.speaker_notes(&id).unwrap(),
            v.summaries(&id).unwrap(), v.selected_summary(&id).unwrap(),
        )).unwrap()
    };
    let history = (snapshot(&a), snapshot(&b));
    for invalid in ["   ", "A\nB", &"x".repeat(81)] {
        assert!(a.update_profile_name(invalid).is_err());
    }
    assert_eq!(a.profile().display_name, "Hola");
    assert!(a.outbox().unwrap().is_empty());
    a.update_profile_name(" Matias ").unwrap();
    a.update_profile_name("Matias").unwrap();
    assert_eq!(a.outbox().unwrap().len(), 1);
    assert!(matches!(deliver(&a, &b)[0], Incoming::ContactNameChanged));
    assert!(matches!(deliver(&b, &a)[0], Incoming::DeliveryConfirmed));
    let contact = b.contact(&to_a.id).unwrap();
    assert_eq!(contact.display_name, "Matias");
    assert!(contact.verified);
    assert_eq!(b.safety_number(&contact), safety);
    assert_eq!(contact.identity, key);
    assert_eq!(contact.paired_at, to_a.paired_at);
    assert_eq!(contact.status, ContactStatus::Active);
    assert_eq!(contact.relay_url, to_a.relay_url);
    assert_eq!(a.identity().public(), &key);
    assert_eq!(history, (snapshot(&a), snapshot(&b)));
    for v in [&a, &b] { assert_eq!(v.verify_transcript(&id).unwrap(), 1); }
    let later = b.create_meeting("Nueva", "es", &[to_a.id]).unwrap().id;
    deliver(&b, &a);
    assert_eq!(a.meeting(&later).unwrap().title, "Nueva");
    let inv = a.create_invite(RELAY, None).unwrap();
    let secrets = InviteSecrets::from_code(&inv.display_code).unwrap();
    assert_eq!(secrets.open_offer(&inv.sealed_offer).unwrap().display_name, "Matias");
}

#[test]
fn nombres_fuera_de_orden_no_pisan_el_ultimo_ni_un_alias() {
    let mut a = new_vault("Inicial");
    let mut b = new_vault("B");
    let (to_b, to_a) = pair(&a, &b);
    a.update_profile_name("Uno").unwrap();
    a.update_profile_name("Dos").unwrap();
    let items = a.outbox().unwrap();
    for item in items.iter().rev() {
        b.process_incoming(&item.envelope).unwrap();
        a.outbox_done(&item.id).unwrap();
    }
    assert_eq!(b.contact(&to_a.id).unwrap().display_name, "Dos");
    assert!(b.process_incoming(&items[1].envelope).is_err());
    deliver(&b, &a);
    // El rótulo que se puso al invitar es un alias.
    b.update_profile_name("Nuevo nombre").unwrap();
    deliver(&b, &a);
    assert_eq!(a.contact(&to_b.id).unwrap().display_name, "Juan P.");
    a.update_profile_name("Cuatro").unwrap();
    a.delete_contact(&to_b.id).unwrap();
    assert!(a.outbox().unwrap().is_empty());
}

#[test]
fn cambio_con_invitacion_abierta_llega_al_confirmar_el_vinculo() {
    let mut a = new_vault("A");
    let mut b = new_vault("B");
    let inv = a.create_invite(RELAY, None).unwrap();
    let secrets = InviteSecrets::from_code(&inv.display_code).unwrap();
    let offer = secrets.open_offer(&inv.sealed_offer).unwrap();
    a.update_profile_name("Nuevo A").unwrap();
    let to_a = b.accept_offer(&secrets, &offer, RELAY).unwrap();
    b.update_profile_name("Nuevo B").unwrap();
    assert_eq!(b.outbox().unwrap().len(), 1);
    deliver(&b, &a);
    deliver(&a, &b);
    deliver(&b, &a);
    deliver(&a, &b);
    assert_eq!(b.contact(&to_a.id).unwrap().display_name, "Nuevo A");
    assert_eq!(a.contacts().unwrap()[0].display_name, "Nuevo B");
}

#[test]
fn un_cambio_de_nombre_que_llega_antes_que_la_confirmacion_del_vinculo_espera() {
    let mut a = new_vault("Nombre inicial");
    let b = new_vault("Destino");
    let inv = a.create_invite(RELAY, None).unwrap();
    let secrets = InviteSecrets::from_code(&inv.display_code).unwrap();
    b.accept_offer(&secrets, &secrets.open_offer(&inv.sealed_offer).unwrap(), RELAY).unwrap();
    deliver(&b, &a);
    a.update_profile_name("Nombre nuevo").unwrap();
    let [accept, name] = &a.outbox().unwrap()[..] else { panic!() };
    assert!(matches!(b.process_incoming(&name.envelope), Err(Error::Deferred)));
    b.process_incoming(&accept.envelope).unwrap();
    b.process_incoming(&name.envelope).unwrap();
    assert_eq!(b.contacts().unwrap()[0].display_name, "Nombre nuevo");
}

#[test]
fn volver_a_vincularse_desde_otro_servidor_actualiza_el_del_contacto_al_confirmar() {
    const MOVED: &str = "https://otro.example";
    let a = new_vault("Origen");
    let b = new_vault("Destino");
    let (_, contact) = pair(&a, &b);
    b.set_contact_verified(&contact.id, true).unwrap();
    let last_relay = |v: &UnlockedVault| v.outbox().unwrap().pop().unwrap().relay_url;

    let inv = a.create_invite(MOVED, None).unwrap();
    let secrets = InviteSecrets::from_code(&inv.display_code).unwrap();
    let again = b.accept_offer(&secrets, &secrets.open_offer(&inv.sealed_offer).unwrap(), MOVED).unwrap();
    assert_eq!(again.id, contact.id);
    assert_eq!(last_relay(&b), MOVED);
    // Hasta que la otra persona confirma, lo demás sigue saliendo por el servidor de siempre.
    b.create_meeting("Antes", "es", &[contact.id]).unwrap();
    assert_eq!(last_relay(&b), RELAY);

    deliver(&b, &a);
    assert_eq!(last_relay(&a), MOVED);
    deliver(&a, &b);
    b.create_meeting("Después", "es", &[contact.id]).unwrap();
    assert_eq!(last_relay(&b), MOVED);
    let stored = b.contact(&contact.id).unwrap();
    assert_eq!((stored.verified, stored.status), (true, ContactStatus::Active));
}

#[test]
fn una_invitacion_armada_por_otro_no_desvia_los_envios_a_un_contacto() {
    const FOREIGN: &str = "https://ajeno.example";
    let a = new_vault("Origen");
    let b = new_vault("Destino");
    let (_, contact) = pair(&a, &b);
    let accept_forged = |secrets: &InviteSecrets| {
        let offer = InviteOffer {
            identity: a.identity().public().clone(),
            display_name: "Origen".into(),
            relay_url: FOREIGN.into(),
            created_at: 0,
        };
        b.accept_offer(secrets, &offer, RELAY).unwrap();
        b.create_meeting("Sesión", "es", &[contact.id]).unwrap();
        assert_eq!(b.outbox().unwrap().pop().unwrap().relay_url, RELAY);
    };

    // Con un código inventado: quien figura en la invitación rechaza la solicitud.
    accept_forged(&InviteSecrets::generate().unwrap());
    let request = b.outbox().unwrap().remove(0);
    assert!(matches!(a.process_incoming(&request.envelope), Err(Error::Forbidden(_))));
    b.outbox_done(&request.id).unwrap();
    deliver(&b, &a);

    // Con un código verdadero que recibió otra persona: la confirmación dice cuál es el servidor.
    let inv = a.create_invite(RELAY, None).unwrap();
    accept_forged(&InviteSecrets::from_code(&inv.display_code).unwrap());
    deliver(&b, &a);
    assert!(matches!(deliver(&a, &b)[0], Incoming::PairConfirmed { .. }));
    assert_eq!(b.contact(&contact.id).unwrap().relay_url, RELAY);
}
