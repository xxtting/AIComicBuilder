import { NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { synthesizeSpeech } from "@/lib/tts/minimax-tts";
import { VOICE_BY_ID, VOICE_PREVIEW_TEXT } from "@/lib/voice-catalog";
import { loadStoredModelSettings } from "@/lib/ai/server-model-config";

const uploadDir = process.env.UPLOAD_DIR || "./uploads";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    voiceId?: string;
    text?: string;
  };
  const voiceId = (body.voiceId ?? "").trim();
  if (!voiceId) {
    return NextResponse.json({ error: "voiceId is required" }, { status: 400 });
  }

  const settings =
    (await loadStoredModelSettings("")) ??
    (await loadStoredModelSettings("77f5d503c753465bbb4daa6164620d05"));
  const providers = (settings?.providers ?? []) as Array<{
    baseUrl?: string;
    apiKey?: string;
  }>;
  const ttsProvider = providers.find(
    (p) => p.apiKey && /minimaxi|minimax/i.test(p.baseUrl ?? ""),
  );
  if (!ttsProvider) {
    return NextResponse.json(
      { error: "No MiniMax API key found for text-to-speech." },
      { status: 400 },
    );
  }

  const text = (body.text ?? "").trim() || VOICE_PREVIEW_TEXT;
  const key = crypto
    .createHash("md5")
    .update(`${voiceId}:${text}`)
    .digest("hex")
    .slice(0, 12);
  const relDir = path.join("audio", "voice-previews");
  const absDir = path.resolve(uploadDir, relDir);
  fs.mkdirSync(absDir, { recursive: true });
  const fileName = `${key}.mp3`;
  const absPath = path.join(absDir, fileName);

  try {
    if (!fs.existsSync(absPath)) {
      await synthesizeSpeech({
        text,
        voice: { voiceId, speed: 1, pitch: 0, vol: 1 },
        apiKey: ttsProvider.apiKey as string,
        baseUrl: ttsProvider.baseUrl,
        outputPath: absPath,
      });
    }
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "voice preview failed" },
      { status: 502 },
    );
  }

  const relPath = path.posix.join(relDir.split(path.sep).join("/"), fileName);
  return NextResponse.json({
    url: `/api/uploads/${relPath}`,
    voiceId,
    label: VOICE_BY_ID.get(voiceId)?.label ?? voiceId,
  });
}