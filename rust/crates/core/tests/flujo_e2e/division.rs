use super::*;

fn forget_seen(v: &UnlockedVault) {
    rusqlite::Connection::open(v.path()).unwrap().execute("DELETE FROM seen", []).unwrap();
}

#[test]
fn dividir_con_dos_bovedas_fallo_parcial_y_entrega_desordenada() {
    use escriba_core::division::LONG_PAUSE_MS;
    use escriba_core::speakers::Turn;
    use rusqlite::Connection;
    let owner = new_vault("Farid");
    let guest = new_vault("Luz");
    let outsider = new_vault("Otra bóveda");
    let (recipient, author) = pair(&owner, &guest);
    let id = owner
        .create_meeting("Taller", "es", &[recipient.id])
        .unwrap()
        .id;
    let fragment = |s, text: &str| RawSegment {
        start_ms: s,
        end_ms: s + 1000,
        text: text.into(),
        speaker: Some("Voz 1".into()),
    };
    owner.start_meeting(&id).unwrap();
    owner
        .append_transcript(&id, &[fragment(0, "Uno"), fragment(1000, "Dos")])
        .unwrap();
    let yesterday = escriba_core::now_ms() - 86_400_000;
    owner.finish_recording_at(&id, false, yesterday).unwrap();
    let resumed = owner.start_meeting(&id).unwrap().division.resumes[&2].resumed_at;
    owner
        .append_transcript(
            &id,
            &[
                fragment(2000, "Tres"),
                fragment(3000, "Cuatro"),
                fragment(4000, "Cinco"),
            ],
        )
        .unwrap();
    owner.end_meeting(&id).unwrap();
    let original = owner.segments(&id).unwrap();
    let m = owner.meeting(&id).unwrap();
    assert!(m.division.pause_ms(&original[1], &original[2]) >= LONG_PAUSE_MS);
    assert_eq!(m.division.pause_ms(&original[2], &original[3]), 0);
    assert!(owner.dismiss_split(&id, 1).is_err());
    owner.dismiss_split(&id, 2).unwrap();
    let pending = owner.outbox().unwrap();
    // La otra bóveda conoce los turnos excepto el último lote de texto.
    let mut delayed = None;
    for item in pending {
        use escriba_core::protocol::{Body, open};
        if matches!(open(guest.identity(), &item.envelope).unwrap().1.body, Body::Segments { ref segments, .. } if segments[0].seq == 2)
        {
            delayed = Some(item.envelope);
        } else {
            guest.process_incoming(&item.envelope).unwrap();
        }
        owner.outbox_done(&item.id).unwrap();
    }
    let edit = |v: &UnlockedVault, name: &str| {
        let names = || [("Voz 1".into(), name.into())].into();
        let turns = vec![Turn { at: 0, voice: Some("Voz 1".into()) }, Turn { at: 2, voice: None }];
        v.edit_speakers(&id, 0, names(), vec![]).unwrap();
        v.edit_speakers(&id, 1, names(), vec![(2, turns)]).unwrap();
    };
    edit(&owner, "Nombre de Farid");
    let note = guest
        .save_summary(&id, "general", "Nota privada de Luz", "local")
        .unwrap();
    let private = owner
        .save_summary(&id, "general", "Nota privada de Farid", "local")
        .unwrap();
    assert!(guest.split_meeting(&id, 1).is_err());
    for invalid in [0, 5, u32::MAX] {
        assert!(owner.split_meeting(&id, invalid).is_err());
    }

    // Esta prueba aísla la entrega y rollback de MeetingSplit; drenamos los SpeakersUpdate previos.
    for item in owner.outbox().unwrap() {
        owner.outbox_done(&item.id).unwrap();
    }
    assert!(owner.outbox().unwrap().is_empty());

    let inject = |v: &UnlockedVault| {
        Connection::open(v.path()).unwrap().execute_batch(
        "CREATE TRIGGER fail_cut BEFORE DELETE ON segments BEGIN SELECT RAISE(ABORT,'fallo inyectado'); END;").unwrap()
    };
    let recover = |v: &UnlockedVault| {
        Connection::open(v.path())
            .unwrap()
            .execute_batch("DROP TRIGGER fail_cut")
            .unwrap()
    };
    inject(&owner);
    assert!(matches!(owner.split_meeting(&id, 2), Err(Error::Db(_))));
    assert_eq!(owner.segments(&id).unwrap(), original);
    assert_eq!(owner.meetings().unwrap().len(), 1);
    assert!(owner.outbox().unwrap().is_empty());
    recover(&owner);
    // También falla la última escritura, después de preparar las dos sesiones.
    Connection::open(owner.path())
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER fail_cut BEFORE INSERT ON records WHEN NEW.kind='outbox'
         BEGIN SELECT RAISE(ABORT,'envío pendiente sin espacio'); END;",
        )
        .unwrap();
    assert!(matches!(owner.split_meeting(&id, 2), Err(Error::Db(_))));
    assert_eq!(owner.meetings().unwrap().len(), 1);
    assert_eq!(owner.segments(&id).unwrap(), original);
    assert!(owner.outbox().unwrap().is_empty());
    recover(&owner);
    let child = owner.split_meeting(&id, 2).unwrap();
    assert_eq!(owner.split_meeting(&id, 2).unwrap(), child);
    let items = owner.outbox().unwrap();
    assert_eq!(items.len(), 1);
    let split = &items[0].envelope;
    assert!(outsider.process_incoming(split).is_err());
    assert!(guest.process_incoming(split).unwrap_err().is_transient());
    assert_eq!(guest.meetings().unwrap().len(), 1);
    let delayed = delayed.unwrap();
    guest.process_incoming(&delayed).unwrap();
    edit(&guest, "Nombre de Luz");
    for item in guest.outbox().unwrap() {
        guest.outbox_done(&item.id).unwrap();
    }
    inject(&guest);
    assert!(matches!(guest.process_incoming(split), Err(Error::Db(_))));
    assert_eq!(guest.meetings().unwrap().len(), 1);
    assert_eq!(guest.segments(&id).unwrap(), original);
    recover(&guest);
    guest.process_incoming(split).unwrap();
    assert!(matches!(guest.process_incoming(split), Err(Error::Replay)));
    assert_eq!(owner.meeting(&child).unwrap().shared_with, [recipient.id]);
    assert_eq!(guest.meeting(&child).unwrap().shared_with, [author.id]);
    for (v, name, private_id) in [
        (&owner, "Nombre de Farid", private.id),
        (&guest, "Nombre de Luz", note.id),
    ] {
        assert_eq!(v.meetings().unwrap().len(), 2);
        assert_eq!(v.verify_transcript(&id).unwrap(), 2);
        assert_eq!(v.verify_transcript(&child).unwrap(), 3);
        assert_eq!(v.meeting(&id).unwrap().ended_at, Some(yesterday));
        assert_eq!(v.meeting(&child).unwrap().started_at, Some(resumed));
        assert_eq!(v.segments(&id).unwrap(), original[..2]);
        for (old, shifted) in original[2..].iter().zip(v.segments(&child).unwrap()) {
            assert_eq!(
                (&old.sig, old.author, old.seq, &old.speaker, &old.text),
                (
                    &shifted.sig,
                    shifted.author,
                    shifted.seq,
                    &shifted.speaker,
                    &shifted.text
                )
            );
            assert_eq!(
                (old.start_ms - 2000, old.end_ms - 2000),
                (shifted.start_ms, shifted.end_ms)
            );
        }
        assert_eq!(v.speaker_notes(&child).unwrap().names["Voz 1"], name);
        assert!(v.speaker_notes(&id).unwrap().turns.is_empty());
        assert_eq!(v.speaker_notes(&child).unwrap().turns[&2].len(), 2);
        assert_eq!(v.summaries(&id).unwrap()[0].id, private_id);
        assert!(v.summaries(&child).unwrap().is_empty());
    }
    let receipts = guest.outbox().unwrap();
    assert_eq!(receipts.len(), 1);
    let (_, receipt) = escriba_core::protocol::open(owner.identity(), &receipts[0].envelope).unwrap();
    assert!(matches!(receipt.body, escriba_core::protocol::Body::MeetingSplitApplied { child: id } if id == child));
    owner.outbox_done(&items[0].id).unwrap();
    // Aunque se pierda la tabla de sobres vistos, el historial protege el corte.
    forget_seen(&guest);
    guest.process_incoming(&delayed).unwrap();
    guest.process_incoming(split).unwrap();
    assert_eq!(guest.verify_transcript(&id).unwrap(), 2);
    let fresh = owner
        .append_transcript(&id, &[fragment(2000, "Otro día")])
        .unwrap();
    assert_eq!(fresh[0].seq, 5);
    let nested = owner.split_meeting(&child, 3).unwrap();
    deliver(&owner, &guest);
    assert_eq!(guest.verify_transcript(&nested).unwrap(), 2);
    assert_eq!(guest.verify_transcript(&child).unwrap(), 1);
    assert_eq!(guest.segments(&nested).unwrap()[0].sig, original[3].sig);
    assert_eq!(
        guest.segments(&id).unwrap().last().unwrap().text,
        "Otro día"
    );
    assert!(outsider.meetings().unwrap().is_empty());
}

