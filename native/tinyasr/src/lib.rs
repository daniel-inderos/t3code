//! TinyASR as T3 Code runs it: verified model files in, dictated text out. One engine for the web
//! worker (WebAssembly), Android (JNI) and iOS (C), so language detection and text assembly behave
//! the same everywhere.

#[cfg(target_os = "android")]
mod android;
mod ffi;

use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};
use std::io::Read;
use tinyasr::{Files, Models, Transcription, lid};

/// The files of TelegramMessenger/TinyASR at revision 0b8ad96c, as served (gzip). The download URLs
/// live in packages/client-runtime/src/voice-input/tinyAsr.ts and must name the same revision.
const ASR_SHA256: &str = "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20";
const VAD_SHA256: &str = "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13";
const LID_SHA256: &str = "40237963d6012b31ac8a62a3efe887f0a1a1a07ed6dd99bf0b3e48b739029876";

const RATE: usize = tinyasr::SAMPLE_RATE as usize;
/// Speech that tells the language: detection was right in 59 of 60 English and Spanish FLEURS clips at this length.
const LANGUAGE_AFTER: usize = RATE * 3;
/// How often a recording that is still waiting for speech looks for it, less often as it grows: each look reads all of it.
const LISTEN_EVERY: usize = RATE;

pub struct Engine {
    models: Models,
    lid: lid::Model,
}

fn unpack(name: &str, bytes: &[u8], sha256: &str) -> Result<Vec<u8>, String> {
    let digest: String = Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    if digest != sha256 {
        return Err(format!("{name}: checksum mismatch"));
    }
    let mut out = Vec::new();
    GzDecoder::new(bytes)
        .read_to_end(&mut out)
        .map_err(|e| format!("{name}: {e}"))?;
    Ok(out)
}

impl Engine {
    /// The three model files as downloaded. Anything but the pinned bytes is refused.
    pub fn load(asr: &[u8], vad: &[u8], lid: &[u8]) -> Result<Engine, String> {
        let vad = unpack("vad", vad, VAD_SHA256)?;
        let mut lid = lid::Model::from_bytes(&unpack("lid", lid, LID_SHA256)?)?;
        lid.set_vad(&vad)?;
        let asr = unpack("asr", asr, ASR_SHA256)?;
        Ok(Engine {
            models: Models::load(Files {
                asr: &asr,
                vad: &vad,
            })?,
            lid,
        })
    }

    pub fn set_threads(&mut self, threads: usize) {
        self.models.set_threads(threads);
        self.lid.set_threads(threads);
    }

    /// A finished recording. Empty when nobody speaks in it.
    pub fn transcribe(
        &self,
        audio: &[f32],
        languages: &[String],
        phrases: &[String],
    ) -> Result<String, String> {
        let mut recording = Recording::new(self, languages.to_vec(), phrases.to_vec())?;
        recording.heard.extend_from_slice(audio);
        recording.finish()
    }
}

/// Dictation while it is spoken. Each sentence is decoded once, when it ends, so `finish` only has the last one left.
pub struct Recording<'e> {
    engine: &'e Engine,
    languages: Vec<String>,
    phrases: Vec<String>,
    pass: Option<Transcription<'e>>,
    /// Audio from before the language was known.
    heard: Vec<f32>,
    listened: usize,
    text: String,
}

impl<'e> Recording<'e> {
    /// `languages`: the one that is spoken, or several to detect it among.
    pub fn new(
        engine: &'e Engine,
        languages: Vec<String>,
        phrases: Vec<String>,
    ) -> Result<Recording<'e>, String> {
        let mut recording = Recording {
            engine,
            languages,
            phrases,
            pass: None,
            heard: Vec::new(),
            listened: 0,
            text: String::new(),
        };
        if let [only] = recording.languages.as_slice() {
            let only = only.clone();
            recording.begin(&only)?;
        }
        Ok(recording)
    }

    fn begin(&mut self, language: &str) -> Result<(), String> {
        let mut pass = Transcription::new(&self.engine.models, language, tinyasr::DEFAULT_BEAM)?;
        pass.set_context_phrases(
            &self.phrases.iter().map(String::as_str).collect::<Vec<_>>(),
            0.0,
        );
        self.pass = Some(pass);
        Ok(())
    }

    fn detect(&mut self) -> Result<(), String> {
        let codes: Vec<&str> = self.languages.iter().map(String::as_str).collect();
        match self.engine.lid.detect(&self.heard, &codes) {
            Some((language, _)) => self.begin(&language),
            None => Ok(()),
        }
    }

    pub fn push(&mut self, audio: &[f32]) -> Result<(), String> {
        self.heard.extend_from_slice(audio);
        let wait = LISTEN_EVERY.max(self.listened / 4);
        if self.pass.is_none() && self.heard.len() >= self.listened + wait {
            let speech = self
                .engine
                .lid
                .speech(&self.heard)
                .map_or(0, |speech| speech.len());
            if speech >= LANGUAGE_AFTER {
                self.detect()?;
            } else if speech == 0 {
                // Only the start of a word can hide in the silence so far.
                self.heard.drain(..self.heard.len() - LISTEN_EVERY);
            }
            self.listened = self.heard.len();
        }
        self.decode();
        Ok(())
    }

    fn decode(&mut self) {
        let Some(pass) = &mut self.pass else { return };
        pass.push(&self.heard);
        self.heard.clear();
        for word in pass.by_ref().flatten() {
            if !(self.text.is_empty() || word.join) {
                self.text.push(' ');
            }
            self.text.push_str(&word.text);
        }
    }

    /// The complete text. Empty when nobody spoke.
    pub fn finish(mut self) -> Result<String, String> {
        if self.pass.is_none() {
            self.detect()?;
        }
        self.decode();
        if let Some(pass) = &mut self.pass {
            pass.finish();
        }
        self.decode();
        Ok(self.text)
    }
}
