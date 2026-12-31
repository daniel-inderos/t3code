// oxlint-disable effecttsgo/global-timers, effecttsgo/global-console -- plain callbacks both mobile apps run outside an Effect runtime
import { msg } from "gt-i18n";

import { translatableMessage } from "../errors/translatable.ts";
import { TINY_ASR_FILES, TINY_ASR_LANGUAGES, type TinyAsrModel } from "./tinyAsr.ts";
import {
  throwIfVoiceTranscriptionAborted,
  VoiceTranscriptionError,
  type VoiceTranscriber,
} from "./transcription.ts";

/** What native/tinyasr/TinyAsr.swift and TinyAsr.kt do for the mobile apps. */
export type NativeTinyAsr = {
  isTinyAsrSupported(): boolean;
  isTinyAsrInstalled(urls: string[]): boolean;
  /** Resolves once the downloaded model also loaded. */
  downloadTinyAsr(urls: string[]): Promise<void>;
  tinyAsrDownloadedBytes(): number;
  cancelTinyAsrDownload(): void;
  removeTinyAsr(): Promise<void>;
  /** Loads the model ahead of `transcribeWithTinyAsr` and keeps it for a while. */
  loadTinyAsr(urls: string[]): Promise<void>;
  /** `languages` is comma-separated; one of them is spoken. */
  transcribeWithTinyAsr(path: string, urls: string[], languages: string): Promise<string>;
};

const PROGRESS_INTERVAL_MS = 250;
const urls = TINY_ASR_FILES.map((file) => file.url);

/** The phone's own copy of TinyASR. `native` is null where the app was built without it. */
export function createNativeTinyAsr(native: () => NativeTinyAsr | null) {
  let model: TinyAsrModel | undefined;
  let downloading: Promise<void> | undefined;
  let cancelled = false;
  const listeners = new Set<() => void>();

  const isSupported = () => native()?.isTinyAsrSupported() === true;
  const getSnapshot = () => (model ??= readStored());
  function readStored(): TinyAsrModel {
    const installed = isSupported() && native()?.isTinyAsrInstalled(urls) === true;
    return { state: installed ? "ready" : "missing", downloaded: 0 };
  }
  function setModel(next: TinyAsrModel) {
    model = next;
    for (const listener of listeners) listener();
  }

  async function runDownload(module: NativeTinyAsr) {
    setModel({ state: "downloading", downloaded: 0 });
    const progress = setInterval(() => {
      // The native download may not have started yet when it was cancelled.
      if (cancelled) module.cancelTinyAsrDownload();
      setModel({ state: "downloading", downloaded: module.tinyAsrDownloadedBytes() });
    }, PROGRESS_INTERVAL_MS);
    try {
      await module.downloadTinyAsr(urls);
      // Cancelled between two files or while the model loaded.
      if (cancelled) throw new Error("The download was cancelled.");
      setModel({ state: "ready", downloaded: 0 });
    } catch (error) {
      if (!cancelled) console.warn("TinyASR download failed", error);
      setModel({ state: cancelled ? "missing" : "failed", downloaded: 0 });
    } finally {
      clearInterval(progress);
    }
  }

  const transcriber: VoiceTranscriber = {
    prepare: async ({ signal }) => {
      throwIfVoiceTranscriptionAborted(signal);
      const module = native();
      if (!module) {
        throw new VoiceTranscriptionError({
          code: "unavailable",
          ...translatableMessage(msg("On-device transcription is not available.")),
        });
      }
      // Loads while the user speaks. `transcribe` loads again and reports a failure.
      void module.loadTinyAsr(urls).catch(() => {});
      return {
        locale: "auto",
        transcribe: async (uri, { signal }) => {
          throwIfVoiceTranscriptionAborted(signal);
          try {
            const text = await module.transcribeWithTinyAsr(
              uri,
              urls,
              TINY_ASR_LANGUAGES.join(","),
            );
            throwIfVoiceTranscriptionAborted(signal);
            return text;
          } catch (cause) {
            throwIfVoiceTranscriptionAborted(signal);
            // Files that could not be read are gone now, so trying them again is no use.
            const stored = readStored();
            setModel(stored);
            throw new VoiceTranscriptionError({
              code: stored.state === "ready" ? "transcription-failed" : "preparation-failed",
              ...translatableMessage(msg("Voice transcription failed.")),
              cause,
            });
          }
        },
      };
    },
  };

  return {
    isSupported,
    getSnapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    download: (): Promise<void> => {
      const module = native();
      if (!module) return Promise.resolve();
      if (!downloading) cancelled = false;
      return (downloading ??= runDownload(module).finally(() => (downloading = undefined)));
    },
    cancelDownload: () => {
      cancelled = true;
      native()?.cancelTinyAsrDownload();
    },
    remove: async () => {
      await native()?.removeTinyAsr();
      setModel(readStored());
    },
    transcriber,
  };
}
