import path from "path";
import { db } from "@/lib/db";
import { shots, characters, projects, episodes, characterCostumes, storyboardVersions } from "@/lib/db/schema";
import { resolveImageProvider } from "@/lib/ai/provider-factory";
import { stableSeed } from "@/lib/ai/providers/comfyui";
import { prepareCharacterReference } from "@/lib/character-reference";
import { DEFAULT_NEGATIVE_PROMPT } from "@/lib/ai/providers/comfyui";
import { ratioToImageOpts } from "@/lib/ai/image-options";
import { resolveTaskModelConfig } from "./resolve-task-model-config";

/**
 * Maximum number of reference images attached to a single render.
 *
 * 0 means unlimited. Default 3 — measured sweet spot on a 10GB card.
 */
export function resolveMaxRefs(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env.COMFYUI_MAX_REFS;
  if (!raw || raw.trim() === "") return 3;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    console.warn(`[frame-generate] invalid COMFYUI_MAX_REFS="${raw}", falling back to 3`);
    return 3;
  }
  return Math.floor(parsed);
}
import type { ModelConfigPayload } from "@/lib/ai/provider-factory";
import {
  buildFirstFramePrompt,
  buildLastFramePrompt,
} from "@/lib/ai/prompts/frame-generate";
import { resolveSlotContents } from "@/lib/ai/prompts/resolver";
import { eq, and, lt, desc } from "drizzle-orm";
import { props as propTable, shotProps, scenes as sceneTable } from "@/lib/db/schema";
import { buildSceneEffectivePrompt } from "@/lib/scene-reference";
import { preparePropReference } from "@/lib/prop-reference";
import type { Task } from "@/lib/task-queue";
import { getActiveAsset, insertAssetVersion, patchAsset } from "@/lib/shot-asset-utils";
import { extractMotionBeats } from "@/lib/ai/prompts/video-generate";
import { loadSceneCanonicalClock } from "@/lib/scene-contract-data";
import { normalizeSceneClock } from "@/lib/ai/prompts/scene-contract";

/**
 * Reference image index map.
 *
 * The reference images are attached in order, so <image1> is the first
 * character, <image2> the second and so on. Without this map the model has
 * no way to know which face belongs to which name.
 */
type RefKind = "char" | "scene" | "prop" | "anchor";

/**
 * Turn a CHARACTER SHEET description into something usable inside a shot.
 *
 * The sheet description says things like "自然站立，正面朝向观众，双脚与肩
 * 同宽…平静中性表情" — a mannequin pose for the sheet. Handed to the image
 * model in a shot it makes every character stand like a catalogue model,
 * which is how a two-person shot turned into a line-up of six.
 *
 * Measured: same prompt, same references, with the character descriptions
 * removed → one person in a proper scene; with them → a row of duplicates.
 */
function toShotAppearance(description: string): string {
  let d = description || "";
  // The sheet marker ("character sheet, full body, eye level").
  d = d.replace(/角色设定采用平视全身镜头[—–-]*/g, "");
  // The neutral standing pose.
  d = d.replace(/自然站立，正面朝向观众[^。]*。/g, "");
  d = d.replace(/自然站立[^。]*。/g, "");
  d = d.replace(/站立设定中/g, "");
  d = d.replace(/静态时/g, "");
  d = d.replace(/\s*；\s*。/g, "。");
  d = d.replace(/^\s*[，、；]\s*/, "");
  return d.trim();
}

/**
 * The reference map MUST follow the order the images are actually pushed in.
 *
 * The images go out as [characters..., scene, props...] (plus the previous
 * frame first for the last frame), while the map used to be built as
 * [characters..., props...]. The model was therefore told that image2 was
 * the ceramic bowl when image2 was the scene plate — a contradiction that
 * made it paint crowds of duplicated people instead of the shot.
 */
