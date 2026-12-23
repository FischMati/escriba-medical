//! Cifrado de pistas de audio en disco por bloques AEAD de 64 KB (XChaCha20-Poly1305)
//! con búsqueda O(1) para streaming HTTP `Range` (`206 Partial Content`) en `AUDIO_SCHEME`.
//!
//! Formato binario en disco (`.enc`):
//!   [0..8]   MAGIC = b"ESCAUD01"
//!   [8..12]  chunk_size (u32 LE, default 65536)
//!   [12..20] plain_size (u64 LE, largo exacto en claro)
//!   [20..24] ext_len (u32 LE, <= 8)
//!   [24..32] ext ASCII padded con 0 ("m4a", "ogg", "wav")
//!   [32..48] file_salt ([u8; 16], único por archivo)
//!   [48..]   bloques secuenciales: cada bloque = nonce(24) || ct(chunk_len) || tag(16)
//!            con AAD = b"escriba/v2/audio-chunk\0" || file_salt || idx(u64 LE) || is_last(u8)

use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom, Write},
    path::Path,
};

use escriba_core::crypto::{self, SecretKey};
use zeroize::Zeroizing;

pub const MAGIC: &[u8; 8] = b"ESCAUD01";
pub const HEADER_LEN: u64 = 48;
pub const DEFAULT_CHUNK_SIZE: u32 = 65_536;
const AEAD_OVERHEAD: usize = 24 + 16; // XChaCha20 nonce (24) + Poly1305 tag (16)

#[derive(Debug, Clone)]
pub struct AudioEncHeader {
    pub chunk_size: u32,
    pub plain_size: u64,
    pub ext: String,
    pub file_salt: [u8; 16],
}

/// Todo lo que hace falta para sellar o abrir un bloque sale de la cabecera.
impl AudioEncHeader {
    fn file_key(&self, master_audio_key: &SecretKey) -> SecretKey {
        crypto::hkdf(
            Some(&self.file_salt),
            master_audio_key.expose(),
            b"escriba/v2/audio-file",
        )
    }

    fn total_chunks(&self) -> u64 {
        self.plain_size.div_ceil(u64::from(self.chunk_size))
    }

    /// Bytes en claro del bloque `index`: todos están llenos, salvo el último.
    fn chunk_len(&self, index: u64) -> usize {
        let step = u64::from(self.chunk_size);
        (self.plain_size - index * step).min(step) as usize
    }

    fn chunk_aad(&self, index: u64) -> [u8; 23 + 16 + 8 + 1] {
        let is_last = index + 1 == self.total_chunks();
        let mut aad = [0u8; 23 + 16 + 8 + 1];
        aad[0..23].copy_from_slice(b"escriba/v2/audio-chunk\0");
        aad[23..39].copy_from_slice(&self.file_salt);
        aad[39..47].copy_from_slice(&index.to_le_bytes());
        aad[47] = u8::from(is_last);
        aad
    }

