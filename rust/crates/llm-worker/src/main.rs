//! Worker de Qwen3-ASR (llama.cpp) en un proceso aparte.
//!
//! - Solo stdin/stdout; la app lo lanza en un sandbox sin red.
//! - Logs de llama.cpp descartados (podrían incluir fragmentos del prompt).
//! - El primer pedido carga el modelo. Los demás transcriben, de a uno, hasta que la app cierra el canal.

use std::{
    io::{self, BufReader, BufWriter, Read, Write},
    path::Path,
    time::Instant,
};

use escriba_ipc::{Request, Response, read_frame, write_frame};
use escriba_llm_worker::qwen3_asr::Qwen3AsrEngine;
use llama_cpp_2::llama_backend::LlamaBackend;
use zeroize::Zeroize;

fn main() {
    escriba_core::hardening::harden_process();
    let mut backend = LlamaBackend::init().expect("inicializar llama.cpp");
    backend.void_logs();
    // Falla solo si la app cerró el canal: no queda nadie a quien contestarle.
    let _ = serve(&backend, &mut BufReader::new(io::stdin().lock()), &mut BufWriter::new(io::stdout().lock()));
}

fn serve(backend: &LlamaBackend, input: &mut impl Read, out: &mut impl Write) -> io::Result<()> {
    let Some(Request::LoadQwen3Asr { model_path, mmproj_path, gpu }) = read_frame(input)? else {
        return Ok(());
    };
    let mut engine = match Qwen3AsrEngine::load(backend, &model_path, &mmproj_path, gpu) {
        Ok(engine) => engine,
        Err(message) => return write_frame(out, &Response::Error { id: None, message }),
    };
    let ready = Response::Ready {
        model: Path::new(&model_path).file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
        n_ctx: 4096,
        info: format!("llama.cpp+mtmd (Qwen3-ASR), gpu={gpu}"),
    };
    write_frame(out, &ready)?;

    let mut reader = engine.reader(backend);
    while let Some(Request::TranscribeAudio { id, mut pcm, language, mut prompt, max_tokens }) = read_frame(input)? {
        let started = Instant::now();
        let result = reader.transcribe(&pcm, language.as_deref(), prompt.as_deref(), max_tokens);
        pcm.zeroize();
        prompt.zeroize();
        let response = match result {
            Ok(reading) => Response::Transcript {
                id,
                text: reading.text,
                pieces: reading.pieces,
                logprobs: reading.logprobs,
                language: reading.language,
                heard: reading.heard,
                looped: reading.looped,
                elapsed_ms: started.elapsed().as_millis() as u64,
            },
            Err(message) => Response::Error { id: Some(id), message },
        };
        write_frame(out, &response)?;
    }
    Ok(())
}
