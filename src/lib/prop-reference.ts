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
