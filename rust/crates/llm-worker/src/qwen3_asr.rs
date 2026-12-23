//! Transcripción multimodal con Qwen3-ASR GGUF vía `llama.cpp` (`mtmd`),
//! con aceleración GPU Metal (macOS/iOS) y Vulkan (Windows/Linux) + prompt de vocabulario.

use std::{ffi::CString, num::NonZeroU32};

use llama_cpp_2::{
    context::{LlamaContext, params::LlamaContextParams},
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
    /// Código del idioma en que se escribió el texto.
    pub language: String,
    /// Lo que el modelo oye antes de escribir: el código de cada idioma y `none` (sin voz), con su probabilidad.
    pub heard: Vec<(String, f64)>,
    /// El modelo se quedó repitiendo lo mismo, o no terminó. El texto llega hasta la primera repetición.
    pub looped: bool,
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
}

/// Lee un recorte tras otro con el mismo contexto. Crear uno por recorte costaba un tercio de cada frase corta.
pub struct Reader<'a> {
    backend: &'a LlamaBackend,
    model: &'a LlamaModel,
    mtmd: &'a mut MtmdContext,
    ctx: Option<LlamaContext<'a>>,
}

impl Qwen3AsrEngine {
    pub fn load(
        backend: &LlamaBackend,
        model_path: &str,
        mmproj_path: &str,
        gpu: bool,
    ) -> Result<Self, String> {
        let model_params = LlamaModelParams::default().with_n_gpu_layers(if gpu { 999 } else { 0 });
        let model = LlamaModel::load_from_file(backend, model_path, &model_params)
            .map_err(|e| format!("no se pudo cargar Qwen3-ASR: {e}"))?;

        let mtmd_params = MtmdContextParams {
            use_gpu: gpu,
            print_timings: false,
            n_threads: threads(),
            media_marker: CString::new(mtmd_default_marker()).expect("marcador válido"),
            image_min_tokens: -1,
            image_max_tokens: -1,
        };
        let mtmd = MtmdContext::init_from_file(mmproj_path, &model, &mtmd_params)
            .map_err(|e| format!("no se pudo cargar mmproj de Qwen3-ASR: {e}"))?;
        if !mtmd.support_audio() {
            return Err("el archivo mmproj cargado no soporta entrada de audio".into());
        }

        Ok(Self { model, mtmd })
    }

    pub fn reader<'a>(&'a mut self, backend: &'a LlamaBackend) -> Reader<'a> {
        Reader { backend, model: &self.model, mtmd: &mut self.mtmd, ctx: None }
    }
}

fn threads() -> i32 {
    std::thread::available_parallelism().map(|n| n.get().min(8)).unwrap_or(4) as i32
}

