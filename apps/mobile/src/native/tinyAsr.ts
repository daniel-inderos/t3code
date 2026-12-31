import { createNativeTinyAsr, type NativeTinyAsr } from "@t3tools/client-runtime/voice-input";
import { requireOptionalNativeModule } from "expo";

const native = requireOptionalNativeModule<Partial<NativeTinyAsr>>("T3VoiceTranscription");
const hasTinyAsr = (module: Partial<NativeTinyAsr> | null): module is NativeTinyAsr =>
  module?.transcribeWithTinyAsr !== undefined;

export const tinyAsr = createNativeTinyAsr(() => (hasTinyAsr(native) ? native : null));