#[test]
fn un_corte_antes_de_la_sesion_reconstruye_el_estado_y_respeta_el_borrado_local() {
    let a = new_vault("Primera");
    let b = new_vault("Segunda");
    let (destination, _) = pair(&a, &b);
    let id = a
        .create_meeting("Borrador", "es", &[destination.id])
        .unwrap()
        .id;
    a.start_meeting(&id).unwrap();
    a.rename_meeting(&id, "Jornada").unwrap();
    let piece = |s| RawSegment {
        start_ms: s,
        end_ms: s + 100,
        text: "Texto".into(),
        speaker: None,
    };
    a.append_transcript(&id, &[piece(100), piece(2000)])
        .unwrap();
    a.end_meeting(&id).unwrap();
    let child = a.split_meeting(&id, 1).unwrap();
    let mut messages = a.outbox().unwrap();
    let split = messages.pop().unwrap();
    assert!(matches!(
        b.process_incoming(&split.envelope),
        Err(Error::SplitPending)
    ));
    let share = messages.remove(0);
    b.process_incoming(&share.envelope).unwrap();
    // El corte se aplica antes de los tres cambios de metadatos que lo precedían.
    let text = messages.remove(2);
    b.process_incoming(&text.envelope).unwrap();
    b.process_incoming(&split.envelope).unwrap();
    for item in messages.iter().rev() {
        b.process_incoming(&item.envelope).unwrap();
    }
    let left = b.meeting(&id).unwrap();
    assert_eq!(left.title, "Jornada");
    assert_eq!(left.status, MeetingStatus::Ended);
    assert_eq!(left.started_at, a.meeting(&id).unwrap().started_at);
    assert_eq!(left.ended_at, None);
    b.delete_meeting(&id).unwrap();
    assert_eq!(b.verify_transcript(&child).unwrap(), 1);
    forget_seen(&b);
    assert!(matches!(
        b.process_incoming(&split.envelope),
        Ok(Incoming::DeliveryConfirmed)
    ));
    assert_eq!(b.meetings().unwrap().len(), 1);
}

