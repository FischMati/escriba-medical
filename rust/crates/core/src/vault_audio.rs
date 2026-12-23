//! Audio mono PCM16 que la app anterior guardaba en clips dentro de la bóveda. Hoy se graba en
//! un archivo aparte: estos clips solo se dividen con su sesión, se exportan y se borran.
//! Solo los identificadores y el orden llegan en claro a SQLite.
use super::*;

const AUDIO_RATE: u32 = 16_000;
const MAX_AUDIO_FRAMES: usize = AUDIO_RATE as usize * 4;
const FRAMES_PER_MS: u64 = AUDIO_RATE as u64 / 1000;

#[derive(Serialize, Deserialize)]
struct Header {
    start: u64,
    frames: u32,
}

impl Header {
    fn end(&self) -> u64 {
        self.start + u64::from(self.frames)
    }
}

fn aad(id: &Uuid, index: u32) -> Vec<u8> {
    format!("escriba/v1/local-audio/header\0{id}\0{index}").into_bytes()
}

fn open_header(id: &Uuid, key: &SecretKey, index: u32, sealed: &[u8]) -> Result<Header> {
    let header: Header = postcard::from_bytes(&crypto::open(key, &aad(id, index), sealed)?)?;
    if header.frames == 0
        || header.frames as usize > MAX_AUDIO_FRAMES
        || header.start.checked_add(u64::from(header.frames)).is_none()
    {
        return Err(Error::Decrypt);
    }
    Ok(header)
}

impl UnlockedVault {
    fn audio_key(&self, id: &Uuid) -> Result<SecretKey> {
        // El destinatario puede conocer la clave de sesión, pero nunca la de esta bóveda.
        Ok(crypto::hkdf(
            Some(self.k_meeting_keys.expose()),
            self.meeting_key(id)?.expose(),
            b"escriba/v1/local-audio",
        ))
    }

    fn audio_headers(&self, id: &Uuid, key: &SecretKey) -> Result<Vec<Header>> {
        let mut stmt = self
            .conn
            .prepare("SELECT idx, header FROM audio_clips WHERE meeting_id=?1 ORDER BY idx")?;
        let mut rows = stmt.query([id.to_string()])?;
        let mut headers = Vec::new();
        while let Some(row) = rows.next()? {
            let index: u32 = row.get(0)?;
            if index as usize != headers.len() {
                return Err(Error::Decrypt);
            }
            headers.push(open_header(
                id,
                key,
                index,
                row.get_ref(1)?.as_blob().map_err(|_| Error::Decrypt)?,
            )?);
        }
        Ok(headers)
    }

    /// Autentica las cabeceras sin leer ni descifrar las muestras.
    pub fn has_audio(&self, id: &Uuid) -> Result<bool> {
        Ok(self.is_mine(&self.meeting(id)?) && !self.audio_headers(id, &self.audio_key(id)?)?.is_empty())
    }