impl<'a> Reader<'a> {
    /// Un contexto vacío donde entran `tokens`. Se conserva el anterior si alcanza.
    fn context(&mut self, tokens: u32) -> Result<LlamaContext<'a>, String> {
        let needed = tokens.next_multiple_of(256).max(2048).min(self.model.n_ctx_train());
        if let Some(mut ctx) = self.ctx.take().filter(|ctx| ctx.n_ctx() >= needed) {
            ctx.clear_kv_cache();
            return Ok(ctx);
        }
        let params = LlamaContextParams::default()
            .with_n_ctx(NonZeroU32::new(needed))
            .with_n_batch(N_BATCH as u32)
            .with_n_ubatch(256)
            .with_n_threads(threads())
            .with_n_threads_batch(threads());
        self.model
            .new_context(self.backend, params)
            .map_err(|e| format!("no se pudo crear contexto Qwen3-ASR: {e}"))
    }

    /// Transcribe un recorte 16 kHz mono con prompt opcional de vocabulario/contexto.
    ///
    /// `language` es el idioma en que se escribe (`es`), varios posibles (`es,en`: gana el que mejor
    /// se oye) o `auto`. El modelo dice qué idioma oye antes de escribir, y eso se informa siempre.
    /// Con `max_tokens` en cero solo se escucha el idioma, sin escribir nada.
    pub fn transcribe(
        &mut self,
        pcm_16k: &[f32],
        language: Option<&str>,
        prompt: Option<&str>,
        max_tokens: u32,
    ) -> Result<Reading, String> {
        if pcm_16k.is_empty() {
            return Ok(Reading::default());
        }

        let mut prompt_text = build_qwen3_asr_prompt(prompt);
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

        let max_gen = if max_tokens == 0 { 0 } else { max_tokens.clamp(64, 1024) };
        let mut ctx = self.context(chunks.total_tokens() as u32 + HEADER_TOKENS + max_gen)?;
        let pos = chunks
            .eval_chunks(self.mtmd, &mut ctx, 0, 0, N_BATCH as i32, true)
            .map_err(|e| format!("error al evaluar audio Qwen3-ASR: {e}"))?;
        let vocab = self.model.vocab();
        let heard = heard_languages(ctx.get_logits_ith(-1), |name| {
            vocab.tokenize(format!(" {name}").as_bytes(), false, false).first().map(|t| t.0 as usize)
        });
        let output = if max_gen == 0 {
            Reading { heard, ..Reading::default() }
        } else {
            let language = chosen_language(language, &heard);
            Reading { language: language.into(), heard, ..self.write(&mut ctx, pos, language, max_gen)? }
        };
        self.ctx = Some(ctx);
        Ok(output)
    }

    fn write(&self, ctx: &mut LlamaContext<'_>, mut pos: i32, language: &str, max_gen: u32) -> Result<Reading, String> {
        let vocab = self.model.vocab();
        let header = vocab.tokenize(format!(" {}<asr_text>", language_name(language)).as_bytes(), false, true);
        let mut batch = LlamaBatch::new(header.len(), 1);
        for (i, token) in header.iter().enumerate() {
            batch.add(*token, pos, &[0], i + 1 == header.len()).map_err(|e| e.to_string())?;
            pos += 1;
        }
        ctx.decode(&mut batch).map_err(|e| format!("decode Qwen3-ASR: {e}"))?;

        let mut sampler = LlamaSampler::greedy();
        let mut out_bytes: Vec<u8> = Vec::new();
        let mut scores = Vec::new();
        let mut tokens = Vec::new();
        let mut looped = true;
        for _ in 0..max_gen {
            let idx = batch.n_tokens() - 1;
            let token = sampler.sample(ctx, idx);
            sampler.accept(token);
            if vocab.is_eog(token) {
                looped = false;
                break;
            }
            let piece = vocab.token_to_piece(token, true, None);
            out_bytes.extend_from_slice(&piece);
            if out_bytes.ends_with(b"<|im_end|>") {
                let keep = out_bytes.len().saturating_sub(b"<|im_end|>".len());
                out_bytes.truncate(keep);
                looped = false;
                break;
            }
            scores.push((out_bytes.len(), selected_logprob(ctx.get_logits_ith(idx), token.0 as usize)?));
            tokens.push(token.0);
            if let Some(keep) = before_loop(&tokens) {
                scores.truncate(keep);
                out_bytes.truncate(scores.last().map_or(0, |(end, _)| *end));
                break;
            }
            batch.clear();
            batch.add(token, pos, &[0], true).map_err(|e| e.to_string())?;
            pos += 1;
            ctx.decode(&mut batch).map_err(|e| format!("decode Qwen3-ASR: {e}"))?;
        }

        let output = Reading { looped, ..reading(&out_bytes, scores) };
        out_bytes.zeroize();
        Ok(output)
    }
}

/// Idiomas que Qwen3-ASR conoce, con el código corto que usa Escriba.
pub const LANGUAGES: [(&str, &str); 30] = [
    ("es", "Spanish"), ("en", "English"), ("pt", "Portuguese"), ("fr", "French"), ("it", "Italian"), ("de", "German"),
    ("zh", "Chinese"), ("yue", "Cantonese"), ("ar", "Arabic"), ("id", "Indonesian"), ("ko", "Korean"), ("ru", "Russian"),
    ("th", "Thai"), ("vi", "Vietnamese"), ("ja", "Japanese"), ("tr", "Turkish"), ("hi", "Hindi"), ("ms", "Malay"),
    ("nl", "Dutch"), ("sv", "Swedish"), ("da", "Danish"), ("fi", "Finnish"), ("pl", "Polish"), ("cs", "Czech"),
    ("tl", "Filipino"), ("fa", "Persian"), ("el", "Greek"), ("hu", "Hungarian"), ("mk", "Macedonian"), ("ro", "Romanian"),
];

/// Lo que el modelo escribe en lugar de un idioma cuando no oye voz.
const NO_SPEECH: (&str, &str) = ("none", "None");

/// Lugar para el nombre del idioma y `<asr_text>`.
const HEADER_TOKENS: u32 = 16;

fn language_name(code: &str) -> &'static str {
    LANGUAGES.iter().find(|(id, _)| *id == code).unwrap_or(&NO_SPEECH).1
}

/// Probabilidad de cada idioma, y de que no haya voz, en el lugar donde el modelo nombra el idioma.
/// Van de mayor a menor. Se descartan las que no llegan a uno en mil.
fn heard_languages(logits: &[f32], token_of: impl Fn(&str) -> Option<usize>) -> Vec<(String, f64)> {
    let best = logits.iter().copied().fold(f32::NEG_INFINITY, f32::max);
    let total: f64 = logits.iter().map(|&v| f64::from(v - best).exp()).sum();
    let mut heard: Vec<(String, f64)> = LANGUAGES.iter().chain([&NO_SPEECH])
        .filter_map(|(code, name)| {
            let p = f64::from(*logits.get(token_of(name)?)? - best).exp() / total;
            (p >= 0.001).then(|| (code.to_string(), p))
        })
        .collect();
    heard.sort_by(|a, b| b.1.total_cmp(&a.1));
    heard
}