function buildReferenceMap(entries: Array<{ kind: RefKind; label: string }>): string {
  if (!entries.length) return "";
  const out = ["", "=== 参考图对应关系 ==="];
  entries.forEach((e, i) => {
    if (e.kind === "char") {
      out.push(`<image${i + 1}> = 角色 ${e.label}（单张正面照，锁定脸、发型、服装）`);
    } else if (e.kind === "scene") {
      out.push(`<image${i + 1}> = 场景母图「${e.label}」（只用来锁定这个地点的建筑结构与陈设）`);
    } else if (e.kind === "prop") {
      out.push(`<image${i + 1}> = 道具 ${e.label}（单视角照片，只用来锁定造型、材质与磨损）`);
    } else {
      out.push(`<image${i + 1}> = ${e.label}（视觉锚点，与它保持同一构图与人物）`);
    }
  });
  out.push("（只输出一张画面，不要画成多格设定表，不要并排画多个视角或多个物体）");
  const chars = entries.filter((e) => e.kind === "char").map((e) => e.label);
  const props = entries.filter((e) => e.kind === "prop").map((e) => e.label);
  if (chars.length) {
    out.push(
      `（画面中出现的${chars.join("、")}必须与对应参考图保持同一张脸、同一身衣服、同一发型）`,
    );
  }
  if (props.length) {
    out.push(
      `（画面中的${props.join("、")}必须与对应参考图保持同一造型、同一材质、同一磨损与细节，不得替换成另一个同类物品）`,
    );
  }
  return out.join("\n");
}

/**
 * The prop identity lock, ported from dramaclaw's prompt_builder.
 *
 * A prop reference locks the object identity; the shot wording may add
 * temporary state (a broken sword), but the object stays the same object.
 */
/**
 * The scene anchor, ported from dramaclaw's SCENE ANCHORS block.
 *
 * The scene reference locks the architecture, the materials and the fixed
 * fixtures of the location. Time of day may change the light only - it must
 * not redesign the place.
 */
function buildSceneAnchor(scene: {
  title: string;
  effectivePrompt: string;
}): string {
  if (!scene) return "";
  // The scene description carries a "禁止元素" list written for the MASTER
  // PLATE (the empty location). Injecting it into a shot prompt made the
  // model ban the very props the shot needs — the scene said "禁止：碗、
  // 铜钱" while the shot said "粗瓷碗必须在画面里".
  const description = scene.effectivePrompt
    .split("\n")
    .filter((line) => !/^禁止元素[:：]/.test(line.trim()))
    .join("\n");
  return [
    "",
    "=== 场景（SCENE ANCHORS）===",
    `- 本镜头发生在场景「${scene.title}」。场景参考图锁定该地点的建筑结构、材质、固定陈设与环境身份`,
    "- 时段只改变光照，不改变结构、陈设和材质",
    "- 场景参考图只用来匹配建筑、材质、固定陈设与主要道具；它**不**决定时段光照、阴影方向、色调分级、天气与氛围——那些以本镜头的场景描述为准",
    "- 场景参考图**不**覆盖本镜头的取景、镜头距离、走位、机位高度、透视与人物位置；不要把场景图当底图，不要复制它的构图",
    "- **禁止照抄场景母图的景别**：母图是空场景的广角，本镜头的景别由本提示词开头的【本镜景别】决定；母图只提供建筑、材质和固定陈设",
    "- 场景参考图锁定的是「同一个地点」，不是「同一个镜头」：同一场景的所有镜头必须是同一套建筑与陈设，只允许人物姿态/表情与机位变化",
    "- 场景描述: " + description,
  ].join("\n");
}

function buildPropIdentityLock(
  props: Array<{ name: string; visualPrompt?: string; state?: string }>,
): string {
  if (!props.length) return "";
  const lines = [
    "",
    "=== 道具（PROP IDENTITY LOCK）===",
    "- 道具参考图锁定的是这个物品的身份：轮廓、比例、材质、表面磨损与关键细节",
    "- 镜头文字可以叠加临时状态，但不得把这个基准物品替换成另一个通用同类物",
    "- 使用道具参考图保持同一个物体身份，而不是一个相似的通用物件",
    "- 不要重新设计、简化或替换成另一个物品",
  ];
  for (const p of props) {
    lines.push(`- 道具「${p.name}」：${p.visualPrompt || "按参考图为准"}`);
    if (p.state) {
      lines.push(
        `- 道具「${p.name}」在本镜头的状态：${p.state}。状态只能叠加在基准造型之上，必须保留参考图的材质、配色、纹样与整体比例`,
      );
    }
  }
  return lines.join("\n");
}

