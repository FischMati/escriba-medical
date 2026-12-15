//! record: both tracks until stop (or end of input). All audio work happens on one thread, so tracks, pause and
//! rebuilds never race (the Mac helper's work queue).
use std::path::Path;
use std::sync::mpsc::RecvTimeoutError;
use crate::bounded;
use std::time::{Duration, Instant};

use crate::mix::Mix;
use crate::out::{self, log};
use crate::track::Track;
use crate::win::{self, Clock, Ev, StartError, Stream};

/// device changes come in bursts; rebuild once they settle
const SETTLE: Duration = Duration::from_millis(300);

pub struct Options {
    pub part: u32,
    pub start_ms: f64,
    pub mic: Option<String>,
    pub mic_muted: bool,
    pub speech: bool,
}

struct Recorder {
    me: Track,
    them: Track,
    mic: Option<Stream>,
    /// one stream per output; more than one is mixed
    sys: Vec<Stream>,
    mix: Option<Mix>,
    paused: bool,
    mic_muted: bool,
    mic_generation: u64,
    mic_from: Option<f64>,
    start_ms: f64,
    /// the microphone the person chose (its ID); None is Auto, Windows' default input, followed as it changes
    mic_uid: Option<String>,
    mic_rebuild: Option<Instant>,
    sys_rebuild: Option<Instant>,
    tx: bounded::Sender<Ev>,
    clock: Clock,
}

pub fn run(dir: &Path, o: Options) -> i32 {
    win::com();
    let clock = Clock::new();
    // Unos 27 s con tres fuentes de paquetes de 10 ms. Si se llena, terminar
    // el tramo guardado y dejar que la aplicación reanude con otro archivo.
    let (tx, rx) = bounded::channel::<Ev>(8192);
    let mut r = Recorder {
        me: Track::new("me", dir, o.part, o.start_ms),
        them: Track::new("them", dir, o.part, o.start_ms),
        mic: None,
        sys: Vec::new(),
        mix: None,
        paused: false,
        mic_muted: o.mic_muted,
        mic_generation: 0,
        mic_from: None,
        start_ms: o.start_ms,
        mic_uid: o.mic,
        mic_rebuild: None,
        sys_rebuild: None,
        tx: tx.clone(),
        clock,
    };
    r.start(o.speech);
    let _watch = win::watch(tx.clone());
    {
        let tx = tx.clone();
        std::thread::spawn(move || {
            let mut line = String::new();
            loop {
                line.clear();
                match std::io::stdin().read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        let c = line.trim();
                        if !c.is_empty() {
                            let _ = tx.send(Ev::Cmd(c.to_string()));
                        }
                    }
                }
            }
            // Yogurt closed the pipe (quit or crashed): keep what we have
            let _ = tx.send(Ev::Eof);
        });
    }
    let tick = Duration::from_millis(100);
    let mut next_level = Instant::now() + tick;
    loop {
        let now = Instant::now();
        let mut due = next_level;
        for d in [r.mic_rebuild, r.sys_rebuild].into_iter().flatten() {
            due = due.min(d);
        }
        match rx.recv_timeout(due.saturating_duration_since(now)) {
            Ok(Ev::Mic(b, generation, heard)) => {
                if !r.paused && !r.mic_muted && generation == r.mic_generation {
                    let skip = match (r.mic_from, heard) {
                        (Some(from), Some(at)) => ((from - at) * 48.0).ceil() as usize,
                        (Some(_), None) => b.len(),
                        (None, _) => 0,
                    };
                    if skip < b.len() {
                        r.me.append(&b[skip..], None, r.clock.now_ms())
                    }
                }
            }
            Ok(Ev::Sys(lane, b, heard)) => {
                if !r.paused {
                    let now = r.clock.now_ms();
                    match &mut r.mix {
                        Some(m) => {
                            if let Some((s, at)) = m.push(lane, &b, heard) {
                                r.them.append(&s, Some(at), now)
                            }
                        }
                        None => r.them.append(&b, Some(heard), now),
                    }
                }
            }
            Ok(Ev::MicLost(generation)) => { if generation == r.mic_generation { r.mic.take(); r.schedule_mic(SETTLE) } }
            Ok(Ev::SysLost) => r.sys_rebuild = Some(Instant::now() + SETTLE),
            Ok(Ev::Default(true)) => r.sys_rebuild = Some(Instant::now() + SETTLE),
            // Auto follows Windows' input; a chosen mic stays put
            Ok(Ev::Default(false)) => {
                if r.mic_uid.is_none() {
                    r.schedule_mic(SETTLE)
                }
            }
            // a chosen mic unplugged: back to Auto
            Ok(Ev::Devices) => {
                if let Some(uid) = &r.mic_uid {
                    if win::mic_device(uid).is_none() {
                        r.schedule_mic(SETTLE)
                    }
                }
            }
            Ok(Ev::Cmd(c)) => {
                if r.command(&c) {
                    break;
                }
            }
            Ok(Ev::Eof) | Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) if tx.overflowed() => break,
            Err(RecvTimeoutError::Timeout) => {}
        }
        if out::broken() {
            break;
        }
        let now = Instant::now();
        if r.mic_rebuild.is_some_and(|d| d <= now) {
            r.mic_rebuild = None;
            r.rebuild_mic();
        }
        if r.sys_rebuild.is_some_and(|d| d <= now) {
            r.sys_rebuild = None;
            r.rebuild_system();
        }
        if now >= next_level {
            next_level = now + tick;
            if r.mic_muted && !r.paused { r.me.pad_to((r.clock.now_ms() * 48.0) as i64); }
            let (me, them) = if r.paused { (0.0, 0.0) } else { (r.me.level(), r.them.level()) };
            out::level(me, them);
        }
    }
    r.finish();
    if tx.overflowed() {
        log("La salida de audio se bloqueó. Se guardó el tramo disponible.");
        return 1;
    }
    0
}

