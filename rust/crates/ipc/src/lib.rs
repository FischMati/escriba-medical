//! Protocolo entre la app y el worker de transcripción.
//!
//! El worker es un proceso hijo que habla solo por stdin/stdout con tramas
//! `u32 LE largo || postcard`. No abre puertos: ningún otro proceso del equipo puede
//! hablarle, y en macOS y Windows corre dentro de un sandbox sin acceso a red.

use std::io::{self, Read, Write};

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use zeroize::{ZeroizeOnDrop, Zeroizing};

pub mod process;
#[cfg(windows)]
mod win_sandbox;

/// Tope por trama (un fragmento de 30 s de audio a 16 kHz ocupa ~2 MB).
const MAX_FRAME: usize = 64 * 1024 * 1024;

pub fn write_frame<W: Write, T: Serialize>(w: &mut W, msg: &T) -> io::Result<()> {
    let bytes = Zeroizing::new(postcard::to_stdvec(msg).map_err(io::Error::other)?);
    if bytes.len() > MAX_FRAME {
        return Err(io::Error::other("trama demasiado grande"));
    }
    w.write_all(&(bytes.len() as u32).to_le_bytes())?;
    w.write_all(&bytes)?;
    w.flush()
}

/// `Ok(None)` cuando el otro extremo cerró el canal.
pub fn read_frame<R: Read, T: DeserializeOwned>(r: &mut R) -> io::Result<Option<T>> {
    let mut len = [0u8; 4];
    match r.read_exact(&mut len) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }
    let len = u32::from_le_bytes(len) as usize;
    if len > MAX_FRAME {
        return Err(io::Error::other("trama demasiado grande"));
    }
    let mut buf = Zeroizing::new(vec![0u8; len]);
    r.read_exact(&mut buf)?;
    postcard::from_bytes(&buf).map(Some).map_err(io::Error::other)
}

/// Lleva audio y texto de pacientes: se borra de la memoria al soltarlo, en la app y en el worker.
/// Cada pedido se contesta con un `Result`, con el texto del error si falló.
///
/// La trama lleva el número de orden de cada variante: la app y el worker se compilan siempre juntos.
#[derive(Debug, Serialize, Deserialize, ZeroizeOnDrop)]
pub enum Request {
    /// Carga Qwen3-ASR GGUF + mmproj en llama.cpp (Metal/Vulkan) dentro del sandbox. Contesta `()`.
    LoadQwen3Asr {
        model_path: String,
        mmproj_path: String,
        gpu: bool,
    },
    /// Transcribe un recorte 16 kHz mono usando Qwen3-ASR con idioma y prompt de vocabulario. Contesta `Reading`.
    /// `language` admite varios (`es,en`). Con `max_tokens` en cero solo dice qué idioma oye.
    TranscribeAudio {
        pcm: Vec<f32>,
        language: Option<String>,
        prompt: Option<String>,
        max_tokens: u32,
    },
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Reading {
    pub text: String,
    pub pieces: Vec<String>,
    pub logprobs: Vec<f64>,
    /// Código del idioma en que se escribió el texto.
    pub language: String,
    /// Lo que el modelo oye antes de escribir: el código de cada idioma y `none` (sin voz), con su
    /// probabilidad, de mayor a menor.
    pub heard: Vec<(String, f64)>,
    /// El modelo se quedó repitiendo lo mismo, o no terminó. El texto llega hasta la primera repetición.
    pub looped: bool,
    pub elapsed_ms: u64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_request_is_wiped_from_memory() {
        fn wiped<T: ZeroizeOnDrop>() {}
        wiped::<Request>();
    }

    #[test]
    fn frames_roundtrip_and_eof() {
        let samples = [-1.0_f32, -0.0, 0.25, 1.0];
        let mut buf = Vec::new();
        write_frame(&mut buf, &Request::LoadQwen3Asr { model_path: "m.gguf".into(), mmproj_path: "p.gguf".into(), gpu: true }).unwrap();
        write_frame(&mut buf, &Request::TranscribeAudio {
            pcm: samples.to_vec(),
            language: Some("es,en".into()),
            prompt: Some("Conversación".into()),
            max_tokens: 192,
        })
        .unwrap();

        let mut r = &buf[..];
        assert!(matches!(
            read_frame(&mut r).unwrap(),
            Some(Request::LoadQwen3Asr { ref model_path, ref mmproj_path, gpu: true }) if model_path == "m.gguf" && mmproj_path == "p.gguf"
        ));
        let Some(Request::TranscribeAudio { ref pcm, ref language, ref prompt, max_tokens: 192 }) = read_frame(&mut r).unwrap() else {
            panic!("se esperaba un pedido de transcripción");
        };
        // Bit por bit: la comparación común da por iguales a 0 y -0.
        assert_eq!(pcm.iter().map(|s| s.to_bits()).collect::<Vec<_>>(), samples.map(f32::to_bits));
        assert_eq!((language.as_deref(), prompt.as_deref()), (Some("es,en"), Some("Conversación")));
        assert!(read_frame::<_, Request>(&mut r).unwrap().is_none());
    }
}