const HOUR: i64 = 3_600_000;

fn said(start_ms: u64, text: &str) -> RawSegment {
    RawSegment { start_ms, end_ms: start_ms + 900, speaker: Some("Voz 1".into()), text: text.into() }
}

fn texts(v: &UnlockedVault, id: &uuid::Uuid) -> Vec<String> {
    v.segments(id).unwrap().into_iter().map(|s| s.text).collect()
}

/// Delante de qué frase está cada pausa.
fn pauses(v: &UnlockedVault, id: &uuid::Uuid) -> Vec<String> {
    let lines = v.segments(id).unwrap();
    v.meeting(id).unwrap().division.resumes.keys()
        .map(|seq| lines.iter().find(|s| s.seq == *seq).unwrap().text.clone())
        .collect()
}

fn correct(v: &UnlockedVault, id: &uuid::Uuid, before: &str, text: &str) {
    let hidden = v.hidden_echoes(id).unwrap();
    let line = v.segments(id).unwrap().into_iter().find(|s| s.text == before && !hidden.contains(&s.seq)).unwrap();
    v.correct_transcript(id, v.speaker_notes(id).unwrap().revision, line.seq, before, text, &[0]).unwrap();
}

#[test]
fn cada_pausa_queda_delante_de_lo_que_se_dijo_al_seguir_grabando() {
    use escriba_core::speakers::Turn;
    let v = new_vault("Consultorio");
    let id = v.create_meeting("Mañana", "es", &[]).unwrap().id;
    v.append_transcript(&id, &[said(0, "Uno A"), said(1000, "Uno B")]).unwrap();
    v.finish_recording_at(&id, false, 10 * HOUR).unwrap();
    // Dos personas más antes de terminar de transcribir a la primera.
    v.remember_pause(&id, 10 * HOUR, 11 * HOUR, 3000).unwrap();
    v.remember_pause(&id, 12 * HOUR, 13 * HOUR, 6000).unwrap();
    v.append_transcript(&id, &[said(2000, "Uno C"), said(3100, "Dos A"), said(4100, "Dos B"), said(6100, "Tres A")]).unwrap();
    assert!(v.arrange(&id).unwrap());
    assert_eq!(pauses(&v, &id), ["Dos A", "Tres A"]);
    assert!(!v.arrange(&id).unwrap());

    let voice = vec![Turn { at: 0, voice: Some("Persona 1".into()) }];
    let last = v.segments(&id).unwrap().last().unwrap().seq;
    v.edit_speakers(&id, 0, Default::default(), vec![(last, voice.clone())]).unwrap();
    v.dismiss_split(&id, last).unwrap();
    correct(&v, &id, "Uno C", "Uno C bis");
    correct(&v, &id, "Dos A", "Dos A bis");
    assert_eq!(texts(&v, &id), ["Uno A", "Uno B", "Uno C bis", "Dos A bis", "Dos B", "Tres A"]);
    assert_eq!(pauses(&v, &id), ["Dos A bis", "Tres A"]);
    // Lo que se marcó en una línea la sigue a su número nuevo.
    let last = v.segments(&id).unwrap().last().unwrap().seq;
    assert_eq!(v.speaker_notes(&id).unwrap().turns, [(last, voice)].into());
    assert_eq!(v.meeting(&id).unwrap().division.dismissed, [last].into());

    let cut = *v.meeting(&id).unwrap().division.resumes.keys().next().unwrap();
    let child = v.split_meeting(&id, cut).unwrap();
    assert_eq!(texts(&v, &id), ["Uno A", "Uno B", "Uno C bis"]);
    assert_eq!(v.meeting(&child).unwrap().started_at, Some(11 * HOUR));
    correct(&v, &child, "Dos B", "Dos B bis");
    assert_eq!(texts(&v, &child), ["Dos A bis", "Dos B bis", "Tres A"]);
    assert_eq!(pauses(&v, &child), ["Tres A"]);
    correct(&v, &id, "Uno A", "Uno A bis");
    assert_eq!((v.verify_transcript(&id).unwrap(), v.verify_transcript(&child).unwrap()), (3, 3));

    // Se sigue con la primera persona: la pausa va desde que se fue.
    v.remember_pause(&id, 10 * HOUR, 15 * HOUR, 8000).unwrap();
    v.append_transcript(&id, &[said(8100, "Uno D")]).unwrap();
    v.arrange(&id).unwrap();
    assert_eq!(pauses(&v, &id), ["Uno D"]);
    assert_eq!(v.meeting(&id).unwrap().division.resumes.values().next().unwrap().pause_ms(), 5 * HOUR as u64);
}

