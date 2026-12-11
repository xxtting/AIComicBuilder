import fs from "node:fs";
import path from "node:path";

/**
 * MiniMax text-to-speech.
 *
 * The platform already stores a MiniMax API key for the text models, so the
 * same key drives the voices. The endpoint returns the audio as a hex string.
 */

export interface TtsVoiceSettings {
  voiceId: string;
  speed?: number;
  pitch?: number;
  vol?: number;
}

export interface TtsResult {
  path: string;
  durationSeconds: number;
}

/**
 * System voices that answered on the MiniMax endpoint. Anything not in this
 * list is rejected by the API with "voice id not exist".
 */
export const SYSTEM_VOICES: Record<string, string> = {
  "young_male": "Chinese (Mandarin)_Reliable_Executive",
  "warm_male": "audiobook_male_1",
  "presenter_male": "presenter_male",
  "young_female": "female-shaonv",
  "sweet_female": "female-tianmei",
  "mature_female": "female-chengshu",
  "warm_female": "Chinese (Mandarin)_Warm_Bestie",
};

/**
 * Pick a voice for a character from its voice profile.
 *
 * Falls back to a stable per-character choice so two characters never share
 * the same voice by accident.
 */
export function pickVoiceForCharacter(profile: {
  gender?: string | null;
  ageRange?: string | null;
  timbre?: string | null;
} | null | undefined, seed = ""): TtsVoiceSettings {
  const gender = (profile?.gender ?? "").toLowerCase();
  const age = (profile?.ageRange ?? "").toLowerCase();
  const timbre = (profile?.timbre ?? "").toLowerCase();

  const female = gender.includes("女") || gender.includes("female");
  const ageNumber = Number((profile?.ageRange ?? "").match(/(\d{1,3})/)?.[1] ?? NaN);
  const young =
    /少年|少女|青年|child|teen|young/.test(age + timbre) ||
    (Number.isFinite(ageNumber) && ageNumber > 0 && ageNumber < 20);
  const warm = /温|柔|和|warm|gentle/.test(timbre);

  let key: string;
  if (female) {
    if (young) key = "young_female";
    else if (warm) key = "warm_female";
    else key = "mature_female";
  } else {
    if (young) key = "young_male";
    else if (warm) key = "warm_male";
    else key = "presenter_male";
  }

  // Alternate between the closest matches for characters of the same type
  // so a scene does not sound like one person reading every line.
  const alternates = female
    ? ["young_female", "sweet_female", "mature_female", "warm_female"]
    : ["young_male", "warm_male", "presenter_male"];
  if (seed && !young) {
    let h = 0;
    for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
    key = alternates[h % alternates.length];
  }

  return { voiceId: SYSTEM_VOICES[key] ?? SYSTEM_VOICES.presenter_male, speed: 1, pitch: 0, vol: 1 };
}

/**
 * Synthesize one line and write it as an mp3 file.
 */
export async function synthesizeSpeech(params: {
  text: string;
  voice: TtsVoiceSettings;
  apiKey: string;
  baseUrl?: string;
  model?: string;
  outputPath: string;
}): Promise<TtsResult> {
  const base = (params.baseUrl ?? "https://api.minimaxi.com/v1").replace(/\/$/, "");
  const body = {
    model: params.model ?? "speech-02-hd",
    text: params.text,
    stream: false,
    voice_setting: {
      voice_id: params.voice.voiceId,
      speed: params.voice.speed ?? 1,
      vol: params.voice.vol ?? 1,
      pitch: params.voice.pitch ?? 0,
    },
    audio_setting: {
      sample_rate: 32000,
      bitrate: 128000,
      format: "mp3",
      channel: 1,
    },
  };

  const res = await fetch(`${base}/t2a_v2`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${params.apiKey}`,
    },
    body: JSON.stringify(body),
  });

  const json = (await res.json()) as {
    base_resp?: { status_code?: number; status_msg?: string };
    data?: { audio?: string };
  };
  const code = json.base_resp?.status_code;
  if (!res.ok || (code !== undefined && code !== 0) || !json.data?.audio) {
    throw new Error(
      `MiniMax TTS failed (${code ?? res.status}): ${json.base_resp?.status_msg ?? "no audio returned"}`,
    );
  }

  fs.mkdirSync(path.dirname(params.outputPath), { recursive: true });
  fs.writeFileSync(params.outputPath, Buffer.from(json.data.audio, "hex"));

  return {
    path: params.outputPath,
    durationSeconds: await probeAudioDuration(params.outputPath),
  };
}

function probeAudioDuration(file: string): Promise<number> {
  return new Promise((resolve) => {
    import("node:child_process").then(({ execFile }) => {
      execFile(
        "ffprobe",
        ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file],
        (err, stdout) => {
          const d = parseFloat(stdout?.toString().trim() ?? "");
          resolve(Number.isFinite(d) ? d : 0);
        },
      );
    });
  });
}

/**
 * Map an emotion tag to speech parameters.
 *
 * The shot layer writes the emotion of every line. MiniMax has no emotion
 * parameter, so it is expressed through speed and pitch.
 */
export function emotionToVoiceParams(emotion: string | null | undefined): {
  speed: number;
  pitch: number;
} {
  const e = (emotion ?? "").trim();
  if (!e) return { speed: 1, pitch: 0 };
  // The endpoint takes integers: speed 0 = slow / 1 = normal / 2 = fast,
  // pitch is an offset in steps (-2 … +2).
  if (/愤怒|恼怒|急切|急躁|rage|angry|furious/i.test(e)) return { speed: 2, pitch: 1 };
  if (/哽咽|颤抖|哀求|哭|choke|sob/i.test(e)) return { speed: 0, pitch: 1 };
  if (/悲伤|难过|绝望|哀伤|sad|grief/i.test(e)) return { speed: 0, pitch: -1 };
  if (/低沉|压抑|阴冷|冰冷/i.test(e)) return { speed: 0, pitch: -2 };
  if (/犹豫|迟疑|hesitat/i.test(e)) return { speed: 0, pitch: 0 };
  if (/急促|慌张|惊慌|panic/i.test(e)) return { speed: 2, pitch: 1 };
  if (/高兴|轻快|欣喜|笑|happy/i.test(e)) return { speed: 2, pitch: 2 };
  if (/克制|平静|冷静|淡淡|冷漠|calm/i.test(e)) return { speed: 1, pitch: 0 };
  if (/试探|挑衅|嘲讽|teasing/i.test(e)) return { speed: 1, pitch: 1 };
  return { speed: 1, pitch: 0 };
}