    fn open_chunk(&self, fkey: &SecretKey, index: u64, sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>, String> {
        crypto::open(fkey, &self.chunk_aad(index), sealed)
            .map_err(|_| "Error autenticando bloque de audio cifrado".to_string())
    }
}

fn encode_header(h: &AudioEncHeader) -> Result<[u8; HEADER_LEN as usize], String> {
    let ext_bytes = h.ext.as_bytes();
    if ext_bytes.is_empty() || ext_bytes.len() > 8 {
        return Err("Extensión de audio inválida".into());
    }
    let mut buf = [0u8; HEADER_LEN as usize];
    buf[0..8].copy_from_slice(MAGIC);
    buf[8..12].copy_from_slice(&h.chunk_size.to_le_bytes());
    buf[12..20].copy_from_slice(&h.plain_size.to_le_bytes());
    buf[20..24].copy_from_slice(&(ext_bytes.len() as u32).to_le_bytes());
    buf[24..24 + ext_bytes.len()].copy_from_slice(ext_bytes);
    buf[32..48].copy_from_slice(&h.file_salt);
    Ok(buf)
}

pub fn read_header(enc_path: &Path) -> Result<AudioEncHeader, String> {
    open_encrypted(enc_path).map(|(_, header)| header)
}

/// Abre el archivo y lee su cabecera. Lo que sigue por leer es el primer bloque.
fn open_encrypted(enc_path: &Path) -> Result<(File, AudioEncHeader), String> {
    let mut f = File::open(enc_path).map_err(|e| format!("No se pudo abrir audio cifrado: {e}"))?;
    let mut buf = [0u8; HEADER_LEN as usize];
    f.read_exact(&mut buf)
        .map_err(|e| format!("Cabecera de audio cifrado incompleta: {e}"))?;
    if &buf[0..8] != MAGIC {
        return Err("Archivo de audio cifrado con formato inválido".into());
    }
    let chunk_size = u32::from_le_bytes(buf[8..12].try_into().unwrap());
    if chunk_size == 0 || chunk_size > 4 * 1024 * 1024 {
        return Err("Tamaño de bloque de audio inválido".into());
    }
    let plain_size = u64::from_le_bytes(buf[12..20].try_into().unwrap());
    let ext_len = u32::from_le_bytes(buf[20..24].try_into().unwrap()) as usize;
    if ext_len == 0 || ext_len > 8 {
        return Err("Extensión de audio inválida en cabecera".into());
    }
    let ext = std::str::from_utf8(&buf[24..24 + ext_len])
        .map_err(|_| "Extensión de audio corrupta".to_string())?
        .to_string();
    let file_salt = buf[32..48].try_into().unwrap();
    Ok((f, AudioEncHeader { chunk_size, plain_size, ext, file_salt }))
}

/// Cifra los `plain_size` bytes de `plain` a `enc_path` (atómico).
pub fn encrypt(
    master_audio_key: &SecretKey,
    mut plain: impl Read,
    plain_size: u64,
    ext: &str,
    enc_path: &Path,
) -> Result<(), String> {
    if let Some(parent) = enc_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let header = AudioEncHeader {
        chunk_size: DEFAULT_CHUNK_SIZE,
        plain_size,
        ext: ext.to_ascii_lowercase(),
        file_salt: crypto::random_array()?,
    };
    let fkey = header.file_key(master_audio_key);
    let tmp = enc_path.with_extension("enc.tmp");
    let written = (|| -> Result<(), String> {
        let mut out = File::create(&tmp).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
        }
        out.write_all(&encode_header(&header)?)
            .map_err(|e| e.to_string())?;
        let mut buf = Zeroizing::new(vec![0u8; DEFAULT_CHUNK_SIZE as usize]);
        for idx in 0..header.total_chunks() {
            let chunk = &mut buf[..header.chunk_len(idx)];
            plain
                .read_exact(chunk)
                .map_err(|e| format!("Error leyendo audio plano: {e}"))?;
            let sealed = crypto::seal(&fkey, &header.chunk_aad(idx), chunk)?;
            out.write_all(&sealed).map_err(|e| e.to_string())?;
        }
        out.sync_all().map_err(|e| e.to_string())
    })();
    let done = written.and_then(|()| fs::rename(&tmp, enc_path).map_err(|e| e.to_string()));
    if done.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    done
}

/// Cifra `plain_path` a `enc_path` y devuelve su tamaño en claro.
pub fn encrypt_file(
    master_audio_key: &SecretKey,
    plain_path: &Path,
    enc_path: &Path,
    ext: &str,
) -> Result<u64, String> {
    let plain_size = fs::metadata(plain_path)
        .map_err(|e| format!("Audio plano inexistente: {e}"))?
        .len();
    let plain = File::open(plain_path).map_err(|e| e.to_string())?;
    encrypt(master_audio_key, plain, plain_size, ext, enc_path)?;
    Ok(plain_size)
}