#[test]
fn una_pausa_anotada_sin_su_momento_del_audio_sigue_a_su_linea() {
    let v = new_vault("Consultorio");
    let id = v.create_meeting("Mañana", "es", &[]).unwrap().id;
    v.append_transcript(&id, &[said(0, "Uno A"), said(1000, "Uno B")]).unwrap();
    v.finish_recording_at(&id, false, escriba_core::now_ms() - HOUR).unwrap();
    v.start_meeting(&id).unwrap();
    v.append_transcript(&id, &[said(3000, "Dos A"), said(4000, "Dos B")]).unwrap();
    v.end_meeting(&id).unwrap();
    for (before, text) in [("Uno B", "Uno B bis"), ("Dos A", "Dos A bis"), ("Dos B", "Dos B bis")] {
        correct(&v, &id, before, text);
        assert_eq!(pauses(&v, &id), [if before == "Uno B" { "Dos A" } else { "Dos A bis" }]);
    }
    // Se retoma otra vez y no se dice nada: no hay dónde ponerla hasta que haya texto.
    v.finish_recording_at(&id, false, escriba_core::now_ms() - HOUR).unwrap();
    v.start_meeting(&id).unwrap();
    v.end_meeting(&id).unwrap();
    correct(&v, &id, "Uno A", "Uno A bis");
    v.append_transcript(&id, &[said(6000, "Tres A")]).unwrap();
    assert_eq!(pauses(&v, &id), ["Dos A bis", "Tres A"]);
}

