//! Gestión del sidecar aislado `escriba-llm-worker` en modo Qwen3-ASR 1.7B (`llama.cpp` + `mtmd`).
//!
//! - Lanza el worker a través de `escriba_ipc::process::Worker::spawn` (macOS `sandbox-exec` / Windows AppContainer sin red).
//! - Serializa el acceso al worker detrás de un `Mutex` para que las pistas `me` y `them` puedan encolarse concurrentemente sin mezclar tramas Postcard.
//! - Watchdog de seguridad para cortar pedidos colgados.
//! - Descarga explícita (`unload`) al cerrar grabación para liberar ~2,5 GB antes del resumen en PCs de 16 GB.

use std::{
    io,
    path::{Path, PathBuf},
    sync::{
        Mutex, MutexGuard,
        mpsc::{self, RecvTimeoutError},
    },
    time::Duration,
};

use escriba_ipc::{
    Reading, Request,
    process::{Worker, find_worker},
};
use napi::bindgen_prelude::Float32Array;
use napi_derive::napi;
use serde::de::DeserializeOwned;

#[napi(object)]
pub struct Qwen3LoadOpts {
    pub worker_path: Option<String>,
    pub model_path: String,
    pub mmproj_path: String,
    pub gpu: Option<bool>,
}

#[napi(object)]
#[derive(Clone)]
pub struct Qwen3ReadyInfo {
    pub gpu: bool,
    pub model: String,
    pub n_ctx: u32,
    pub info: String,
    pub sandboxed: bool,
    pub pid: u32,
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
#[derive(Default)]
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
#[derive(Default)]
pub struct Qwen3Status {
    pub loaded: bool,
    pub sandboxed: Option<bool>,
    pub pid: Option<u32>,
    pub model: Option<String>,
}

/// Corta el proceso si pasa `limit` antes de que se suelte lo que devuelve.
fn kill_after(pid: u32, limit: Duration) -> mpsc::Sender<()> {
    let (armed, released) = mpsc::channel();
    std::thread::spawn(move || {
        if released.recv_timeout(limit) == Err(RecvTimeoutError::Timeout) {
            kill_pid(pid);
        }
    });
    armed
}

fn kill_pid(pid: u32) {
    #[cfg(unix)]
    unsafe {
        libc::kill(pid as i32, libc::SIGKILL);
    }
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::{
            Foundation::CloseHandle,
            System::Threading::{OpenProcess, PROCESS_TERMINATE, TerminateProcess},
        };
        let h = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if !h.is_null() {
            TerminateProcess(h, 1);
            CloseHandle(h);
        }
    }
}

static LOADED: Mutex<Option<Worker>> = Mutex::new(None);

// El hilo principal de Electron consulta estos datos de forma síncrona. Nunca
// debe esperar al bloqueo que protege la E/S con el proceso de transcripción.
// Cambian solo con ese bloqueo tomado: son siempre los del proceso cargado.
static READY: Mutex<Option<Qwen3ReadyInfo>> = Mutex::new(None);

fn ready() -> MutexGuard<'static, Option<Qwen3ReadyInfo>> {
    READY.lock().unwrap_or_else(|e| e.into_inner())
}

/// Cierra el proceso, si había uno: `Worker` lo mata y lo espera al soltarse.
fn close(loaded: &mut Option<Worker>) -> bool {
    *ready() = None;
    loaded.take().is_some()
}

fn resolve_worker_binary(explicit: Option<&str>) -> Result<PathBuf, String> {
    if let Some(p) = explicit.filter(|s| !s.trim().is_empty()) {
        let path = PathBuf::from(p);
        if path.is_file() {
            return Ok(path);
        }
        return Err(format!("No se encontró el binario del worker en {}", path.display()));
    }
    find_worker("escriba-llm-worker")
        .ok_or_else(|| "No se encontró escriba-llm-worker. Compilalo con `pnpm native`.".to_string())
}

/// La carpeta de un archivo que el worker tiene que poder leer.
fn folder_of<'a>(path: &'a str, label: &str) -> Result<&'a Path, String> {
    let file = Path::new(path);
    match file.parent() {
        Some(folder) if file.is_file() => Ok(folder),
        _ => Err(format!("Falta el archivo de {label}: {path}")),
    }
}

/// Manda un pedido y espera la respuesta. Si no llega en `limit`, corta el proceso.
fn ask<T: DeserializeOwned>(worker: &mut Worker, request: &Request, limit: Duration) -> io::Result<Result<T, String>> {
    let _armed = kill_after(worker.pid(), limit);
    worker.send(request)?;
    worker.recv()
}

fn spawn_and_load(worker_bin: &Path, model_path: &str, mmproj_path: &str, gpu: bool) -> Result<(Worker, Qwen3ReadyInfo), String> {
    let readable = [folder_of(model_path, "Qwen3-ASR")?, folder_of(mmproj_path, "mmproj Qwen3-ASR")?];
    let mut worker = Worker::spawn(worker_bin, &[], &readable)
        .map_err(|e| format!("No se pudo lanzar escriba-llm-worker: {e}"))?;
    let request = Request::LoadQwen3Asr { model_path: model_path.into(), mmproj_path: mmproj_path.into(), gpu };
    ask::<()>(&mut worker, &request, Duration::from_secs(180))
        .map_err(|e| format!("El worker Qwen3-ASR no respondió al cargar: {e}"))??;
    let info = Qwen3ReadyInfo {
        gpu,
        model: Path::new(model_path).file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
        n_ctx: 4096,
        info: format!("llama.cpp+mtmd (Qwen3-ASR), gpu={gpu}"),
        sandboxed: worker.sandboxed,
        pid: worker.pid(),
    };
    Ok((worker, info))
}

