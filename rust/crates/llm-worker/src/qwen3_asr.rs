//! Transcripción multimodal con Qwen3-ASR GGUF vía `llama.cpp` (`mtmd`),
//! con aceleración GPU Metal (macOS/iOS) y Vulkan (Windows/Linux) + prompt de vocabulario.

use std::{ffi::CString, num::NonZeroU32};

use llama_cpp_2::{
    context::params::LlamaContextParams,
    llama_backend::LlamaBackend,
    llama_batch::LlamaBatch,
    model::{LlamaModel, params::LlamaModelParams},
    mtmd::{MtmdBitmap, MtmdContext, MtmdContextParams, MtmdInputText, mtmd_default_marker},
    sampling::LlamaSampler,
};
use zeroize::Zeroize;

const N_BATCH: usize = 512;

#[derive(Debug, Default)]
pub struct Reading {
    pub text: String,
    pub pieces: Vec<String>,
    pub logprobs: Vec<f64>,
}

// Greedy decoding chooses the largest logit. Subtract it before the
// exponentials and read the distribution before the next decode.
fn selected_logprob(logits: &[f32], index: usize) -> Result<f64, String> {
    let best = f64::from(*logits.get(index).ok_or("Token Qwen inválido")?);
    let score = -logits.iter().map(|&v| (f64::from(v) - best).exp()).sum::<f64>().ln();
    if score.is_finite() && score <= 0.0 {
        Ok(score)
    } else {
        Err("Distribución de Qwen inválida".into())
    }
}

// Token boundaries can split a UTF-8 character. Decode it once, retaining
// one confidence observation per token. The language header isn't speech.
fn reading(bytes: &[u8], scores: Vec<(usize, f64)>) -> Reading {
    let raw = String::from_utf8_lossy(bytes);
    let mut result = Reading { text: parse_qwen3_asr_output(&raw), ..Reading::default() };
    if result.text.is_empty() {
        return result;
    }
    let marker = b"<asr_text>";
    let mut start = bytes.windows(marker.len()).position(|s| s == marker)
        .map_or(0, |p| p + marker.len());
    for (end, score) in scores {
        if end <= start || end > bytes.len() {
            continue;
        }
        let slice = &bytes[start..end];
        let used = match std::str::from_utf8(slice) {
            Err(e) if e.error_len().is_none() && end < bytes.len() => e.valid_up_to(),
            _ => slice.len(),
        };
        result.pieces.push(String::from_utf8_lossy(&slice[..used]).into_owned());
        result.logprobs.push(score);
        start += used;
    }
    result
}

pub struct Qwen3AsrEngine {
    model: LlamaModel,
    mtmd: MtmdContext,
    pub gpu: bool,
}

impl Qwen3AsrEngine {
    pub fn load(
        backend: &LlamaBackend,
        model_path: &str,
        mmproj_path: &str,
        gpu: bool,
    ) -> Result<Self, String> {
        let threads = std::thread::available_parallelism()
            .map(|n| n.get().min(8))
            .unwrap_or(4) as i32;
        let model_params = LlamaModelParams::default().with_n_gpu_layers(if gpu { 999 } else { 0 });
        let model = LlamaModel::load_from_file(backend, model_path, &model_params)
            .map_err(|e| format!("no se pudo cargar Qwen3-ASR: {e}"))?;

        let mtmd_params = MtmdContextParams {
            use_gpu: gpu,
            print_timings: false,
            n_threads: threads,
            media_marker: CString::new(mtmd_default_marker()).expect("marcador válido"),
            image_min_tokens: -1,
            image_max_tokens: -1,
        };
        let mtmd = MtmdContext::init_from_file(mmproj_path, &model, &mtmd_params)
            .map_err(|e| format!("no se pudo cargar mmproj de Qwen3-ASR: {e}"))?;
        if !mtmd.support_audio() {
            return Err("el archivo mmproj cargado no soporta entrada de audio".into());
        }

        Ok(Self { model, mtmd, gpu })
    }