#[test]
fn corregir_lo_ultimo_de_la_primera_persona_en_una_sesion_compartida_retira_la_sugerencia() {
    let owner = new_vault("Origen");
    let guest = new_vault("Destino");
    let (contact, _) = pair(&owner, &guest);
    let id = owner.create_meeting("Mañana", "es", &[]).unwrap().id;
    owner.append_transcript(&id, &[said(0, "Uno A"), said(1000, "Uno B")]).unwrap();
    owner.finish_recording_at(&id, false, 10 * HOUR).unwrap();
    owner.remember_pause(&id, 10 * HOUR, 11 * HOUR, 3000).unwrap();
    owner.append_transcript(&id, &[said(3100, "Dos A")]).unwrap();
    owner.share_existing_meeting(&id, &[contact.id]).unwrap();
    owner.finish_recording_at(&id, false, 12 * HOUR).unwrap();
    deliver(&owner, &guest);
    assert_eq!((pauses(&owner, &id), pauses(&guest, &id)), (vec!["Dos A".into()], vec!["Dos A".into()]));

    // Lo firmado ya lo tiene la otra persona: se conserva, y lo corregido lleva un número posterior al de la pausa.
    correct(&owner, &id, "Uno B", "Uno B bis");
    deliver(&owner, &guest);
    for v in [&owner, &guest] {
        assert_eq!(texts(v, &id), ["Uno A", "Uno B", "Dos A", "Uno B bis"]);
        assert_eq!(v.hidden_echoes(&id).unwrap(), [1].into());
        assert!(pauses(v, &id).is_empty());
        assert_eq!(v.verify_transcript(&id).unwrap(), 4);
    }
}

/// Entrega a `to` lo que `from` tiene para esa persona y devuelve los errores.
fn deliver_to(from: &UnlockedVault, to: &UnlockedVault) -> Vec<Error> {
    let mailbox = to.identity().public().mailbox_id();
    let mut errors = Vec::new();
    for item in from.sync_outbox().unwrap().into_iter().filter(|i| i.mailbox == mailbox) {
        errors.extend(to.process_incoming(&item.envelope).err());
        from.outbox_done(&item.id).unwrap();
    }
    errors
}

