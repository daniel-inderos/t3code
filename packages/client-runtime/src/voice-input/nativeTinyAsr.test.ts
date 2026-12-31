import { expect, it, vi } from "vite-plus/test";

import { createNativeTinyAsr, type NativeTinyAsr } from "./nativeTinyAsr.ts";

function phone(overrides: Partial<NativeTinyAsr> = {}) {
  let installed = false;
  const native: NativeTinyAsr = {
    isTinyAsrSupported: () => true,
    isTinyAsrInstalled: () => installed,
    downloadTinyAsr: async () => void (installed = true),
    tinyAsrDownloadedBytes: () => 0,
    cancelTinyAsrDownload: () => {},
    removeTinyAsr: async () => void (installed = false),
    loadTinyAsr: async () => {},
    transcribeWithTinyAsr: async () => "hola",
    ...overrides,
  };
  return { native, forget: () => (installed = false) };
}

it("offers the download again after a cancel, and reports only real failures", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  let download = Promise.withResolvers<void>();
  const { native } = phone({
    downloadTinyAsr: () => (download = Promise.withResolvers<void>()).promise,
    cancelTinyAsrDownload: () => download.reject(new Error("cancelled")),
  });
  const tinyAsr = createNativeTinyAsr(() => native);

  const cancelled = tinyAsr.download();
  expect(tinyAsr.getSnapshot().state).toBe("downloading");
  tinyAsr.cancelDownload();
  await cancelled;
  expect(tinyAsr.getSnapshot().state).toBe("missing");

  const failed = tinyAsr.download();
  download.reject(new Error("offline"));
  await failed;
  expect(tinyAsr.getSnapshot().state).toBe("failed");
});

it("stops offering the model once its files are gone", async () => {
  const { native, forget } = phone({
    transcribeWithTinyAsr: async () => {
      forget();
      throw new Error("damaged");
    },
  });
  const tinyAsr = createNativeTinyAsr(() => native);
  await tinyAsr.download();
  expect(tinyAsr.getSnapshot().state).toBe("ready");

  const { signal } = new AbortController();
  const recording = await tinyAsr.transcriber.prepare({ signal });
  await expect(recording.transcribe("/recording.m4a", { signal })).rejects.toMatchObject({
    code: "transcription-failed",
  });
  expect(tinyAsr.getSnapshot().state).toBe("missing");
});