impl Recorder {
    fn start(&mut self, speech: bool) {
        self.me.open_writer();
        self.them.open_writer();
        if speech {
            log("speech: this build uses Whisper for live words");
            out::send("{\"t\":\"speech-off\"}", None);
        }
        // a remembered mic that isn't here today: Auto, quietly (nothing was lost mid-meeting)
        if let Some(uid) = &self.mic_uid {
            if win::mic_device(uid).is_none() {
                log("the chosen microphone isn't here: using the computer's");
                self.mic_uid = None;
            }
        }
        self.start_mic(false);
        self.report_mic();
        self.start_system();
    }

    /// The chosen mic, else the default; false when neither records. gone: tell the picker when the chosen one failed
    fn start_mic(&mut self, gone: bool) -> bool {
        self.mic_generation += 1;
        match win::start_mic(self.mic_uid.clone(), self.tx.clone(), self.mic_generation, self.clock) {
            Ok(s) => {
                self.mic = Some(s);
                return true;
            }
            Err(StartError::Denied) => {
                log("no microphone access: allow it in Settings, Privacy & security, Microphone (Let desktop apps access your microphone)");
                out::warn("no-mic");
                return false;
            }
            Err(e) => log(&format!("microphone failed: {e:?}")),
        }
        if self.mic_uid.is_some() {
            // the chosen mic can't be recorded from: Auto, and the picker is told
            self.mic_uid = None;
            if gone {
                out::warn("mic-gone");
            }
            if let Ok(s) = win::start_mic(None, self.tx.clone(), self.mic_generation, self.clock) {
                self.mic = Some(s);
                return true;
            }
        }
        log("recording without the microphone");
        false
    }

    fn start_system(&mut self) {
        match win::start_system(self.tx.clone(), self.clock) {
            Ok(s) => {
                self.sys = s;
                self.new_mix();
            }
            Err(e) => {
                log(&format!("system audio failed: {e:?}"));
                out::warn("no-system-audio");
            }
        }
    }

    /// A fresh mix of the outputs recording now (none for one)
    fn new_mix(&mut self) {
        self.mix = (self.sys.len() > 1).then(|| Mix::new(self.sys.len()));
    }