    /// El productor entrega muestras LE y una posición en el reloj de 16 kHz.
    pub fn append_audio(&self, id: &Uuid, start_frame: u64, pcm: &[u8]) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        let m = self.meeting(id)?;
        if !self.is_mine(&m) || m.status != MeetingStatus::Recording {
            return Err(Error::Forbidden(
                "el audio requiere una grabación propia en curso",
            ));
        }
        let key = self.audio_key(id)?;
        let clips = self.audio_headers(id, &key)?;
        if clips.last().is_some_and(|prev| prev.end() > start_frame) {
            return Err(Error::Format("audio superpuesto".into()));
        }
        self.insert_audio(id, &key, clips.len() as u32, start_frame, pcm)?;
        tx.commit()?;
        Ok(())
    }

    fn insert_audio(
        &self,
        id: &Uuid,
        key: &SecretKey,
        index: u32,
        start: u64,
        pcm: &[u8],
    ) -> Result<()> {
        if pcm.is_empty()
            || !pcm.len().is_multiple_of(2)
            || pcm.len() > MAX_AUDIO_FRAMES * 2
            || start.checked_add((pcm.len() / 2) as u64).is_none()
        {
            return Err(Error::Format("tamaño de clip inválido".into()));
        }
        let header = Header {
            start,
            frames: (pcm.len() / 2) as u32,
        };
        let sealed = crypto::seal(key, &aad(id, index), &postcard::to_stdvec(&header)?)?;
        // La cabecera cifrada incluye un nonce propio y autentica estas muestras exactas.
        let body = crypto::seal(key, &sealed, pcm)?;
        self.conn.execute(
            "INSERT INTO audio_clips(meeting_id,idx,header,body) VALUES (?1,?2,?3,?4)",
            params![id.to_string(), index, sealed, body],
        )?;
        Ok(())
    }

    fn read_pcm(&self, id: &Uuid, key: &SecretKey, index: u32) -> Result<Zeroizing<Vec<u8>>> {
        let (sealed, body): (Vec<u8>, Vec<u8>) = self
            .conn
            .query_row(
                "SELECT header,body FROM audio_clips WHERE meeting_id=?1 AND idx=?2",
                params![id.to_string(), index],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or(Error::NotFound("clip de audio"))?;
        let header = open_header(id, key, index, &sealed)?;
        let pcm = crypto::open(key, &sealed, &body)?;
        if pcm.len() != header.frames as usize * 2 {
            return Err(Error::Decrypt);
        }
        Ok(pcm)
    }

    /// Exporta todos los clips cifrados de una sesión legacy en un único buffer WAV PCM16 16 kHz mono
    /// (preservando silencios entre huecos) para migrarlo sin pérdidas al formato de audio cifrado en disco.
    pub fn export_meeting_audio_wav(&self, id: &Uuid) -> Result<Option<Zeroizing<Vec<u8>>>> {
        if !self.is_mine(&self.meeting(id)?) {
            return Ok(None);
        }
        let key = self.audio_key(id)?;
        let headers = self.audio_headers(id, &key)?;
        let Some(last) = headers.last() else {
            return Ok(None);
        };
        let total_bytes = usize::try_from(last.end().saturating_mul(2))
            .map_err(|_| Error::Format("audio demasiado grande para exportar".into()))?;
        let size = u32::try_from(total_bytes)
            .map_err(|_| Error::Format("audio demasiado grande para WAV".into()))?;
        let mut wav = Zeroizing::new(vec![0u8; 44 + total_bytes]);
        wav[0..4].copy_from_slice(b"RIFF");
        wav[4..8].copy_from_slice(&(36u32.saturating_add(size)).to_le_bytes());
        wav[8..24].copy_from_slice(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
        wav[24..28].copy_from_slice(&AUDIO_RATE.to_le_bytes());
        wav[28..32].copy_from_slice(&(AUDIO_RATE * 2).to_le_bytes());
        wav[32..40].copy_from_slice(b"\x02\0\x10\0data");
        wav[40..44].copy_from_slice(&size.to_le_bytes());
        for (i, header) in headers.iter().enumerate() {
            let pcm = self.read_pcm(id, &key, i as u32)?;
            let dst_off = 44 + (header.start as usize) * 2;
            let dst_end = dst_off + pcm.len();
            if dst_end <= wav.len() {
                wav[dst_off..dst_end].copy_from_slice(&pcm);
            }
        }
        Ok(Some(wav))
    }

    /// Comparte la transacción del corte. Solo mantiene un clip descifrado por vez.
    pub(super) fn split_audio(&self, source: &Uuid, child: &Uuid, offset_ms: u64) -> Result<()> {
        let source_key = self.audio_key(source)?;
        let headers = self.audio_headers(source, &source_key)?;
        let boundary = offset_ms.saturating_mul(FRAMES_PER_MS);
        let first = headers.partition_point(|h| h.end() <= boundary);
        if first == headers.len() {
            return Ok(());
        }
        let child_key = self.audio_key(child)?;
        for (i, header) in headers[first..].iter().enumerate() {
            let index = (first + i) as u32;
            let pcm = self.read_pcm(source, &source_key, index)?;
            self.conn.execute(
                "DELETE FROM audio_clips WHERE meeting_id=?1 AND idx=?2",
                params![source.to_string(), index],
            )?;
            let left_frames = boundary.saturating_sub(header.start) as usize;
            let (left, right) = pcm.split_at(left_frames * 2);
            if !left.is_empty() {
                self.insert_audio(source, &source_key, index, header.start, left)?;
            }
            self.insert_audio(
                child,
                &child_key,
                i as u32,
                header.start.saturating_sub(boundary),
                right,
            )?;
        }
        Ok(())
    }
}