/// Lleva lo pendiente de los dos lados hasta que no quede nada: un corte se confirma antes de seguir con su sesión nueva.
fn settle(a: &UnlockedVault, b: &UnlockedVault) {
    for _ in 0..4 {
        for (from, to) in [(a, b), (b, a)] {
            let errors = deliver_to(from, to);
            assert!(errors.is_empty(), "{errors:?}");
        }
    }
    assert!(b.outbox().unwrap().is_empty());
}

fn private_session(v: &UnlockedVault, lines: &[&str]) -> uuid::Uuid {
    let id = v.create_meeting("Mañana", "es", &[]).unwrap().id;
    let lines: Vec<_> = lines.iter().zip(0..).map(|(text, i)| said(i * 1000, text)).collect();
    v.append_transcript(&id, &lines).unwrap();
    v.end_meeting(&id).unwrap();
    id
}

fn assert_same_copy(owner: &UnlockedVault, guest: &UnlockedVault, id: &uuid::Uuid) {
    assert_eq!(guest.segments(id).unwrap(), owner.segments(id).unwrap());
    assert_eq!(guest.verify_transcript(id).unwrap(), owner.segments(id).unwrap().len());
}

#[test]
fn la_segunda_parte_de_una_sesion_dividida_llega_entera_a_quien_no_tenia_la_primera() {
    use escriba_core::speakers::Turn;
    let owner = new_vault("Origen");
    let (first, second) = (new_vault("Destino uno"), new_vault("Destino dos"));
    let (to_first, _) = pair(&owner, &first);
    let (to_second, author) = pair(&owner, &second);
    let id = private_session(&owner, &["Uno A", "Uno B", "Dos A", "Dos B", "Tres A", "Tres B"]);
    let child = owner.split_meeting(&id, 2).unwrap();
    let voice = vec![Turn { at: 0, voice: Some("Persona 1".into()) }];
    let revision = owner.speaker_notes(&child).unwrap().revision;
    owner.edit_speakers(&child, revision, [("Persona 1".into(), "Clara".into())].into(), vec![(3, voice.clone())]).unwrap();

    owner.share_existing_meeting(&child, &[to_first.id]).unwrap();
    settle(&owner, &first);
    assert_eq!(texts(&first, &child), ["Dos A", "Dos B", "Tres A", "Tres B"]);
    assert_same_copy(&owner, &first, &child);
    assert_eq!(first.speaker_notes(&child).unwrap().turns[&3], voice);

    // Ya compartida, se suma otra persona. Después se corta de nuevo.
    owner.share_existing_meeting(&child, &[to_second.id]).unwrap();
    settle(&owner, &second);
    assert_same_copy(&owner, &second, &child);
    let nested = owner.split_meeting(&child, 4).unwrap();
    for guest in [&first, &second] {
        settle(&owner, guest);
        assert_eq!(texts(guest, &nested), ["Tres A", "Tres B"]);
        assert_same_copy(&owner, guest, &child);
        assert_same_copy(&owner, guest, &nested);
    }

    // Quien la recibió también puede pedir un corte.
    second.request_meeting_split(&nested, 5).unwrap();
    settle(&owner, &second);
    assert!(second.split_request_view(&nested).unwrap().is_none());
    let last = owner.meeting(&nested).unwrap().division.cuts[0].child;
    assert_eq!(second.meeting(&last).unwrap().shared_with, [author.id]);
    assert_same_copy(&owner, &second, &last);
}

