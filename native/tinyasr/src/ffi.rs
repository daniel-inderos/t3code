//! The C ABI of the web worker (tinyAsr.worker.ts) and iOS (include/TinyAsrC/t3_tinyasr.h). Strings are UTF-8
//! and NUL-terminated; lists are comma-separated.

use crate::Engine;
use std::ffi::{CStr, CString, c_char};

fn text(value: &str) -> CString {
    CString::new(value.replace('\0', "")).unwrap_or_default()
}

unsafe fn list(value: *const c_char) -> Vec<String> {
    if value.is_null() {
        return Vec::new();
    }
    let value = unsafe { CStr::from_ptr(value) }.to_string_lossy();
    value
        .split(',')
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .map(String::from)
        .collect()
}

unsafe fn slice<'a, T>(data: *const T, len: usize) -> &'a [T] {
    if data.is_null() || len == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(data, len) }
    }
}

/// NULL when the files are not the pinned model.
///
/// # Safety
/// Each pointer holds as many bytes as its length says.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn t3_tinyasr_load(
    asr: *const u8,
    asr_len: usize,
    vad: *const u8,
    vad_len: usize,
    lid: *const u8,
    lid_len: usize,
    threads: u32,
) -> *mut Engine {
    let loaded = unsafe {
        Engine::load(
            slice(asr, asr_len),
            slice(vad, vad_len),
            slice(lid, lid_len),
        )
    };
    match loaded {
        Ok(mut engine) => {
            engine.set_threads(threads as usize);
            Box::into_raw(Box::new(engine))
        }
        Err(_) => std::ptr::null_mut(),
    }
}

/// # Safety
/// `engine` came from `t3_tinyasr_load`, and none of its recordings is alive.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn t3_tinyasr_free(engine: *mut Engine) {
    if !engine.is_null() {
        drop(unsafe { Box::from_raw(engine) });
    }
}

/// The text of a finished recording (16 kHz mono), for `t3_tinyasr_text_free`. NULL on failure.
///
/// # Safety
/// `engine` is loaded, `pcm` holds `len` samples and the strings are NUL-terminated.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn t3_tinyasr_transcribe(
    engine: *const Engine,
    pcm: *const f32,
    len: usize,
    languages: *const c_char,
    phrases: *const c_char,
) -> *mut c_char {
    let Some(engine) = (unsafe { engine.as_ref() }) else {
        return std::ptr::null_mut();
    };
    let result = unsafe { engine.transcribe(slice(pcm, len), &list(languages), &list(phrases)) };
    result.map_or(std::ptr::null_mut(), |value| text(&value).into_raw())
}

/// # Safety
/// `value` came from `t3_tinyasr_transcribe`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn t3_tinyasr_text_free(value: *mut c_char) {
    if !value.is_null() {
        drop(unsafe { CString::from_raw(value) });
    }
}

/// Dictation while it is spoken, for the web worker.
#[cfg(target_arch = "wasm32")]
mod live {
    use super::*;
    use crate::Recording;
    use std::alloc::{Layout, alloc, dealloc};

    fn layout(len: usize) -> Layout {
        Layout::from_size_align(len.max(1), 16).unwrap()
    }

    /// # Safety
    /// Freed with `t3_tinyasr_dealloc` and the same length.
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn t3_tinyasr_alloc(len: usize) -> *mut u8 {
        unsafe { alloc(layout(len)) }
    }

    /// # Safety
    /// `data` came from `t3_tinyasr_alloc(len)`.
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn t3_tinyasr_dealloc(data: *mut u8, len: usize) {
        unsafe { dealloc(data, layout(len)) }
    }

    /// NULL when a language is not the model's.
    ///
    /// # Safety
    /// `engine` outlives the recording.
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn t3_tinyasr_start(
        engine: *const Engine,
        languages: *const c_char,
        phrases: *const c_char,
    ) -> *mut Recording<'static> {
        let recording = unsafe { Recording::new(&*engine, list(languages), list(phrases)) };
        recording.map_or(std::ptr::null_mut(), |recording| {
            Box::into_raw(Box::new(recording))
        })
    }

    /// False on failure.
    ///
    /// # Safety
    /// `recording` came from `t3_tinyasr_start` and `pcm` holds `len` samples.
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn t3_tinyasr_push(
        recording: *mut Recording,
        pcm: *const f32,
        len: usize,
    ) -> bool {
        unsafe { (*recording).push(slice(pcm, len)).is_ok() }
    }

    /// The whole text, for `t3_tinyasr_text_free`. NULL on failure. Ends the recording.
    ///
    /// # Safety
    /// `recording` came from `t3_tinyasr_start` and is not used again.
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn t3_tinyasr_finish(recording: *mut Recording<'static>) -> *mut c_char {
        let recording = unsafe { Box::from_raw(recording) };
        recording
            .finish()
            .map_or(std::ptr::null_mut(), |value| text(&value).into_raw())
    }

    /// # Safety
    /// `recording` came from `t3_tinyasr_start` and is not used again.
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn t3_tinyasr_stop(recording: *mut Recording<'static>) {
        drop(unsafe { Box::from_raw(recording) });
    }
}
