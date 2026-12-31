/** A product name, shown untranslated. */
export const TINY_ASR_LABEL = "TinyASR";

/** The model's languages. A recording is in one of them. */
export const TINY_ASR_LANGUAGES = ["en", "es", "it", "pt"] as const;

// native/tinyasr/src/lib.rs checks the files' SHA-256, so a new revision changes both.
const MODELS =
  "https://huggingface.co/TelegramMessenger/TinyASR/resolve/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/models";

/** What dictation downloads once: the speech model, the speech detector and the language detector. */
export const TINY_ASR_FILES = [
  { url: `${MODELS}/en-es-it-pt.tzf.gz`, size: 32_201_841 },
  { url: `${MODELS}/silero_vad.onnx.gz`, size: 1_936_861 },
  { url: `${MODELS}/tinylid.bin.gz`, size: 3_877_996 },
] as const;

export const TINY_ASR_SIZE = TINY_ASR_FILES.reduce((total, file) => total + file.size, 0);

/** The languages to choose between: the preferred one, or all of them to detect it. */
export function tinyAsrLanguages(preference: string): readonly string[] {
  const language = preference.toLowerCase().split(/[-_]/, 1)[0];
  const known = TINY_ASR_LANGUAGES.find((candidate) => candidate === language);
  return known ? [known] : TINY_ASR_LANGUAGES;
}

export type TinyAsrModel = {
  /** `unknown` until this device's storage was read. */
  readonly state: "unknown" | "missing" | "downloading" | "ready" | "failed";
  readonly downloaded: number;
};
