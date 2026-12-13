import { createHash } from "node:crypto";

/**
 * Prop helpers (道具工具).
 *
 * Ported from dramaclaw's generators/prompt_builder.py:
 *  - computePropTag(): a stable visible token for a prop id
 *  - resolvePropMarkerTags(): [[prop_id]] → "prop_id [TAG_abcd]"
 *  - canonicalPropReferencePath(): path-as-id for the reference sheet
 */

/** Marker palette for the sketch stage — identification colour only. */
/**
 * Crop the FRONT view out of a three-view prop sheet.
 *
 * A three-view sheet is a layout, not a picture. Handed to the image model
 * as a reference, it copies the layout and renders a three-panel image
 * instead of the shot. The character sheet has the same problem and is
 * cropped the same way (see character-reference.ts).
 *
 * Falls back to the original file when anything goes wrong.
 */
export async function preparePropReference(refPath: string): Promise<string> {
  try {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const crypto = await import("node:crypto");
    const { execFile } = await import("node:child_process");
    if (!fs.existsSync(refPath)) return refPath;

    const { width, height } = await probeImageSize(refPath);
    if (!width || !height) return refPath;
    // Only a wide sheet needs cropping; a square photo is already one view.
    if (width / height < 1.4) return refPath;

    const panelW = Math.floor(width / 3);
    const cropW = Math.floor(panelW * 0.94);
    const cropH = Math.floor(height * 0.94);
    const cropX = Math.floor((panelW - cropW) / 2);
    const cropY = Math.floor(height * 0.03);

    const uploadDir = process.env.UPLOAD_DIR || "./uploads";
    const cacheDir = path.resolve(uploadDir, "tmp", "prop-refs");
    fs.mkdirSync(cacheDir, { recursive: true });
    const hash = crypto
      .createHash("md5")
      .update(refPath)
      .digest("hex")
      .slice(0, 12);
    const out = path.join(cacheDir, `${hash}.png`);
    if (fs.existsSync(out)) return out;

    await new Promise<void>((resolve, reject) => {
      execFile(
        "ffmpeg",
        [
          "-v",
          "error",
          "-y",
          "-i",
          refPath,
          "-vf",
          `crop=${cropW}:${cropH}:${cropX}:${cropY}`,
          out,
        ],
        (err) => (err ? reject(err) : resolve()),
      );
    });

    return fs.existsSync(out) ? out : refPath;
  } catch {
    return refPath;
  }
}

async function probeImageSize(
  file: string,
): Promise<{ width: number; height: number }> {
  const { execFile } = await import("node:child_process");
  return new Promise((resolve) => {
    execFile(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height",
        "-of",
        "csv=p=0",
        file,
      ],
      (err, stdout) => {
        if (err) return resolve({ width: 0, height: 0 });
        const [w, h] = stdout
          .trim()
          .split(",")
          .map((v) => Number(v.trim()));
        resolve({ width: w || 0, height: h || 0 });
      },
    );
  });
}

export const PROP_MARKER_COLORS = [
  "#B71C1C DEEP CRIMSON",
  "#0D47A1 DEEP BLUE",
  "#1B5E20 DEEP GREEN",
  "#E65100 DEEP ORANGE",
  "#4A148C DEEP PURPLE",
  "#006064 DEEP TEAL",
  "#880E4F WINE",
  "#33691E OLIVE",
];

export function propMarkerColor(index: number): string {
  return PROP_MARKER_COLORS[index % PROP_MARKER_COLORS.length];
}

/**
 * A short, stable, readable tag for a prop id.
 *
 * Latin letters are kept as-is, CJK characters collapse to their pinyin
 * initial when the pinyin table is available and to their Unicode block
 * otherwise, and four hash digits keep two different props from sharing a
 * tag.
 */
export function computePropTag(propId: string): string {
  const id = (propId ?? "").trim();
  if (!id) return "[]";
  const initials: string[] = [];
  for (const ch of id) {
    if (/[a-zA-Z0-9]/.test(ch)) {
      initials.push(ch.toUpperCase());
    } else if (/[\u4e00-\u9fff]/.test(ch)) {
      // No pinyin dependency here — use a stable per-character bucket so the
      // tag stays deterministic across machines.
      initials.push(String.fromCharCode(65 + (ch.codePointAt(0) ?? 0) % 26));
    }
  }
  const head = initials.join("") || "PROP";
  const hash = createHash("md5").update(id, "utf8").digest("hex").slice(0, 4);
  return `[${head}_${hash}]`;
}

/**
 * Replace [[prop_id]] markers with "name [TAG]" so the prompt keeps both the
 * semantics ("那把剑") and a visible identity token.
 */
export function resolvePropMarkerTags(text: string, names?: Map<string, string>): string {
  if (!text) return text;
  return text.replace(/\[\[([^\]]+)\]\]/g, (match, rawId: string) => {
    const id = rawId.trim();
    if (!id) return match;
    const name = names?.get(id) ?? id;
    return `${name} ${computePropTag(id)}`;
  });
}

/** Extract the prop ids mentioned by [[...]] markers. */
export function extractPropIdsFromMarkers(text: string): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const match of text.matchAll(/\[\[([^\]]+)\]\]/g)) {
    const id = match[1].trim();
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/** Filesystem-safe version of a prop name (the reference sheet lives in a directory). */
export function safePropDirName(name: string): string {
  return (name ?? "")
    .trim()
    .replace(/[/\\:*?"<>|]/g, "_")
    .replace(/\s+/g, "_")
    .slice(0, 60);
}

/** Canonical relative path of a prop reference sheet (path-as-id). */
export function canonicalPropReferencePath(propName: string): string {
  return `uploads/props/${safePropDirName(propName)}/reference_3view.png`;
}
