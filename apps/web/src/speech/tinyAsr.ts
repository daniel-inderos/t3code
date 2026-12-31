import {
  TINY_ASR_FILES,
  type TinyAsrModel,
  VoiceTranscriptionError,
} from "@t3tools/client-runtime/voice-input";
import { translatableMessage } from "@t3tools/client-runtime/errors";
import { msg } from "gt-react";
import { useSyncExternalStore } from "react";

import wasmUrl from "./vendor/tinyasr.wasm?url";
import relaxedWasmUrl from "./vendor/tinyasr-relaxed.wasm?url";

export type TinyAsrRequest =
  | { readonly type: "load"; readonly wasmUrl: string; readonly files: readonly string[] }
  | ({ readonly type: "start"; readonly id: number } & TinyAsrOptions)
  | { readonly type: "push"; readonly id: number; readonly pcm: Float32Array }
  | { readonly type: "finish" | "stop"; readonly id: number };

export type TinyAsrReply =
  | { readonly type: "loaded" | "missing-model" | "damaged-model" }
  | { readonly type: "finished"; readonly id: number; readonly text: string }
  | { readonly type: "failed"; readonly message: string };

type TinyAsrOptions = {
  readonly languages: readonly string[];
  /** Names and terms to recognize more readily. */
  readonly phrases: readonly string[];
};

const CACHE = "t3code:tinyasr";
/** The loaded model holds about 100 MB. */
const UNLOAD_AFTER_MS = 5 * 60_000;

// The smallest modules that use each instruction set.
const module = (...body: number[]) =>
  new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, ...body]);
const SIMD = module(10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11);
const RELAXED_SIMD = module(15, 1, 13, 0, 65, 1, 253, 15, 65, 2, 253, 15, 253, 128, 2, 11);

/** Storage that outlives the page exists only on HTTPS and localhost, like the microphone. */
export const supportsTinyAsr = () =>
  typeof Worker !== "undefined" &&
  typeof caches !== "undefined" &&
  typeof WebAssembly !== "undefined" &&
  WebAssembly.validate(SIMD);

let model: TinyAsrModel = { state: "unknown", downloaded: 0 };
const listeners = new Set<() => void>();
function setModel(next: TinyAsrModel) {
  model = next;
  for (const listener of listeners) listener();
}

/** Reads the storage again, which another tab or the browser itself may have changed. */
export async function isTinyAsrInstalled(): Promise<boolean> {
  if (model.state === "downloading") return false;
  const state = await Promise.all(TINY_ASR_FILES.map(({ url }) => caches.match(url))).then(
    (files) => (files.every(Boolean) ? "ready" : "missing"),
    // The browser blocks this site's storage.
    () => "failed" as const,
  );
  if (readTinyAsrModel().state !== "downloading" && (state === "ready" || model.state !== "failed"))
    setModel({ state, downloaded: 0 });
  return state === "ready";
}

export const readTinyAsrModel = () => model;

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (model.state === "unknown" && supportsTinyAsr()) void isTinyAsrInstalled();
  return () => void listeners.delete(listener);
}

const subscribeToNothing = () => () => {};

export const useTinyAsrModel = (enabled = true) =>
  useSyncExternalStore(enabled ? subscribe : subscribeToNothing, readTinyAsrModel);

let download: { readonly abort: AbortController; readonly done: Promise<boolean> } | undefined;

/** False when it failed or was cancelled; `state` tells which. */
export function downloadTinyAsr(): Promise<boolean> {
  if (download) return download.done;
  const abort = new AbortController();
  const done = fetchModel(abort.signal)
    .then(prewarmTinyAsr)
    .then(() => {
      abort.signal.throwIfAborted();
      setModel({ state: "ready", downloaded: 0 });
      return true;
    })
    .catch((error: unknown) => {
      if (!abort.signal.aborted) console.error("TinyASR download failed", error);
      setModel({ state: abort.signal.aborted ? "missing" : "failed", downloaded: 0 });
      return false;
    })
    .finally(() => {
      download = undefined;
    });
  download = { abort, done };
  return done;
}

export function cancelTinyAsrDownload() {
  if (!download) return;
  download.abort.abort();
  // The model may be loading by now.
  unloadWorker();
}

async function forgetModel() {
  // Blocked storage has nothing left to forget.
  await caches.delete(CACHE).catch(() => {});
  setModel({ state: "missing", downloaded: 0 });
}

export function removeTinyAsr() {
  unloadWorker();
  return forgetModel();
}

