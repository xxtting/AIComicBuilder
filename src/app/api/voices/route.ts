import { NextResponse } from "next/server";
import { VOICE_CATALOG } from "@/lib/voice-catalog";

export async function GET() {
  return NextResponse.json({ voices: VOICE_CATALOG });
}