/// Descifra exactamente el rango inclusivo `[start..=end]` en O(1) seek leyendo solo los bloques necesarios.
pub fn decrypt_range(
    master_audio_key: &SecretKey,
    enc_path: &Path,
    start: u64,
    end: u64,
) -> Result<Vec<u8>, String> {
    let (mut f, header) = open_encrypted(enc_path)?;
    let stop = end.saturating_add(1).min(header.plain_size);
    if start >= stop {
        return Ok(Vec::new());
    }
    let fkey = header.file_key(master_audio_key);
    let step = u64::from(header.chunk_size);
    let first_chunk = start / step;
    f.seek(SeekFrom::Start(HEADER_LEN + first_chunk * (step + AEAD_OVERHEAD as u64)))
        .map_err(|e| e.to_string())?;
    let mut out = Vec::with_capacity((stop - start) as usize);
    for idx in first_chunk..stop.div_ceil(step) {
        let mut sealed = vec![0u8; header.chunk_len(idx) + AEAD_OVERHEAD];
        f.read_exact(&mut sealed)
            .map_err(|e| format!("Bloque de audio cifrado truncado: {e}"))?;
        let plain = header.open_chunk(&fkey, idx, &sealed)?;
        let chunk_start = idx * step;
        let from = start.saturating_sub(chunk_start) as usize;
        let to = (stop - chunk_start).min(plain.len() as u64) as usize;
        out.extend_from_slice(&plain[from..to]);
    }
    Ok(out)
}

/// Descifra el archivo completo en streaming por bloques a `dest_path` (para re-transcripción o resume).
pub fn decrypt_to_file(
    master_audio_key: &SecretKey,
    enc_path: &Path,
    dest_path: &Path,
) -> Result<AudioEncHeader, String> {
    let (mut src, header) = open_encrypted(enc_path)?;
    let fkey = header.file_key(master_audio_key);
    let mut out = File::create(dest_path).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dest_path, fs::Permissions::from_mode(0o600));
    }
    for idx in 0..header.total_chunks() {
        let mut sealed = vec![0u8; header.chunk_len(idx) + AEAD_OVERHEAD];
        src.read_exact(&mut sealed).map_err(|e| e.to_string())?;
        let plain = header.open_chunk(&fkey, idx, &sealed)?;
        out.write_all(&plain).map_err(|e| e.to_string())?;
    }
    Ok(header)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunked_audio_roundtrip_range_seek_and_tamper_detection() {
        let dir = std::env::temp_dir().join(format!("escriba-aud-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let plain_path = dir.join("me.wav");
        let enc_path = dir.join("me.wav.enc");
        let key = SecretKey::random().unwrap();

        // 150 KB (~2.3 chunks de 64 KB)
        let original: Vec<u8> = (0..(150 * 1024)).map(|i| (i % 251) as u8).collect();
        fs::write(&plain_path, &original).unwrap();

        let sz = encrypt_file(&key, &plain_path, &enc_path, "wav").unwrap();
        assert_eq!(sz, original.len() as u64);

        let meta = read_header(&enc_path).unwrap();
        assert_eq!(meta.plain_size, original.len() as u64);
        assert_eq!(meta.ext, "wav");

        // Rango que cruza frontera de chunk 0 -> chunk 1 -> chunk 2
        let slice = decrypt_range(&key, &enc_path, 65_000, 132_000).unwrap();
        assert_eq!(slice, &original[65_000..=132_000]);

        // Rango de 1 byte al final
        let last = decrypt_range(&key, &enc_path, original.len() as u64 - 1, original.len() as u64 - 1).unwrap();
        assert_eq!(last, &[original[original.len() - 1]]);

        // Clave incorrecta rechaza
        let wrong = SecretKey::random().unwrap();
        assert!(decrypt_range(&wrong, &enc_path, 0, 100).is_err());

        // Alteración de 1 byte en disco rechaza
        let mut tampered = fs::read(&enc_path).unwrap();
        tampered[100] ^= 0xff;
        fs::write(&enc_path, &tampered).unwrap();
        assert!(decrypt_range(&key, &enc_path, 0, 100).is_err());

        let _ = fs::remove_dir_all(&dir);
    }
}
