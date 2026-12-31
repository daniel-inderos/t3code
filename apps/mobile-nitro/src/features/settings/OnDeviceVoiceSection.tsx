import { useAtomValue } from "@effect/atom-react";
import { TINY_ASR_LABEL, TINY_ASR_SIZE } from "@t3tools/client-runtime/voice-input";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { speechModelDownloadPercent } from "@t3tools/shared/speech";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";

import { useMessages } from "../../i18n/messages.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { tinyAsr } from "../../state/voice.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTinyAsrModel } from "../voice/voiceSession.ts";
import { ActionRow, ChoiceRow } from "./controls.tsx";

const SYSTEM_SPEECH = Platform.OS === "android" ? "Google speech services" : "Apple Speech";

/** What transcribes recordings that stay on this device: the system, or a model T3 Code downloads. */
export function OnDeviceVoiceSection(props: {
  readonly systemAvailable: boolean;
  readonly unavailable: string;
}) {
  const m = useMessages();
  const enabled = useAtomValue(preferencesAtom, (prefs) => prefs.tinyAsrEnabled);
  const { state, downloaded } = useTinyAsrModel();
  const footer = enabled
    ? state !== "ready" && props.systemAvailable
      ? m(
          msg`Dictation uses ${{ service: SYSTEM_SPEECH }} until ${{ model: TINY_ASR_LABEL }} is downloaded.`,
        )
      : null
    : props.systemAvailable
      ? null
      : props.unavailable;
  const choose = (tinyAsrEnabled: boolean) =>
    // The switch already shows the choice, and it is saved with the next change.
    void savePreferences({ tinyAsrEnabled }).catch(() => {});
  return (
    <GroupedSection
      title={m(msg("On-device transcription"))}
      {...(footer === null ? {} : { footer })}
    >
      <ChoiceRow
        title={SYSTEM_SPEECH}
        description={
          props.systemAvailable ? m(msg("Ready")) : m(msg("Not available on this device"))
        }
        selected={!enabled}
        onPress={() => choose(false)}
      />
      <ChoiceRow
        title={TINY_ASR_LABEL}
        description={m(
          msg`English, Spanish, Italian, and Portuguese. Works offline after a ${{ size: formatBytes(TINY_ASR_SIZE) }} download.`,
        )}
        selected={enabled}
        onPress={() => {
          choose(true);
          if (state !== "ready") void tinyAsr.download();
        }}
      />
      {!enabled && state !== "ready" ? null : state === "downloading" ? (
        <ActionRow
          icon="xmark"
          title={m(msg("Cancel download"))}
          line={m(
            msg`${{ percent: speechModelDownloadPercent(downloaded, TINY_ASR_SIZE) }}% downloaded`,
          )}
          onPress={tinyAsr.cancelDownload}
        />
      ) : state === "ready" ? (
        <ActionRow
          icon="trash"
          title={m(msg("Remove model"))}
          line={m(msg("Ready"))}
          onPress={() => void tinyAsr.remove()}
        />
      ) : (
        <ActionRow
          icon="arrow.down.circle"
          title={m(msg("Download model"))}
          problem={
            state === "failed"
              ? m(msg("Could not download. Check your connection and free storage."))
              : undefined
          }
          onPress={() => void tinyAsr.download()}
        />
      )}
    </GroupedSection>
  );
}
