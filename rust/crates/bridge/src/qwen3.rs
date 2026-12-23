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
        Mutex,
        atomic::{AtomicU64, Ordering},
        mpsc::{self, RecvTimeoutError},
    },
    time::Duration,
};

use escriba_ipc::{
    Request, Response,
    process::{Worker, find_worker},
};

struct LoadedQwen3 {
    worker: Worker,
    ready: Qwen3Ready,
}

#[derive(Debug, Clone)]
pub struct Qwen3Ready {
    pub gpu: bool,
    pub model: String,
    pub n_ctx: u32,
    pub info: String,
    pub sandboxed: bool,
    pub pid: Option<u32>,
}

#[derive(Debug, Clone, Default)]
pub struct Qwen3StatusSnapshot {
    pub loaded: bool,
    pub sandboxed: Option<bool>,
    pub pid: Option<u32>,
    pub model: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct Qwen3Transcript {
    pub text: String,
    pub pieces: Vec<String>,
    pub logprobs: Vec<f64>,
    pub language: String,
    pub heard: Vec<(String, f64)>,
    pub looped: bool,
    pub elapsed_ms: u64,
    pub audio_ms: u64,
}

/// Corta el proceso si pasa `limit` antes de que se suelte lo que devuelve.
fn kill_after(pid: Option<u32>, limit: Duration) -> mpsc::Sender<()> {
    let (armed, released) = mpsc::channel();
    if let Some(pid) = pid {
        std::thread::spawn(move || {
            if released.recv_timeout(limit) == Err(RecvTimeoutError::Timeout) {
                kill_pid(pid);
            }
        });
    }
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

static LOADED: Mutex<Option<LoadedQwen3>> = Mutex::new(None);

// El hilo principal de Electron consulta estos datos de forma síncrona. Nunca
// debe esperar al bloqueo que protege la E/S con el proceso de transcripción.
static READY: Mutex<Option<Qwen3Ready>> = Mutex::new(None);

fn publish_ready(ready: Option<Qwen3Ready>) {
    *READY.lock().unwrap_or_else(|e| e.into_inner()) = ready;
}

/// Cierra el proceso, si había uno: `Worker` lo mata y lo espera al soltarse.
fn close(loaded: &mut Option<LoadedQwen3>) -> bool {
    publish_ready(None);
    loaded.take().is_some()
}

fn next_req_id() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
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
fn ask(worker: &mut Worker, request: &Request, limit: Duration) -> io::Result<Response> {
    let _armed = kill_after(worker.pid(), limit);
    worker.send(request)?;
    worker.recv()
}

fn spawn_and_load(worker_bin: &Path, model_path: &str, mmproj_path: &str, gpu: bool) -> Result<LoadedQwen3, String> {
    let readable = [folder_of(model_path, "Qwen3-ASR")?, folder_of(mmproj_path, "mmproj Qwen3-ASR")?];
    let mut worker = Worker::spawn(worker_bin, &[], &readable)
        .map_err(|e| format!("No se pudo lanzar escriba-llm-worker: {e}"))?;
    let request = Request::LoadQwen3Asr { model_path: model_path.into(), mmproj_path: mmproj_path.into(), gpu };
    match ask(&mut worker, &request, Duration::from_secs(180)) {
        Ok(Response::Ready { model, n_ctx, info }) => {
            let ready = Qwen3Ready { gpu, model, n_ctx, info, sandboxed: worker.sandboxed, pid: worker.pid() };
            Ok(LoadedQwen3 { worker, ready })
        }
        Ok(Response::Error { message, .. }) => Err(message),
        Ok(_) => Err("Respuesta inesperada del worker Qwen3-ASR al cargar".into()),
        Err(e) => Err(format!("El worker Qwen3-ASR no respondió al cargar: {e}")),
    }
}

pub fn load_blocking(
    worker_path: Option<String>,
    model_path: String,
    mmproj_path: String,
    gpu: bool,
) -> Result<Qwen3Ready, String> {
    let bin = resolve_worker_binary(worker_path.as_deref())?;
    let mut guard = LOADED.lock().map_err(|_| "Estado del worker Qwen3-ASR corrupto")?;
    close(&mut guard);

    let loaded = match spawn_and_load(&bin, &model_path, &mmproj_path, gpu) {
        Err(gpu_err) if gpu && !cfg!(target_os = "macos") => {
            // En Windows/Linux si Vulkan/GPU falla al inicializar, reintentar una vez en CPU.
            spawn_and_load(&bin, &model_path, &mmproj_path, false)
                .map_err(|cpu_err| format!("{gpu_err}; fallback CPU también falló: {cpu_err}"))?
        }
        result => result?,
    };

    let ready = loaded.ready.clone();
    *guard = Some(loaded);
    publish_ready(Some(ready.clone()));
    Ok(ready)
}

pub fn transcribe_blocking(
    pcm: Vec<f32>,
    language: Option<String>,
    prompt: Option<String>,
    partial: bool,
    max_tokens: Option<u32>,
) -> Result<Qwen3Transcript, String> {
    let audio_ms = pcm.len() as u64 / 16;
    let request = Request::TranscribeAudio {
        id: next_req_id(),
        pcm,
        language,
        prompt,
        max_tokens: max_tokens.unwrap_or(if partial { 192 } else { 384 }),
    };
    if audio_ms < 80 {
        return Ok(Qwen3Transcript { audio_ms, ..Qwen3Transcript::default() });
    }

    let mut guard = LOADED.lock().map_err(|_| "Estado del worker Qwen3-ASR corrupto")?;
    let loaded = guard.as_mut().ok_or("Qwen3-ASR no está cargado")?;
    // Con aceleración, lo que Yogurt espera antes de dar por colgado a un motor: 4 veces el audio, 30 s como mínimo.
    let limit = if loaded.ready.gpu {
        Duration::from_millis((audio_ms * 4).max(30_000))
    } else {
        Duration::from_secs(if partial { 60 } else { 180 })
    };

    let result = match ask(&mut loaded.worker, &request, limit) {
        Ok(Response::Transcript { text, pieces, logprobs, language, heard, looped, elapsed_ms, .. }) => Ok(Qwen3Transcript {
            text: text.trim().to_string(),
            pieces,
            logprobs,
            language,
            heard,
            looped,
            elapsed_ms,
            audio_ms,
        }),
        Ok(Response::Error { message, .. }) => Err(message),
        Ok(_) => Err("Respuesta inesperada del worker Qwen3-ASR".into()),
        Err(e) => Err(format!("El worker Qwen3-ASR terminó durante la transcripción: {e}")),
    };
    if result.is_err() {
        // Descartar worker caído/colgado para que el próximo intento lo relance limpio.
        close(&mut guard);
    }
    result
}

pub fn unload_blocking() -> bool {
    LOADED.lock().is_ok_and(|mut guard| close(&mut guard))
}

pub fn status_snapshot() -> Qwen3StatusSnapshot {
    let snapshot = READY.lock().unwrap_or_else(|e| e.into_inner());
    match snapshot.as_ref() {
        Some(ready) => Qwen3StatusSnapshot {
            loaded: true,
            sandboxed: Some(ready.sandboxed),
            pid: ready.pid,
            model: Some(ready.model.clone()),
        },
        None => Qwen3StatusSnapshot::default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let out = transcribe_blocking(vec![0.0; 800], Some("es".into()), None, false, None).unwrap();
        assert!(out.text.is_empty());
        assert_eq!(out.audio_ms, 50);
    }

    #[test]
    fn transcribe_without_load_fails_cleanly() {
        let _ = unload_blocking();
        let err = transcribe_blocking(vec![0.0; 16_000], Some("es".into()), None, false, None).unwrap_err();
        assert!(err.contains("no está cargado"));
    }

    #[cfg(unix)]
    #[test]
    fn a_worker_is_killed_only_when_its_time_is_up() {
        use std::os::unix::process::ExitStatusExt;
        let sleeper = || std::process::Command::new("sleep").arg("5").spawn().unwrap();
        let (mut hung, mut done) = (sleeper(), sleeper());
        let _armed = kill_after(Some(hung.id()), Duration::from_millis(50));
        drop(kill_after(Some(done.id()), Duration::from_millis(50)));
        assert_eq!(hung.wait().unwrap().signal(), Some(libc::SIGKILL));
        assert!(done.try_wait().unwrap().is_none());
        done.kill().unwrap();
        done.wait().unwrap();
    }
}
