//! JNI for com.t3tools.tinyasr.TinyAsrNative (TinyAsr.kt).

use crate::Engine;
use jni::JNIEnv;
use jni::objects::{JClass, JFloatArray, JString};
use jni::sys::{jint, jlong, jstring};

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_t3tools_tinyasr_TinyAsrNative_load(
    mut env: JNIEnv,
    _class: JClass,
    asr: JString,
    vad: JString,
    lid: JString,
    threads: jint,
) -> jlong {
    let mut read = |path: &JString| -> Option<Vec<u8>> {
        let path: String = env.get_string(path).ok()?.into();
        std::fs::read(path).ok()
    };
    let (Some(asr), Some(vad), Some(lid)) = (read(&asr), read(&vad), read(&lid)) else {
        return 0;
    };
    Engine::load(&asr, &vad, &lid).map_or(0, |mut engine| {
        engine.set_threads(threads.max(1) as usize);
        Box::into_raw(Box::new(engine)) as jlong
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_t3tools_tinyasr_TinyAsrNative_free(
    _env: JNIEnv,
    _class: JClass,
    engine: jlong,
) {
    unsafe { crate::ffi::t3_tinyasr_free(engine as *mut Engine) }
}

/// Null on failure.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_t3tools_tinyasr_TinyAsrNative_transcribe(
    mut env: JNIEnv,
    _class: JClass,
    engine: jlong,
    pcm: JFloatArray,
    languages: JString,
) -> jstring {
    let mut run = || -> Option<jstring> {
        let engine = unsafe { (engine as *const Engine).as_ref() }?;
        let mut audio = vec![0.0; env.get_array_length(&pcm).ok()? as usize];
        env.get_float_array_region(&pcm, 0, &mut audio).ok()?;
        let languages: String = env.get_string(&languages).ok()?.into();
        let languages: Vec<String> = languages.split(',').map(String::from).collect();
        let text = engine.transcribe(&audio, &languages, &[]).ok()?;
        Some(env.new_string(text).ok()?.into_raw())
    };
    run().unwrap_or(std::ptr::null_mut())
}