    /// Transcribe un recorte 16 kHz mono con idioma opcional y prompt de vocabulario/contexto.
    pub fn transcribe(
        &mut self,
        backend: &LlamaBackend,
        pcm_16k: &[f32],
        language: Option<&str>,
        prompt: Option<&str>,
        max_tokens: u32,
    ) -> Result<Reading, String> {
        if pcm_16k.is_empty() {
            return Ok(Reading::default());
        }

        let mut prompt_text = build_qwen3_asr_prompt(language, prompt);
        let bitmap = MtmdBitmap::from_audio_data(pcm_16k)
            .map_err(|e| format!("error al preparar audio para Qwen3-ASR: {e}"))?;
        let chunks = self
            .mtmd
            .tokenize(
                MtmdInputText {
                    text: prompt_text.clone(),
                    add_special: true,
                    parse_special: true,
                },
                &[&bitmap],
            )
            .map_err(|e| format!("error al tokenizar audio Qwen3-ASR: {e}"))?;
        prompt_text.zeroize();

        let prompt_tokens = chunks.total_tokens();
        let max_gen = max_tokens.clamp(64, 1024);
        let n_ctx = ((prompt_tokens as u32 + max_gen + 255) / 256 * 256)
            .max(2048)
            .min(self.model.n_ctx_train());

        let threads = std::thread::available_parallelism()
            .map(|n| n.get().min(8))
            .unwrap_or(4) as i32;
        let ctx_params = LlamaContextParams::default()
            .with_n_ctx(NonZeroU32::new(n_ctx))
            .with_n_batch(N_BATCH as u32)
            .with_n_ubatch(256)
            .with_n_threads(threads)
            .with_n_threads_batch(threads);
        let mut ctx = self
            .model
            .new_context(backend, ctx_params)
            .map_err(|e| format!("no se pudo crear contexto Qwen3-ASR: {e}"))?;

        let mut pos = chunks
            .eval_chunks(&mut self.mtmd, &mut ctx, 0, 0, N_BATCH as i32, true)
            .map_err(|e| format!("error al evaluar audio Qwen3-ASR: {e}"))?;

        let vocab = self.model.vocab();
        let mut sampler = LlamaSampler::greedy();
        let mut batch = LlamaBatch::new(1, 1);
        let mut out_bytes: Vec<u8> = Vec::new();

        let mut scores = Vec::new();
        for step in 0..max_gen {
            let idx = if step == 0 { -1 } else { 0 };
            let token = sampler.sample(&ctx, idx);
            sampler.accept(token);
            if vocab.is_eog(token) {
                break;
            }
            let piece = vocab.token_to_piece(token, true, None);
            out_bytes.extend_from_slice(&piece);
            if out_bytes.ends_with(b"<|im_end|>") {
                let keep = out_bytes.len().saturating_sub(b"<|im_end|>".len());
                out_bytes.truncate(keep);
                break;
            }
            scores.push((out_bytes.len(), selected_logprob(ctx.get_logits_ith(idx), token.0 as usize)?));
            batch.clear();
            batch.add(token, pos, &[0], true).map_err(|e| e.to_string())?;
            pos += 1;
            ctx.decode(&mut batch).map_err(|e| format!("decode Qwen3-ASR: {e}"))?;
        }

        let output = reading(&out_bytes, scores);
        out_bytes.zeroize();
        Ok(output)
    }
}

/// Mapea códigos cortos de Escriba al nombre de idioma esperado por Qwen3-ASR.
pub fn qwen3_language_name(code: Option<&str>) -> Option<&'static str> {
    match code.map(str::trim).unwrap_or("es") {
        "" | "auto" => None,
        "es" | "es-AR" | "es-ES" | "es-US" | "es-419" | "Spanish" => Some("Spanish"),
        "en" | "en-US" | "en-GB" | "English" => Some("English"),
        "pt" | "pt-BR" | "pt-PT" | "Portuguese" => Some("Portuguese"),
        "fr" | "French" => Some("French"),
        "de" | "German" => Some("German"),
        "it" | "Italian" => Some("Italian"),
        _ => None,
    }
}

/// Construye el prompt oficial de Qwen3-ASR con contexto/vocabulario en `system`,
/// marcador `<__media__>` en `user` (envuelto automáticamente por `mtmd` con `<|audio_start|>...<|audio_end|>`),
/// y prefijo opcional de idioma forzado.
pub fn build_qwen3_asr_prompt(language: Option<&str>, context_prompt: Option<&str>) -> String {
    let sys = context_prompt.map(str::trim).unwrap_or("");
    let marker = mtmd_default_marker();
    let mut s = String::new();
    s.push_str("<|im_start|>system\n");
    s.push_str(sys);
    s.push_str("<|im_end|>\n<|im_start|>user\n");
    s.push_str(marker);
    s.push_str("<|im_end|>\n<|im_start|>assistant\n");
    if let Some(lang) = qwen3_language_name(language) {
        s.push_str("language ");
        s.push_str(lang);
        s.push_str("<asr_text>");
    }
    s
}

/// Limpia el prefijo `language <Idioma><asr_text>` si el modelo corrió en autodetección.
pub fn parse_qwen3_asr_output(raw: &str) -> String {
    let body = match raw.split_once("<asr_text>") {
        Some((_, after)) => after,
        None => raw,
    };
    body.replace("<|im_end|>", "")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    #[test]
    fn confidence_uses_the_chosen_token_without_header_or_utf8_loss() {
        let lp = super::selected_logprob(&[1000.0, 1000.0], 1).unwrap();
        assert!((lp + 2.0_f64.ln()).abs() < 1e-10);
        assert!(super::selected_logprob(&[f32::NAN], 0).is_err());
        let s = "language Spanish<asr_text>sí";
        let n = s.len();
        let r = super::reading(s.as_bytes(), vec![(n - 3, -4.0), (n - 1, -0.1), (n, -0.2)]);
        assert_eq!(r.pieces.concat(), "sí");
        assert_eq!(r.logprobs, vec![-0.1, -0.2]);
        assert_eq!(super::reading(b"", vec![]).logprobs.len(), 0);
    }

    use super::*;

    #[test]
    fn builds_prompt_with_vocabulary_and_forced_spanish() {
        let p = build_qwen3_asr_prompt(Some("es"), Some("Clonazepam, Farid, Recoleta"));
        assert!(p.contains("<|im_start|>system\nClonazepam, Farid, Recoleta<|im_end|>"));
        assert!(p.contains("<__media__>"));
        assert!(p.ends_with("<|im_start|>assistant\nlanguage Spanish<asr_text>"));
    }

    #[test]
    fn strips_language_header_from_autodetect_output() {
        assert_eq!(
            parse_qwen3_asr_output("language Spanish<asr_text>Hola Juan, ¿cómo venís?<|im_end|>"),
            "Hola Juan, ¿cómo venís?"
        );
        assert_eq!(
            parse_qwen3_asr_output("  Bastante bien.  "),
            "Bastante bien."
        );
    }
}
