// The C ABI of native/tinyasr/src/ffi.rs. Strings are UTF-8, lists comma-separated.
#pragma once
#include <stddef.h>
#include <stdint.h>

// Swift's C++ interop, which mobile-nitro uses, reads this as C++.
#ifdef __cplusplus
extern "C" {
#endif

typedef struct T3TinyAsr T3TinyAsr;

/// The gzipped model files as downloaded. NULL when they are not the pinned model.
T3TinyAsr *t3_tinyasr_load(const uint8_t *asr, size_t asr_len, const uint8_t *vad, size_t vad_len,
                           const uint8_t *lid, size_t lid_len, uint32_t threads);
void t3_tinyasr_free(T3TinyAsr *engine);

/// The text of 16 kHz mono samples, for t3_tinyasr_text_free. NULL on failure.
char *t3_tinyasr_transcribe(const T3TinyAsr *engine, const float *pcm, size_t len, const char *languages,
                            const char *phrases);
void t3_tinyasr_text_free(char *text);

#ifdef __cplusplus
}
#endif