pub fn load_blocking(opts: Qwen3LoadOpts) -> Result<Qwen3ReadyInfo, String> {
    let bin = resolve_worker_binary(opts.worker_path.as_deref())?;
    let gpu = opts.gpu.unwrap_or(true);
    let mut guard = LOADED.lock().map_err(|_| "Estado del worker Qwen3-ASR corrupto")?;
    close(&mut guard);

    let (worker, info) = match spawn_and_load(&bin, &opts.model_path, &opts.mmproj_path, gpu) {
        Err(gpu_err) if gpu && !cfg!(target_os = "macos") => {
            // En Windows/Linux si Vulkan/GPU falla al inicializar, reintentar una vez en CPU.
            spawn_and_load(&bin, &opts.model_path, &opts.mmproj_path, false)
                .map_err(|cpu_err| format!("{gpu_err}; fallback CPU también falló: {cpu_err}"))?
        }
        result => result?,
    };

    *guard = Some(worker);
    *ready() = Some(info.clone());
    Ok(info)
}

pub fn transcribe_blocking(opts: Qwen3TranscribeOpts) -> Result<Qwen3TranscriptResult, String> {
    let audio_ms = opts.pcm.len() as u64 / 16;
    let partial = opts.partial.unwrap_or(false);
    let request = Request::TranscribeAudio {
        pcm: opts.pcm.to_vec(),
        language: opts.language,
        prompt: opts.prompt,
        max_tokens: opts.max_tokens.unwrap_or(if partial { 192 } else { 384 }),
    };
    if audio_ms < 80 {
        return Ok(Qwen3TranscriptResult { audio_ms: audio_ms as f64, ..Default::default() });
    }

    let mut guard = LOADED.lock().map_err(|_| "Estado del worker Qwen3-ASR corrupto")?;
    let worker = guard.as_mut().ok_or("Qwen3-ASR no está cargado")?;
    // Con aceleración, lo que Yogurt espera antes de dar por colgado a un motor: 4 veces el audio, 30 s como mínimo.
    let limit = if ready().as_ref().is_some_and(|info| info.gpu) {
        Duration::from_millis((audio_ms * 4).max(30_000))
    } else {
        Duration::from_secs(if partial { 60 } else { 180 })
    };

    let read = ask::<Reading>(worker, &request, limit)
        .unwrap_or_else(|e| Err(format!("El worker Qwen3-ASR terminó durante la transcripción: {e}")));
    if read.is_err() {
        // Descartar worker caído/colgado para que el próximo intento lo relance limpio.
        close(&mut guard);
    }
    let read = read?;
    Ok(Qwen3TranscriptResult {
        text: read.text,
        pieces: read.pieces,
        logprobs: read.logprobs,
        language: read.language,
        heard: read.heard.into_iter().map(|(language, probability)| Qwen3Heard { language, probability }).collect(),
        looped: read.looped,
        elapsed_ms: read.elapsed_ms as f64,
        audio_ms: audio_ms as f64,
    })
}

pub fn unload_blocking() -> bool {
    LOADED.lock().is_ok_and(|mut guard| close(&mut guard))
}

pub fn status_snapshot() -> Qwen3Status {
    match ready().as_ref() {
        Some(info) => Qwen3Status {
            loaded: true,
            sandboxed: Some(info.sandboxed),
            pid: Some(info.pid),
            model: Some(info.model.clone()),
        },
        None => Qwen3Status::default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn silence(samples: usize) -> Qwen3TranscribeOpts {
        Qwen3TranscribeOpts {
            pcm: vec![0.0; samples].into(),
            language: Some("es".into()),
            prompt: None,
            partial: None,
            max_tokens: None,
        }
    }

    #[test]
    fn status_does_not_wait_for_worker_io() {
        let guard = LOADED.lock().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let reader = std::thread::spawn(move || { let _ = tx.send(status_snapshot()); });
        let result = rx.recv_timeout(Duration::from_secs(2));
        drop(guard);
        reader.join().unwrap();
        assert!(result.is_ok());
    }

    #[test]
    fn short_pcm_returns_empty_without_worker() {
        let out = transcribe_blocking(silence(800)).unwrap();
        assert!(out.text.is_empty());
        assert_eq!(out.audio_ms, 50.0);
    }

    #[test]
    fn transcribe_without_load_fails_cleanly() {
        let _ = unload_blocking();
        let err = transcribe_blocking(silence(16_000)).err().unwrap();
        assert!(err.contains("no está cargado"));
    }

    #[cfg(unix)]
    #[test]
    fn a_worker_is_killed_only_when_its_time_is_up() {
        use std::os::unix::process::ExitStatusExt;
        let sleeper = || std::process::Command::new("sleep").arg("5").spawn().unwrap();
        let (mut hung, mut done) = (sleeper(), sleeper());
        let _armed = kill_after(hung.id(), Duration::from_millis(50));
        drop(kill_after(done.id(), Duration::from_millis(50)));
        assert_eq!(hung.wait().unwrap().signal(), Some(libc::SIGKILL));
        assert!(done.try_wait().unwrap().is_none());
        done.kill().unwrap();
        done.wait().unwrap();
    }
}