/// El idioma en que se escribe: el pedido, el que mejor se oye entre varios pedidos, o el que mejor se oye de todos.
fn chosen_language(asked: Option<&str>, heard: &[(String, f64)]) -> &'static str {
    let asked: Vec<&'static str> = asked.unwrap_or("").split(',').filter_map(language_code).collect();
    let mut order = heard.iter().filter_map(|(code, _)| language_code(code));
    if asked.is_empty() {
        return order.next().unwrap_or(NO_SPEECH.0);
    }
    order.find(|code| asked.contains(code)).unwrap_or(asked[0])
}

/// El código de Escriba para `es`, `es-AR` o `Spanish`. Nada si Qwen3-ASR no conoce el idioma o se pide `auto`.
fn language_code(asked: &str) -> Option<&'static str> {
    let asked = asked.trim();
    let short = asked.split(['-', '_']).next().unwrap_or(asked);
    LANGUAGES.iter()
        .find(|(id, name)| id.eq_ignore_ascii_case(short) || name.eq_ignore_ascii_case(asked))
        .map(|(id, _)| *id)
}

/// Cuántos fragmentos quedan antes de que el final empiece a repetirse. Nada si no se repite.
/// Alguien puede decir «no, no, no»: hacen falta cuatro vueltas y al menos 24 fragmentos seguidos.
fn before_loop(tokens: &[i32]) -> Option<usize> {
    (1..=tokens.len() / 4).find_map(|period| {
        let turns = 24_usize.div_ceil(period).max(4);
        let start = tokens.len().checked_sub(period * turns)?;
        let tail = &tokens[start..];
        (tail[period..] == tail[..tail.len() - period]).then_some(start + period)
    })
}

/// Construye el prompt oficial de Qwen3-ASR con contexto/vocabulario en `system` y el marcador
/// `<__media__>` en `user` (envuelto automáticamente por `mtmd` con `<|audio_start|>...<|audio_end|>`).
/// Termina justo donde el modelo nombra el idioma que oye.
pub fn build_qwen3_asr_prompt(context_prompt: Option<&str>) -> String {
    let sys = context_prompt.map(str::trim).unwrap_or("");
    let marker = mtmd_default_marker();
    format!("<|im_start|>system\n{sys}<|im_end|>\n<|im_start|>user\n{marker}<|im_end|>\n<|im_start|>assistant\nlanguage")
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
    fn prompt_carries_the_vocabulary_and_stops_where_the_language_goes() {
        let p = build_qwen3_asr_prompt(Some("Clonazepam, Farid, Recoleta"));
        assert!(p.contains("<|im_start|>system\nClonazepam, Farid, Recoleta<|im_end|>"));
        assert!(p.contains("<__media__>"));
        assert!(p.ends_with("<|im_start|>assistant\nlanguage"));
    }

    #[test]
    fn hears_every_language_with_its_probability() {
        // tokens inventados: 0 español, 1 inglés, 2 sin voz, 3 otro texto
        let token = |name: &str| match name { "Spanish" => Some(0), "English" => Some(1), "None" => Some(2), _ => None };
        let heard = heard_languages(&[4.0_f32.ln(), 5.0_f32.ln(), 0.0, f32::NEG_INFINITY], token);
        assert_eq!(heard.iter().map(|(code, _)| code.as_str()).collect::<Vec<_>>(), ["en", "es", "none"]);
        assert!((heard[0].1 - 0.5).abs() < 1e-6 && (heard[2].1 - 0.1).abs() < 1e-6);
    }

    #[test]
    fn writes_in_the_language_asked_or_the_best_heard_of_several() {
        let heard = [("zh".to_string(), 0.6), ("en".to_string(), 0.3), ("es".to_string(), 0.1)];
        assert_eq!(chosen_language(Some("es-AR"), &heard), "es");
        assert_eq!(chosen_language(Some("es,en"), &heard), "en");
        assert_eq!(chosen_language(Some("pt,it"), &heard), "pt");
        assert_eq!(chosen_language(Some("auto"), &heard), "zh");
        assert_eq!(chosen_language(None, &[("none".to_string(), 0.9)]), "none");
        assert_eq!(language_name("es"), "Spanish");
        assert_eq!(language_name("none"), "None");
    }

    #[test]
    fn stops_a_loop_and_keeps_what_was_said_before_it() {
        let mut said = vec![1, 2, 3];
        for _ in 0..5 { said.extend([7, 8, 9, 10, 11]); }
        assert_eq!(before_loop(&said), Some(8));
        assert_eq!(before_loop(&said[..said.len() - 5]), None);
        // «no, no, no, no, no»
        assert_eq!(before_loop(&[5, 4, 5, 4, 5, 4, 5, 4, 5, 4]), None);
        assert_eq!(before_loop(&[6; 24]), Some(1));
        assert_eq!(before_loop(&[]), None);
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
