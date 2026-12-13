import { db } from "@/lib/db";
import { props as propTable, scenes as sceneTable, shotProps, shots } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { id as genId } from "@/lib/id";
import { matchSceneByText } from "@/lib/scene-matcher";

/** Aliases are stored as a JSON string (or a plain array in some rows). */
export function safeParseAliases(value: string[] | string | null | undefined): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v));
  try {
    const parsed = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? parsed.map((v) => String(v)) : [];
  } catch {
    return [];
  }
}

export interface TrackedProp {
  id: string;
  name: string;
  aliases?: string[] | string | null;
}

export interface TrackedScene {
  id: string;
  title: string;
  aliases?: string[] | string | null;
}

function shotTextOf(shot: Record<string, unknown>): string {
  return [
    shot.startFrame,
    shot.endFrame,
    shot.motionScript,
    shot.videoScript,
    shot.focalPoint,
    shot.compositionGuide,
    shot.prompt,
    shot.sceneDescription,
  ]
    .map((v) => (typeof v === "string" ? v : ""))
    .join("\n");
}

/**
 * Bind a shot to its scene (场景) and its props (道具).
 *
 * This lives in one place on purpose. The streaming split endpoint and the
 * background split task used to have their own copies, and the streaming one
 * simply dropped the model's scene/props — so the reference sheets were
 * built, stored, and then never reached the renderer.
 */
export async function attachSceneAndProps(params: {
  shotId: string;
  projectId: string;
  episodeId?: string | null;
  shot: Record<string, unknown>;
  propRows: TrackedProp[];
  sceneRows: TrackedScene[];
  /** Scene already known for this shot (the scene group it belongs to). */
  fallbackSceneId?: string | null;
}): Promise<{ sceneId: string | null; propCount: number }> {
  const { shotId, projectId, episodeId, shot, propRows, sceneRows } = params;
  const shotText = shotTextOf(shot);

  // --- scene ---
  let sceneId: string | null = null;
  const namedScene = ((shot.scene as string) || "").trim();
  if (namedScene) {
    const matched = sceneRows.find(
      (sc) =>
        sc.title === namedScene ||
        safeParseAliases(sc.aliases).includes(namedScene),
    );
    if (matched) sceneId = matched.id;
    else console.warn(`[ShotAssets] unknown scene referenced: ${namedScene}`);
  }
  if (!sceneId && params.fallbackSceneId) {
    sceneId = params.fallbackSceneId;
  }
  if (!sceneId && sceneRows.length === 1) {
    // One tracked location for the whole project: it is this shot's scene.
    sceneId = sceneRows[0].id;
  }
  if (!sceneId && sceneRows.length > 1) {
    // The name may appear in the frame description instead of the field.
    const byText = sceneRows.find((sc) => shotText.includes(sc.title));
    if (byText) sceneId = byText.id;
  }
  if (!sceneId && sceneRows.length > 1) {
    // Titles are "地点·子空间" while the shot says it in words, so the exact
    // match above rarely fires. Score the scenes by their specific tokens.
    const scored = matchSceneByText(shotText, sceneRows);
    if (scored) {
      sceneId = scored.scene.id;
      console.log(
        `[ShotAssets] scene matched by tokens: ${scored.scene.title} (${scored.matched.join("、")})`,
      );
    }
  }
  if (sceneId) {
    await db.update(shots).set({ sceneId }).where(eq(shots.id, shotId));
  }

  // --- props ---
  const attached = new Set<string>();
  const attach = async (
    prop: TrackedProp,
    state: string,
    stateDescription: string,
  ) => {
    if (attached.has(prop.id)) return;
    attached.add(prop.id);
    await db.insert(shotProps).values({
      id: genId(),
      shotId,
      episodeId: episodeId ?? null,
      propId: prop.id,
      propName: prop.name,
      state,
      stateDescription,
      createdAt: new Date(),
    });
  };

  const named = ((shot.props as string[]) || []).filter(
    (n): n is string => typeof n === "string" && n.trim().length > 0,
  );
  const states = (shot.propStates as Array<{ prop?: string; state?: string; stateDescription?: string }>) || [];
  for (const rawName of named) {
    const propName = rawName.trim();
    const prop = propRows.find(
      (p) => p.name === propName || safeParseAliases(p.aliases).includes(propName),
    );
    if (!prop) {
      console.warn(`[ShotAssets] unknown prop referenced: ${propName}`);
      continue;
    }
    const stateRow = states.find((s) => (s.prop ?? "").trim() === propName);
    await attach(prop, stateRow?.state ?? "", stateRow?.stateDescription ?? "");
  }

  // Fallback: a tracked prop that is named in the frame description is in
  // the frame. The model sometimes omits the props array even when the
  // names were on the menu, and a missed prop means a missed anchor.
  //
  // Order matters: the renderer can only afford one prop reference, so the
  // prop that appears EARLIEST in the shot description is treated as the
  // prominent one and gets the slot.
  const textMatched = propRows
    .filter((prop) => !attached.has(prop.id))
    .map((prop) => {
      const names = [prop.name, ...safeParseAliases(prop.aliases)].filter(
        (n) => !!n && n.length > 1,
      );
      let at = -1;
      for (const n of names) {
        const idx = shotText.indexOf(n);
        if (idx >= 0 && (at < 0 || idx < at)) at = idx;
      }
      return { prop, at };
    })
    .filter((x) => x.at >= 0)
    .sort((a, b) => a.at - b.at);
  for (const { prop } of textMatched) {
    await attach(prop, "", "");
  }

  return { sceneId, propCount: attached.size };
}

/** Load the tracked props and scenes of a project. */
export async function loadTrackedAssets(projectId: string) {
  const [propRows, sceneRows] = await Promise.all([
    db.select().from(propTable).where(eq(propTable.projectId, projectId)),
    db.select().from(sceneTable).where(eq(sceneTable.projectId, projectId)),
  ]);
  return { propRows, sceneRows };
}