#[test]
fn una_sesion_que_se_dividio_antes_de_compartirla_se_puede_volver_a_dividir() {
    let owner = new_vault("Origen");
    let guest = new_vault("Destino");
    let (contact, _) = pair(&owner, &guest);
    let id = private_session(&owner, &["Uno", "Dos", "Tres", "Cuatro", "Cinco", "Seis"]);
    let private = owner.split_meeting(&id, 4).unwrap();
    owner.share_existing_meeting(&id, &[contact.id]).unwrap();
    settle(&owner, &guest);
    assert_eq!(texts(&guest, &id), ["Uno", "Dos", "Tres", "Cuatro"]);

    let child = owner.split_meeting(&id, 3).unwrap();
    let split = owner.outbox().unwrap().pop().unwrap();
    settle(&owner, &guest);
    assert_eq!((texts(&guest, &id).len(), texts(&guest, &child)), (3, vec!["Cuatro".to_string()]));
    // El mismo corte, otra vez.
    forget_seen(&guest);
    guest.process_incoming(&split.envelope).unwrap();

    guest.request_meeting_split(&id, 1).unwrap();
    settle(&owner, &guest);
    assert!(guest.split_request_view(&id).unwrap().is_none());
    assert_eq!(texts(&guest, &id), ["Uno"]);
    assert_same_copy(&owner, &guest, &owner.meeting(&id).unwrap().division.cuts[2].child);

    // La parte que se había separado en privado se comparte recién ahora, con quien ya tiene la primera.
    assert!(guest.meeting(&private).is_err());
    owner.share_existing_meeting(&private, &[contact.id]).unwrap();
    settle(&owner, &guest);
    assert_same_copy(&owner, &guest, &private);
    let last = owner.split_meeting(&private, 5).unwrap();
    settle(&owner, &guest);
    assert_same_copy(&owner, &guest, &last);
    assert_eq!(texts(&guest, &id), ["Uno"]);
}

/// El sobre con que se comparte `id`, con los datos de la sesión cambiados por `change`.
fn forged_share(owner: &UnlockedVault, guest: &UnlockedVault, change: impl FnOnce(&mut serde_json::Value)) -> Vec<u8> {
    use escriba_core::protocol::{open, seal};
    let share = &owner.outbox().unwrap()[0];
    let mut message = serde_json::to_value(open(guest.identity(), &share.envelope).unwrap().1).unwrap();
    message["id"] = serde_json::json!(uuid::Uuid::new_v4());
    change(&mut message["body"]["meeting"]);
    seal(owner.identity(), guest.identity().public(), &serde_json::from_value(message).unwrap()).unwrap()
}

#[test]
fn no_se_acepta_un_certificado_de_origen_alterado() {
    let owner = new_vault("Origen");
    let guest = new_vault("Destino");
    let (contact, _) = pair(&owner, &guest);
    let id = private_session(&owner, &["Uno", "Dos", "Tres"]);
    let child = owner.split_meeting(&id, 1).unwrap();
    owner.share_existing_meeting(&child, &[contact.id]).unwrap();
    let changes: [fn(&mut serde_json::Value); 4] = [
        |m| m["division"]["origins"][0]["offset"] = 7.into(),
        |m| m["division"]["origins"] = serde_json::json!([]),
        |m| m["division"]["origin_signature"] = "".into(),
        |m| m["id"] = serde_json::json!(uuid::Uuid::new_v4()),
    ];
    for (i, change) in changes.into_iter().enumerate() {
        let envelope = forged_share(&owner, &guest, change);
        let result = guest.process_incoming(&envelope);
        assert!(matches!(result, Err(Error::BadSignature)), "{i}: {result:?}");
    }
    assert!(guest.meetings().unwrap().is_empty());
    guest.process_incoming(&forged_share(&owner, &guest, |_| ())).unwrap();
}

#[test]
fn compartir_una_sesion_sin_dividir_no_cambia_el_mensaje() {
    let owner = new_vault("Origen");
    let guest = new_vault("Destino");
    let (contact, _) = pair(&owner, &guest);
    let id = private_session(&owner, &["Uno", "Dos"]);
    owner.share_existing_meeting(&id, &[contact.id]).unwrap();
    let envelope = forged_share(&owner, &guest, |m| {
        let fields: Vec<_> = m.as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(fields, ["created_at", "ended_at", "id", "language", "partial_transcript", "started_at", "status", "title"]);
    });
    guest.process_incoming(&envelope).unwrap();
}
