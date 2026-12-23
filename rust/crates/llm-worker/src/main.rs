//! Worker de Qwen3-ASR (llama.cpp) en un proceso aparte.
//!
//! - Solo stdin/stdout; la app lo lanza en un sandbox sin red.
//! - Logs de llama.cpp descartados (podrían incluir fragmentos del prompt).
//! - El primer pedido carga el modelo. Los demás transcriben, de a uno, hasta que la app cierra el canal.

use std::io::{self, BufReader, BufWriter, Read, Write};

use escriba_ipc::{Request, read_frame, write_frame};
use escriba_llm_worker::qwen3_asr::Qwen3AsrEngine;
use llama_cpp_2::llama_backend::LlamaBackend;

fn main() {
    escriba_core::hardening::harden_process();
    let mut backend = LlamaBackend::init().expect("inicializar llama.cpp");
    backend.void_logs();
    // Falla solo si la app cerró el canal: no queda nadie a quien contestarle.
    let _ = serve(&backend, &mut BufReader::new(io::stdin().lock()), &mut BufWriter::new(io::stdout().lock()));
}

fn serve(backend: &LlamaBackend, input: &mut impl Read, out: &mut impl Write) -> io::Result<()> {
    let Some(Request::LoadQwen3Asr { ref model_path, ref mmproj_path, gpu }) = read_frame(input)? else {
        return Ok(());
    };
    let loaded = Qwen3AsrEngine::load(backend, model_path, mmproj_path, gpu);
    write_frame(out, &loaded.as_ref().map(|_| ()))?;
    let Ok(mut engine) = loaded else {
        return Ok(());
    };

    let mut reader = engine.reader(backend);
    while let Some(Request::TranscribeAudio { ref pcm, ref language, ref prompt, max_tokens }) = read_frame(input)? {
        write_frame(out, &reader.transcribe(pcm, language.as_deref(), prompt.as_deref(), max_tokens))?;
    }
    Ok(())
}
