import type { TinyAsrReply, TinyAsrRequest } from "./tinyAsr";

/** native/tinyasr/src/ffi.rs. */
type Exports = {
  readonly memory: WebAssembly.Memory;
  t3_tinyasr_alloc(bytes: number): number;
  t3_tinyasr_dealloc(pointer: number, bytes: number): void;
  t3_tinyasr_load(
    ...args: [asr: number, n: number, vad: number, n: number, lid: number, n: number, t: number]
  ): number;
  t3_tinyasr_start(engine: number, languages: number, phrases: number): number;
  t3_tinyasr_push(recording: number, pcm: number, samples: number): number;
  t3_tinyasr_finish(recording: number): number;
  t3_tinyasr_stop(recording: number): void;
  t3_tinyasr_text_free(text: number): void;
};

let wasm: Exports;
let engine = 0;
const recordings = new Map<number, number>();

// oxlint-disable-next-line unicorn/require-post-message-target-origin -- workers do not accept a target origin
const reply = (message: TinyAsrReply) => self.postMessage(message);

/** Lends copies of `inputs` to `use`. WebAssembly memory can move, so no view outlives a call. */
function lend<T>(inputs: readonly (Uint8Array | Float32Array)[], use: (...at: number[]) => T): T {
  const lent = inputs.map((input) => {
    const at = wasm.t3_tinyasr_alloc(input.byteLength);
    if (!at) throw new Error("TinyASR ran out of memory.");
    new Uint8Array(wasm.memory.buffer, at, input.byteLength).set(
      new Uint8Array(input.buffer, input.byteOffset, input.byteLength),
    );
    return { at, bytes: input.byteLength };
  });
  try {
    return use(...lent.map(({ at }) => at));
  } finally {
    for (const { at, bytes } of lent) wasm.t3_tinyasr_dealloc(at, bytes);
  }
}

function readText(at: number) {
  const bytes = new Uint8Array(wasm.memory.buffer);
  return new TextDecoder().decode(bytes.subarray(at, bytes.indexOf(0, at)));
}

const list = (items: readonly string[]) =>
  new TextEncoder().encode(`${items.map((item) => item.replaceAll(",", " ")).join(",")}\0`);

async function load(wasmUrl: string, urls: readonly string[]) {
  const files = await Promise.all(
    urls.map(async (url) => {
      const file = await caches.match(url);
      return file && new Uint8Array(await file.arrayBuffer());
    }),
  );
  const [asr, vad, lid] = files;
  if (!asr || !vad || !lid) return reply({ type: "unusable-model" });
  const response = await fetch(wasmUrl);
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer());
  wasm = instance.exports as unknown as Exports;
  engine = lend([asr, vad, lid], (a, v, l) =>
    wasm.t3_tinyasr_load(a!, asr.length, v!, vad.length, l!, lid.length, 1),
  );
  reply({ type: engine ? "loaded" : "unusable-model" });
}

async function handle(request: TinyAsrRequest) {
  if (request.type === "load") return load(request.wasmUrl, request.files);
  // Loading failed and said so already.
  if (!engine) return;
  const { id } = request;
  if (request.type === "start") {
    const recording = lend([list(request.languages), list(request.phrases)], (languages, phrases) =>
      wasm.t3_tinyasr_start(engine, languages!, phrases!),
    );
    if (!recording) throw new Error("TinyASR could not start.");
    recordings.set(id, recording);
    return;
  }
  const recording = recordings.get(id);
  if (recording === undefined) return;
  if (request.type === "push") {
    const { pcm } = request;
    if (!lend([pcm], (at) => wasm.t3_tinyasr_push(recording, at!, pcm.length)))
      throw new Error("TinyASR could not transcribe.");
    return;
  }
  recordings.delete(id);
  if (request.type === "stop") return wasm.t3_tinyasr_stop(recording);
  const at = wasm.t3_tinyasr_finish(recording);
  if (!at) throw new Error("TinyASR could not transcribe.");
  const text = readText(at);
  wasm.t3_tinyasr_text_free(at);
  reply({ type: "finished", id, text });
}

// Loading is asynchronous, and what arrives meanwhile must wait for it, in order.
let queue = Promise.resolve();
self.addEventListener("message", ({ data }: MessageEvent<TinyAsrRequest>) => {
  queue = queue
    .then(() => handle(data))
    .catch((error: unknown) => reply({ type: "failed", message: String(error) }));
});