export async function handleFrameGenerate(task: Task) {
  const payload = task.payload as {
    shotId: string;
    projectId: string;
    userId?: string;
    modelConfig?: ModelConfigPayload;
    /** Canvas ratio requested by the UI ("16:9" | "9:16" | "1:1"). */
    ratio?: string;
  };

  const [shot] = await db
    .select()
    .from(shots)
    .where(eq(shots.id, payload.shotId));

  if (!shot) throw new Error("Shot not found");

  const projectCharacters = await db
    .select()
    .from(characters)
    .where(eq(characters.projectId, payload.projectId));

  // Parse costume overrides from shot
  const rawCostumeOverrides = shot.costumeOverrides as string | null | undefined;
  const costumeOverrides: Record<string, string> = rawCostumeOverrides && rawCostumeOverrides.trim()
    ? JSON.parse(rawCostumeOverrides)
    : {};


  const [previousShot] = await db
    .select()
    .from(shots)
    .where(
      and(
        eq(shots.projectId, payload.projectId),
        lt(shots.sequence, shot.sequence)
      )
    )
    .orderBy(desc(shots.sequence))
    .limit(1);

  // Versioned uploads: assets of a storyboard version live in their own
  // folder, otherwise a version switch would overwrite the previous render.
  let uploadDir = process.env.UPLOAD_DIR || "./uploads";
  if (shot.versionId) {
    const [version] = await db
      .select({ label: storyboardVersions.label, projectId: storyboardVersions.projectId })
      .from(storyboardVersions)
      .where(eq(storyboardVersions.id, shot.versionId));
    if (version) {
      uploadDir = path.join(process.env.UPLOAD_DIR || "./uploads", "projects", version.projectId, version.label);
    }
  }

  const modelConfig = await resolveTaskModelConfig(payload);
  const ai = resolveImageProvider(modelConfig, uploadDir);

  // The app asks for a large canvas, but the diffusion model has a native
  // sweet spot — the ComfyUI provider clamps it. Keep the ratio explicit so
  // 16:9 / 9:16 / 1:1 actually change the output shape.
  const imageOpts = ratioToImageOpts(payload.ratio);

  const userId = payload.userId ?? "";
  const projectId = payload.projectId;
  const frameFirstSlots = await resolveSlotContents("frame_generate_first", { userId, projectId });
  const frameLastSlots = await resolveSlotContents("frame_generate_last", { userId, projectId });

  // Fetch color palette from project (or episode)
  let colorPalette = "";
  if (shot.episodeId) {
    const [episode] = await db.select().from(episodes).where(eq(episodes.id, shot.episodeId));
    if (episode?.colorPalette) colorPalette = episode.colorPalette;
  }
  if (!colorPalette) {
    const [project] = await db.select().from(projects).where(eq(projects.id, payload.projectId));
    if (project?.colorPalette) colorPalette = project.colorPalette;
  }

  // Build composition suffix
  let compositionSuffix = "";
  if (shot.compositionGuide) {
    // compositionGuide may carry the framing the shot layer decided
    // ("rule_of_thirds | 景别:中景 | 角度:过肩 | 层次:…"). Only the
    // technique belongs in an English image prompt.
    const technique = shot.compositionGuide
      .split("|")[0]
      .trim()
      .replace(/_/g, " ");
    if (technique) {
      compositionSuffix += `, ${technique} composition`;
    }
  }
  if (shot.focalPoint) {
    compositionSuffix += `, focus on ${shot.focalPoint}`;
  }
  if (shot.depthOfField === "shallow") {
    compositionSuffix += `, shallow depth of field, bokeh background`;
  } else if (shot.depthOfField === "deep") {
    compositionSuffix += `, deep focus, everything sharp`;
  }
  if (colorPalette) {
    compositionSuffix += `\n\nGLOBAL COLOR PALETTE (mandatory): ${colorPalette}. All frames must adhere to this color scheme.`;
  }

  // Build character height context for multi-character shots
  const shotPrompt = shot.prompt || "";
  const charsInPrompt = projectCharacters.filter(c => shotPrompt.includes(c.name));
  if (charsInPrompt.length > 1) {
    const heightInfo = charsInPrompt
      .filter(c => c.heightCm && c.heightCm > 0)
      .sort((a, b) => (b.heightCm || 170) - (a.heightCm || 170))
      .map(c => `${c.name}: ${c.heightCm}cm (${c.bodyType || "average"})`)
      .join(", ");
    if (heightInfo) {
      compositionSuffix += `. Character heights: ${heightInfo}. Maintain correct relative proportions`;
    }
  }

  await db
    .update(shots)
    .set({ status: "generating" })
    .where(eq(shots.id, payload.shotId));

  // Read first/last frame ASSET PROMPTS from the unified shot_assets table.
  // These were generated independently by `shot_keyframe_assets_generate`.
  // Fall back to legacy startFrameDesc/endFrameDesc if no asset rows exist (back-compat).
  const firstFrameAsset = await getActiveAsset(payload.shotId, "first_frame", 0);
  const lastFrameAsset = await getActiveAsset(payload.shotId, "last_frame", 0);

  // The frame descriptions must be the two STATES of the shot, not the
  // whole scene description. Both asset prompts usually carry the same
  // scene text, so the first and the last frame came out nearly identical —
  // there was nothing for the video model to animate, and the character
  // (whose name was missing from that text) simply vanished from the last
  // frame.
  //
  // The motion script is written as "0-2秒：… 6-8秒：…": the first and the
  // last beat ARE the two states.
  const motionBeats = extractMotionBeats(shot.motionScript || "");
  const startFrameDescText =
    motionBeats.start ?? firstFrameAsset?.prompt ?? shot.prompt ?? "";
  const endFrameDescText =
    motionBeats.end ?? lastFrameAsset?.prompt ?? shot.prompt ?? "";

  // Pick character refs to attach as visual anchors. Prefer characters listed
  // on the asset row; fall back to first 3 chars with reference images.
  const charsWithRefs = projectCharacters.filter((c) => !!c.referenceImage);
  const storedCharNames: string[] =
    firstFrameAsset?.characters && firstFrameAsset.characters.length > 0
      ? firstFrameAsset.characters
      : [];

  // Which characters belong to this frame.
  //
  // The old fallback ("no character list on the asset row → take the first
  // three characters of the project") attached people to empty establishing
  // shots. The model then followed the reference sheet instead of the
  // prompt and painted a character sheet into a shot that said
  // "画面内无人物".
  const noPeopleInFrame =
    /无人物|无人|空镜|没有人物|不见人物|无人在场/.test(
      startFrameDescText + "\n" + endFrameDescText,
    );
  const namedInFrame = (text: string) =>
    charsWithRefs.filter((c) => text.includes(c.name));

  // The frame's own description decides who is on screen. The stored
  // script text also mentions characters that are NOT in this frame (the
  // scene description lists the whole cast), and painting them is how a
  // two-person shot turned into a six-person lineup.
  const frameNamedChars = [
    ...new Map(
      [...namedInFrame(startFrameDescText), ...namedInFrame(endFrameDescText)].map(
        (c) => [c.id, c],
      ),
    ).values(),
  ];

  const relevantChars = noPeopleInFrame
    ? []
    : frameNamedChars.length > 0
      ? frameNamedChars
      : storedCharNames.length > 0
        ? charsWithRefs.filter((c) => storedCharNames.includes(c.name))
        : [];

  // Build character descriptions, applying costume overrides when present.
  //
  // Only the characters that are IN this frame. Describing a character that
  // the frame does not contain makes the model paint them anyway — that is
  // how empty shots ended up full of people.

  // Cap the number of visual anchors per render.
  //
  // Measured on the local ComfyUI box: renders with 4-5 reference images take
  // a median of ~24 minutes, while 1-3 references take 4-12 minutes — the
  // extra vision encoding does not scale linearly and the 10GB card runs out
  // of headroom. The prompt still describes every character, so capping the
  // anchors costs a little consistency and buys several hours.
  //
  // Set COMFYUI_MAX_REFS=0 to disable the cap.
  const maxRefs = resolveMaxRefs();

  // The scene (场景) this shot happens in. Its master plate is the anchor
  // that keeps the location identical from shot to shot.
  const sceneRows = await db
    .select()
    .from(sceneTable)
    .where(eq(sceneTable.projectId, payload.projectId));
  const shotScene = shot.sceneId
    ? sceneRows.find((sc) => sc.id === shot.sceneId)
    : undefined;
  const baseScene = shotScene?.baseSceneId
    ? sceneRows.find((sc) => sc.id === shotScene.baseSceneId)
    : undefined;
  const sceneEffective = shotScene
    ? buildSceneEffectivePrompt(
        {
          title: shotScene.title,
          environmentPrompt: shotScene.environmentPrompt ?? "",
          description: shotScene.description ?? "",
          variantPrompt: shotScene.variantPrompt ?? "",
          variantId: shotScene.variantId ?? "",
          timeOfDay: shotScene.timeOfDay ?? "",
          baseSceneId: shotScene.baseSceneId,
        },
        baseScene
          ? {
              environmentPrompt: baseScene.environmentPrompt ?? "",
              description: baseScene.description ?? "",
            }
          : null,
      )
    : "";

  // Props (道具) that appear in this shot. Their reference sheets are
  // visual anchors just like the character sheets - they share the same
  // budget, because every extra reference image costs render time.
  const shotPropRows = await db
    .select()
    .from(shotProps)
    .where(eq(shotProps.shotId, payload.shotId));
  const propRows = await db
    .select()
    .from(propTable)
    .where(eq(propTable.projectId, payload.projectId));
  const shotPropList = shotPropRows
    .map((row) => {
      const prop = propRows.find((p) => p.id === row.propId);
      return prop
        ? { id: prop.id, name: prop.name, visualPrompt: prop.visualPrompt, state: row.state }
        : null;
    })
    .filter((p): p is { id: string; name: string; visualPrompt: string; state: string } => !!p);
  const propsWithRefs = shotPropList.filter((p) =>
    !!propRows.find((r) => r.id === p.id)?.referenceImage,
  );

  // Characters first (identity matters most), then the scene plate, then
  // the props - but every extra reference image costs render time, so the
  // budget is shared.
  const sceneHasRef = !!shotScene?.referenceImage;
  // Reference budget (maxRefs is small - 3 by default, because every extra
  // reference image costs a lot of render time on this box).
  //
  // Priority: character identity > environment > props. A shot with two props
  // and a scene used to eat the whole budget and lose the character sheet
  // entirely - the face then drifted between shots, which is exactly what the
  // reference sheet is there to prevent.
  const charSlots = relevantChars.length > 0 ? 1 : 0;
  const sceneSlots = sceneHasRef ? 1 : 0;
  const propSlots = Math.max(
    0,
    Math.min(propsWithRefs.length, maxRefs - charSlots - sceneSlots),
  );
  // Room that the props did not use goes back to the characters.
  const charBudget = Math.min(
    relevantChars.length,
    charSlots + Math.max(0, maxRefs - charSlots - sceneSlots - propSlots),
  );
  const usedRefs = relevantChars.slice(0, charBudget);
  const usedProps = propsWithRefs.slice(0, propSlots);
  const usedScene = sceneSlots ? shotScene : undefined;

  // A four-view sheet reads as "four people" to the image model, which
  // fights with shots that also contain several people. Feed the front view
  // of each character instead.
  const preparedRefs = await Promise.all(
    usedRefs.map((c) => prepareCharacterReference(c.referenceImage as string)),
  );
  const charRefImages = preparedRefs;

  const characterDescParts: string[] = [];
  const charactersForFrame = relevantChars.length > 0 ? relevantChars : [];
  for (const c of charactersForFrame) {
    // When the frame carries a reference photo of this character, the photo
    // IS the identity. The sheet description then only adds noise — it also
    // carries "variant" clauses ("剧情后段取得的另一张新纸…") that made the
    // model render a four-view turnaround instead of a shot.
    const hasRef = usedRefs.some((r) => r.id === c.id);
    let description = hasRef
      ? `外貌以参考图为准${
          c.visualHint ? `（识别特征：${c.visualHint}）` : ""
        }`
      : toShotAppearance(c.description ?? "");
    const costumeId = costumeOverrides[c.id];
    if (costumeId) {
      const [costume] = await db
        .select()
        .from(characterCostumes)
        .where(eq(characterCostumes.id, costumeId));
      if (costume?.description) {
        description = `${c.description}. Current outfit: ${costume.description}`;
      }
    }
    let desc = `${c.name}: ${description}`;
    if (c.performanceStyle) {
      desc += ` [Performance: ${c.performanceStyle}]`;
    }
    characterDescParts.push(desc);
  }
  const characterDescriptions = characterDescParts.join("\n");
  // The shot's framing (景别 / 角度). The two frames of one shot must
  // share it: the first frame came back as a wide room shot while the last
  // one was a close-up, and the video model could not interpolate that jump
  // — it painted the character twice (once small on the bed, once big in
  // the foreground).
  const shotSize =
    /景别[:：]\s*([^|｜\n]+)/.exec(shot.compositionGuide ?? "")?.[1]?.trim() ??
    "";
  const shotAngle =
    /角度[:：]\s*([^|｜\n]+)/.exec(shot.compositionGuide ?? "")?.[1]?.trim() ??
    "";
  const framingContract = [
    "",
    "=== 本镜景别（首尾帧必须一致）===",
    shotSize
      ? `本镜全程使用【${shotSize}】景别${shotAngle ? `，角度：${shotAngle}` : ""}。`
      : "本镜全程保持同一景别与机位关系。",
    "首帧和尾帧必须是**同一个景别、同一机位关系、同一构图结构**：只允许主体的姿态、视线、手部位置、表情和画面内位置变化。",
    "禁止首帧是特写而尾帧变全景（或反过来），禁止改变取景距离、角度和构图重心。",
  ].join("\n");

  const frameCastLine =
    charactersForFrame.length > 0
      ? `\n\n=== 本镜头人物（严格）===\n本镜头只有 ${charactersForFrame.length} 个人：${charactersForFrame
          .map((c) => c.name)
          .join("、")}。\n每人只出现一次。禁止把同一个人重复画成多个，禁止并排复制，禁止角色设定表式的排列。\n不要把人画成设定表里的站姿（不要正面站立直视镜头、不要平摊双脚并排站），姿态、视线、动作一律按本镜头的画面描述来。\n`
      : "";
  const propRefImages = (
    await Promise.all(
      usedProps.map(async (p) => {
        const row = propRows.find((r) => r.id === p.id);
        if (!row?.referenceImage) return "";
        // The prop sheet is a THREE-VIEW sheet. Handed over as is, the model
        // copies its layout and draws a three-panel picture instead of one
        // frame. Crop the front view, exactly like the character sheet.
        return preparePropReference(row.referenceImage as string);
      }),
    )
  ).filter(Boolean);

  // Deterministic seed per shot + reference set: a re-run of the same shot
  // reproduces the same frame instead of resampling.
  const frameSeed = stableSeed(`${payload.shotId}:${usedRefs.map((c) => c.id).join(",")}`);

  console.log(`[FrameGenerate] Shot ${shot.sequence}: using ${relevantChars.length} chars: ${relevantChars.map(c => c.name).join(", ") || "fallback"}`);

  // Mark assets as generating
  if (firstFrameAsset) await patchAsset(firstFrameAsset.id, { status: "generating" });
  if (lastFrameAsset) await patchAsset(lastFrameAsset.id, { status: "generating" });

  // For visual continuity, look up the previous shot's last_frame asset.
  const prevLastFrameUrl = previousShot
    ? (await getActiveAsset(previousShot.id, "last_frame", 0))?.fileUrl ?? undefined
    : undefined;

  // Generate first frame
  // Every shot of one scene must show the same clock, otherwise the light
  // shifts between shots and the location looks like it wobbles.
  const canonicalClock = await loadSceneCanonicalClock({
    projectId: payload.projectId,
    episodeId: shot.episodeId,
    sceneId: shot.sceneId,
  });
  const sceneDescriptionText = normalizeSceneClock(
    shot.prompt || "",
    canonicalClock,
  );

  // The framing has to come FIRST: the scene description is a long room
  // description and it drowns a rule that sits at the end of the prompt —
  // the shot that asked for a close-up came back as a wide room shot.
  let firstFramePrompt = buildFirstFramePrompt({
    sceneDescription: sceneDescriptionText,
    startFrameDesc: startFrameDescText,
    characterDescriptions,
    previousLastFrame: prevLastFrameUrl ?? undefined,
    slotContents: frameFirstSlots,
  });
  firstFramePrompt = framingContract + "\n" + firstFramePrompt;
  if (compositionSuffix) firstFramePrompt += compositionSuffix;
  firstFramePrompt += frameCastLine;
  // A shot without people must not borrow faces from the generic character
  // instructions in the template.
  if (noPeopleInFrame) {
    firstFramePrompt +=
      "\n\n=== 本镜头没有人物 ===\n" +
      "这一镜画面里没有任何人物：不要出现人脸、人物剪影、人体或人形的任何暗示。\n" +
      "画面主体是物件与环境。参考图里如果出现人物，那是参考图的排版，**不要**照抄。";
  }
  if (usedScene) {
    firstFramePrompt += buildSceneAnchor({
      title: usedScene.title,
      effectivePrompt: sceneEffective,
    });
  }
  // Exposure floor: these locations are night-time by design, but the render
  // has to stay readable.
  firstFramePrompt +=
    "\n\n=== 曝光与可读性 ===\n" +
    "主体（人物面部与手部动作）必须清晰可辨；暗部要保留材质纹理与轮廓层次，" +
    "不要把画面压成一片死黑，也不要用过曝或高光溢出掩盖细节。";
  firstFramePrompt += buildPropIdentityLock(shotPropList);
  const firstFrameRefEntries: Array<{ kind: RefKind; label: string; image: string }> = [
    ...usedRefs.map((c, i) => ({
      kind: "char" as RefKind,
      label: c.name,
      image: charRefImages[i] ?? "",
    })),
    ...(usedScene?.referenceImage
      ? [{ kind: "scene" as RefKind, label: usedScene.title, image: usedScene.referenceImage }]
      : []),
    ...usedProps.map((p, i) => ({
      kind: "prop" as RefKind,
      label: p.name,
      image: propRefImages[i] ?? "",
    })),
  ].filter((e) => !!e.image);
  firstFramePrompt += buildReferenceMap(firstFrameRefEntries);
  const firstFramePath = await ai.generateImage(firstFramePrompt, {
    ...imageOpts,
    quality: "hd",
    // A shot with a known cast must not grow extra people.
    negativePrompt:
      charactersForFrame.length > 0
        ? `${DEFAULT_NEGATIVE_PROMPT}，多余的人`
        : undefined,
    // The images and the map are built from ONE list, so the labels can
    // never drift out of order (they did once: the model was told image2
    // was the ceramic bowl while image2 was the scene plate).
    referenceImages: firstFrameRefEntries.map((e) => e.image),
    referenceLabels: firstFrameRefEntries.map((e) => e.label),
    seed: frameSeed,
  });

  // Generate last frame
  let lastFramePrompt = buildLastFramePrompt({
    sceneDescription: sceneDescriptionText,
    endFrameDesc: endFrameDescText,
    characterDescriptions,
    firstFramePath,
    slotContents: frameLastSlots,
  });
  lastFramePrompt = framingContract + "\n" + lastFramePrompt;
  if (compositionSuffix) lastFramePrompt += compositionSuffix;
  lastFramePrompt += frameCastLine;
  if (noPeopleInFrame) {
    lastFramePrompt +=
      "\n\n=== 本镜头没有人物 ===\n" +
      "这一镜画面里没有任何人物：不要出现人脸、人物剪影、人体或人形的任何暗示。";
  }
  if (usedScene) {
    lastFramePrompt += buildSceneAnchor({
      title: usedScene.title,
      effectivePrompt: sceneEffective,
    });
  }
  // The subject must survive from the first frame to the last one. The last
  // frame used to describe only the lamp and the notice, so the model painted
  // an empty stairwell and the video model had to dissolve the character.
  if (!noPeopleInFrame && relevantChars.length > 0) {
    lastFramePrompt +=
      "\n\n=== 主体必须留在画面里 ===\n" +
      "首帧里的主体人物必须出现在这张尾帧中（除非尾帧描述明确写他已离开画面）：\n" +
      "变化的是姿态、视线、手部位置、位移和景别，不是人物的存在本身。\n" +
      "禁止把人物替换成空景、剪影或背影，禁止让人物凭空消失。";
  }
  // Exposure floor: these locations are night-time by design, but the render
  // has to stay readable.
  lastFramePrompt +=
    "\n\n=== 曝光与可读性 ===\n" +
    "主体（人物面部与手部动作）必须清晰可辨；暗部要保留材质纹理与轮廓层次，" +
    "不要把画面压成一片死黑，也不要用过曝或高光溢出掩盖细节。";
  lastFramePrompt += buildPropIdentityLock(shotPropList);
  // (the map is appended after the reference list is known — see below)
  // The last frame is anchored on the FIRST FRAME image, so it spends its
  // reference slots on identity + place: first frame, the character sheet,
  // the scene plate. The props come along through the first frame image and
  // through the identity lock in the prompt — the workflow only has a few
  // reference slots and every extra one costs render time.
  const lastFrameRefs: Array<{ image: string; label: string; kind: RefKind }> = [
    { image: firstFramePath, label: "上一镜首帧", kind: "anchor" as RefKind },
    ...usedRefs
      .map((c, i) => ({
        image: charRefImages[i] ?? "",
        label: c.name,
        kind: "char" as RefKind,
      }))
      .filter((r) => !!r.image),
    ...(usedScene?.referenceImage
      ? [
          {
            image: usedScene.referenceImage,
            label: usedScene.title,
            kind: "scene" as RefKind,
          },
        ]
      : []),
  ].filter((r) => !!r.image);
  const lastFrameUsed = lastFrameRefs.slice(0, maxRefs);
  lastFramePrompt += buildReferenceMap(
    lastFrameUsed.map((r) => ({ kind: r.kind, label: r.label })),
  );

  const lastFramePath = await ai.generateImage(lastFramePrompt, {
    ...imageOpts,
    quality: "hd",
    referenceImages: lastFrameUsed.map((r) => r.image),
    referenceLabels: lastFrameUsed.map((r) => r.label),
    seed: frameSeed + 1,
  });

  // Patch asset rows with the resulting file URLs (or insert if they didn't
  // exist yet — happens for shots whose keyframe asset prompts haven't been
  // generated by the LLM step).
  if (firstFrameAsset) {
    await patchAsset(firstFrameAsset.id, {
      fileUrl: firstFramePath,
      status: "completed",
    });
  } else {
    await insertAssetVersion({
      shotId: payload.shotId,
      type: "first_frame",
      sequenceInType: 0,
      prompt: startFrameDescText,
      fileUrl: firstFramePath,
      status: "completed",
      characters: relevantChars.map((c) => c.name),
    });
  }
  if (lastFrameAsset) {
    await patchAsset(lastFrameAsset.id, {
      fileUrl: lastFramePath,
      status: "completed",
    });
  } else {
    await insertAssetVersion({
      shotId: payload.shotId,
      type: "last_frame",
      sequenceInType: 0,
      prompt: endFrameDescText,
      fileUrl: lastFramePath,
      status: "completed",
      characters: relevantChars.map((c) => c.name),
    });
  }

  await db
    .update(shots)
    .set({ status: "completed" })
    .where(eq(shots.id, payload.shotId));

  return { firstFrame: firstFramePath, lastFrame: lastFramePath };
}