async function fetchModel(signal: AbortSignal) {
  setModel({ state: "downloading", downloaded: 0 });
  const cache = await caches.open(CACHE);
  let downloaded = 0;
  for (const { url, size } of TINY_ASR_FILES) {
    // A retry keeps the files that already arrived.
    if (!(await cache.match(url))) {
      const response = await fetch(url, {
        signal,
        credentials: "omit",
        referrerPolicy: "no-referrer",
      });
      if (!response.ok || !response.body) throw new Error(`${url}: ${response.status}`);
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      let received = 0;
      const reader = response.body.getReader();
      for (let part = await reader.read(); !part.done; part = await reader.read()) {
        chunks.push(part.value);
        received += part.value.length;
        setModel({ state: "downloading", downloaded: downloaded + received });
      }
      await cache.put(url, new Response(new Blob(chunks)));
    }
    signal.throwIfAborted();
    downloaded += size;
  }
}

let loaded:
  | {
      readonly worker: Worker;
      readonly ready: PromiseWithResolvers<void>;
      /** Settled with the transcript. */
      readonly recordings: Map<number, PromiseWithResolvers<string>>;
      unload?: ReturnType<typeof setTimeout> | undefined;
    }
  | undefined;
let nextId = 0;

function unloadWorker(cause = new Error("TinyASR was unloaded.")) {
  if (!loaded) return;
  const { worker, ready, recordings, unload } = loaded;
  loaded = undefined;
  clearTimeout(unload);
  worker.terminate();
  ready.reject(cause);
  for (const recording of recordings.values()) recording.reject(cause);
}

function startWorker() {
  if (loaded) return loaded;
  const worker = new Worker(new URL("./tinyAsr.worker.ts", import.meta.url), { type: "module" });
  const ready = Promise.withResolvers<void>();
  ready.promise.catch(() => {});
  const started = {
    worker,
    ready,
    recordings: new Map<number, PromiseWithResolvers<string>>(),
  };
  loaded = started;
  // After an error the engine's memory cannot be trusted, so the next recording gets a new one.
  const fail = (error: Error) => {
    if (loaded === started) unloadWorker(error);
  };
  worker.addEventListener("error", (event) => fail(new Error(event.message)));
  worker.addEventListener("message", ({ data }: MessageEvent<TinyAsrReply>) => {
    if (data.type === "loaded") ready.resolve();
    else if (data.type === "failed") fail(new Error(data.message));
    else if (data.type === "finished") loaded?.recordings.get(data.id)?.resolve(data.text);
    else {
      const error = new VoiceTranscriptionError({
        code: "unavailable",
        ...translatableMessage(
          msg("The speech model is not on this device anymore. Try again to download it."),
        ),
      });
      // Missing files may be on their way in another tab. Damaged ones only a new download helps.
      if (data.type === "damaged-model") void forgetModel().finally(() => fail(error));
      else {
        setModel({ state: "missing", downloaded: 0 });
        fail(error);
      }
    }
  });
  post(worker, {
    type: "load",
    files: TINY_ASR_FILES.map(({ url }) => url),
    wasmUrl: new URL(WebAssembly.validate(RELAXED_SIMD) ? relaxedWasmUrl : wasmUrl, location.href)
      .href,
  });
  return started;
}

// oxlint-disable-next-line unicorn/require-post-message-target-origin -- workers do not accept a target origin
const post = (worker: Worker, request: TinyAsrRequest) => worker.postMessage(request);

/** Loads the model ahead of a recording and keeps it for a while. */
export function prewarmTinyAsr(): Promise<void> {
  const current = startWorker();
  scheduleUnload();
  return current.ready.promise;
}

function scheduleUnload() {
  if (!loaded) return;
  clearTimeout(loaded.unload);
  loaded.unload =
    loaded.recordings.size > 0 ? undefined : setTimeout(() => unloadWorker(), UNLOAD_AFTER_MS);
}

/** Transcribes each sentence as it ends, so `finish` waits only for the last one. */
export function startTinyAsr(
  input: TinyAsrOptions & {
    readonly signal: AbortSignal;
    /** Transcription failed while audio still arrives. */
    readonly onError?: () => void;
  },
) {
  const { signal, onError, languages, phrases } = input;
  const { worker, recordings } = startWorker();
  const id = ++nextId;
  const transcript = Promise.withResolvers<string>();
  recordings.set(id, transcript);
  scheduleUnload();
  let finishing = false;
  const stop = () => {
    post(worker, { type: "stop", id });
    transcript.reject(signal.reason);
  };
  const close = () => {
    signal.removeEventListener("abort", stop);
    recordings.delete(id);
    scheduleUnload();
  };
  signal.addEventListener("abort", stop, { once: true });
  void transcript.promise.then(close, () => {
    close();
    if (!finishing && !signal.aborted) onError?.();
  });
  post(worker, { type: "start", id, languages, phrases });
  return {
    feed: (pcm: Float32Array) => post(worker, { type: "push", id, pcm }),
    finish: () => {
      finishing = true;
      post(worker, { type: "finish", id });
      return transcript.promise;
    },
  };
}
