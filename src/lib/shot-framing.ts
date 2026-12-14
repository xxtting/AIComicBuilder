/**
 * The framing of one shot, taken from the composition guide the shot split
 * wrote ("景别:特写 | 角度:前景遮挡 | 层次:…").
 *
 * Both frames of a shot AND the clip between them have to keep it: a first
 * frame that came back as a wide room shot while the last one was a
 * close-up gave the video model a jump it could not interpolate — it
 * painted the character twice.
 */
export interface ShotFraming {
  size: string;
  angle: string;
}

export function extractShotFraming(compositionGuide: string | null | undefined): ShotFraming {
  const text = compositionGuide ?? "";
  const size = /景别[:：]\s*([^|｜\n]+)/.exec(text)?.[1]?.trim() ?? "";
  const angle = /角度[:：]\s*([^|｜\n]+)/.exec(text)?.[1]?.trim() ?? "";
  return { size, angle };
}