    fn schedule_mic(&mut self, after: Duration) {
        self.mic_rebuild = Some(Instant::now() + after);
    }

    fn rebuild_system(&mut self) {
        for s in self.sys.drain(..) {
            s.stop();
        }
        self.them.resync();
        self.start_system();
        out::warn("device-changed");
    }

    /// A new stream on the chosen mic (or the default). The time in between is silence in me.ogg, so it stays on meeting time.
    fn rebuild_mic(&mut self) {
        if let Some(uid) = &self.mic_uid {
            if win::mic_device(uid).is_none() {
                log("the chosen microphone went away: using the computer's");
                self.mic_uid = None;
                out::warn("mic-gone");
            }
        }
        if let Some(s) = self.mic.take() {
            s.stop();
        }
        self.me.resync();
        if !self.start_mic(true) {
            log("microphone lost");
        }
        out::warn("device-changed");
        self.report_mic();
    }

    /// Which mic records now, for the picker: the chosen one, or Auto with the default's name
    fn report_mic(&self) {
        let dev = match &self.mic_uid {
            Some(u) => win::mic_device(u),
            None => win::default_input(),
        };
        let name = dev.as_ref().and_then(win::friendly_name);
        out::mic(self.mic_uid.as_deref(), name.as_deref());
    }

    /// mic ID, or mic auto: switch now, without stopping the recording. An unknown mic changes nothing.
    fn choose_mic(&mut self, arg: &str) {
        let uid = if arg == "auto" { None } else { Some(arg.to_string()) };
        if let Some(u) = &uid {
            if win::mic_device(u).is_none() {
                log(&format!("no microphone {u} here"));
                self.report_mic();
                return;
            }
        }
        if uid == self.mic_uid && self.mic.is_some() {
            self.report_mic();
            return;
        }
        self.mic_uid = uid;
        if let Some(s) = self.mic.take() {
            s.stop();
        }
        self.me.resync();
        if !self.start_mic(true) {
            log("microphone lost");
        }
        out::warn("device-changed");
        self.report_mic();
    }

    /// true: stop
    fn command(&mut self, c: &str) -> bool {
        match c {
            "pause" => {
                self.paused = true;
                self.me.flush_pending();
                self.them.flush_pending();
            }
            "resume" => {
                self.paused = false;
                self.me.resync();
                self.them.resync();
                self.new_mix();
            }
            _ if c.starts_with("mute ") || c.starts_with("unmute ") => {
                let Some((action, id)) = c.split_once(' ') else { return false };
                let Ok(id) = id.parse::<u32>() else { return false };
                let off = action == "mute";
                let boundary = (self.start_ms + self.clock.now_ms().max(self.me.pts as f64 / 48.0)).ceil() - self.start_ms;
                let changing = off != self.mic_muted;
                if changing {
                    self.me.resync();
                    self.me.level();
                    self.mic_muted = off || self.mic.is_none();
                    if !self.mic_muted { self.mic_from = Some(boundary); }
                    if !off && self.mic.is_none() { self.schedule_mic(SETTLE); }
                }
                out::send(&format!(r#"{{"t":"mic-muted","id":{id},"muted":{},"ms":{}}}"#, self.mic_muted, (self.start_ms + boundary).ceil()), None);
                if changing { self.me.pad_to((boundary * 48.0).ceil() as i64); }
            }
            "stop" => return true,
            _ if c.starts_with("mic ") => self.choose_mic(c[4..].trim()),
            _ => log(&format!("unknown command: {c}")),
        }
        false
    }

    fn finish(&mut self) {
        if self.mic_muted { self.me.pad_to((self.clock.now_ms() * 48.0) as i64); }
        if let Some(s) = self.mic.take() {
            s.stop();
        }
        for s in self.sys.drain(..) {
            s.stop();
        }
        self.me.flush_pending();
        self.them.flush_pending();
        // both files end together, so they stay the same length
        let end = self.me.pts.max(self.them.pts);
        self.me.pad_to(end);
        self.them.pad_to(end);
        self.me.finish();
        self.them.finish();
    }
}
