import { safeParseAliases, type TrackedScene } from "@/lib/pipeline/shot-assets";

/**
 * Split a scene title into meaningful tokens.
 *
 * Scene titles are written as "地点·子空间" ("七号楼·楼道") while the shot
 * text says it in words ("七号楼狭窄楼道内"). An exact substring match
 * therefore almost never fires — that is why 94 shots ended up with no scene
 * at all and every shot invented its own room.
 */
function tokenizeScene(text: string): string[] {
  return text
    .split(/[·・\-—_/,，、|｜\s（）()]+/u)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

export interface SceneMatch {
  scene: TrackedScene;
  score: number;
  matched: string[];
}

/**
 * Score every tracked scene against the shot text and return the best one.
 *
 * The head of the shot text carries the location ("2078年6月1日00:02，
 * 七号楼狭窄楼道内，初夏深夜。"), so the head is weighted first: a mention
 * further down the text is usually a passing reference, not the place the
 * shot happens in.
 */
export function matchSceneByText(
  shotText: string,
  sceneRows: TrackedScene[],
): SceneMatch | null {
  if (!sceneRows.length || !shotText) return null;

  const head = shotText.slice(0, 160);
  const tail = shotText.slice(160);

  // Tokens that show up in more than half of the scenes are not specific
  // enough to identify a place ("七号楼" is in three of them).
  const tokenCounts = new Map<string, number>();
  for (const sc of sceneRows) {
    const tokens = new Set([
      ...tokenizeScene(sc.title),
      ...safeParseAliases(sc.aliases),
    ]);
    for (const t of tokens) tokenCounts.set(t, (tokenCounts.get(t) ?? 0) + 1);
  }
  const genericThreshold = Math.max(1, Math.floor(sceneRows.length / 2));

  let best: SceneMatch | null = null;
  for (const sc of sceneRows) {
    const tokens = Array.from(
      new Set([...tokenizeScene(sc.title), ...safeParseAliases(sc.aliases)]),
    ).filter((t) => (tokenCounts.get(t) ?? 0) <= genericThreshold);

    const matched: string[] = [];
    let score = 0;
    for (const t of tokens) {
      if (head.includes(t)) {
        // A match in the location sentence is worth more than one later on.
        score += t.length * 3;
        matched.push(t);
      } else if (tail.includes(t)) {
        score += t.length;
        matched.push(t);
      }
    }
    if (score === 0) continue;
    if (!best || score > best.score) {
      best = { scene: sc, score, matched };
    }
  }
  return best;
}