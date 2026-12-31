import {
  TINY_ASR_LABEL,
  TINY_ASR_SIZE,
  type VoiceTranscriber,
} from "@t3tools/client-runtime/voice-input";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { speechModelDownloadPercent } from "@t3tools/shared/speech";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { Platform } from "react-native";

import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { tinyAsr } from "../../native/tinyAsr";
import { saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { tinyAsrEnabledAtom, tinyAsrModelAtom } from "../voice-input/VoiceInputProvider";
import { SettingsSection } from "./components/SettingsSection";

const SYSTEM_SPEECH = Platform.OS === "android" ? "Google speech services" : "Apple Speech";

/** What transcribes recordings that stay on this device: the system, or a model T3 Code downloads. */
export function OnDeviceVoiceSection(props: {
  readonly system: VoiceTranscriber | null | "checking";
  readonly systemStatus: string;
  readonly unavailable: string;
}) {
  const gt = useGT();
  const enabled = useAtomValue(tinyAsrEnabledAtom);
  const { state, downloaded } = useAtomValue(tinyAsrModelAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  return (
    <SettingsSection
      title={gt`On-device transcription`}
      footer={
        enabled
          ? state !== "ready" && props.system !== null
            ? gt`Dictation uses ${{ service: SYSTEM_SPEECH }} until ${{ model: TINY_ASR_LABEL }} is downloaded.`
            : undefined
          : props.system === null
            ? props.unavailable
            : undefined
      }
    >
      <ListChoiceRow
        label={SYSTEM_SPEECH}
        description={props.systemStatus}
        selected={!enabled}
        onPress={() => void savePreferences({ tinyAsrEnabled: false })}
      />
      <ListChoiceRow
        label={TINY_ASR_LABEL}
        description={gt`English, Spanish, Italian, and Portuguese. Works offline after a ${{ size: formatBytes(TINY_ASR_SIZE) }} download.`}
        separated
        selected={enabled}
        onPress={() => {
          void savePreferences({ tinyAsrEnabled: true });
          if (state !== "ready") void tinyAsr.download();
        }}
      />
      {!enabled && state !== "ready" ? null : state === "downloading" ? (
        <ListActionRow
          icon="xmark"
          label={gt`Cancel download`}
          description={gt`${{ percent: speechModelDownloadPercent(downloaded, TINY_ASR_SIZE) }}% downloaded`}
          onPress={tinyAsr.cancelDownload}
        />
      ) : state === "ready" ? (
        <ListActionRow
          icon="trash"
          label={gt`Remove model`}
          description={gt`Ready`}
          onPress={() => void tinyAsr.remove()}
        />
      ) : (
        <ListActionRow
          icon="arrow.down.circle"
          label={gt`Download model`}
          problem={
            state === "failed"
              ? gt`Could not download. Check your connection and free storage.`
              : undefined
          }
          onPress={() => void tinyAsr.download()}
        />
      )}
    </SettingsSection>
  );
}
