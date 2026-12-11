import { NextResponse } from "next/server";
import { createLanguageModel, extractJSON } from "@/lib/ai/ai-sdk";
import type { ProviderConfig } from "@/lib/ai/ai-sdk";
import { generateLongText, describeModelError } from "@/lib/ai/long-text";
import { mapWithConcurrency } from "@/lib/utils/concurrency";
import { db } from "@/lib/db";
import { projects } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { getUserIdFromRequest } from "@/lib/get-user-id";
import { addImportLog, chunkText } from "@/lib/import-utils";
import { buildImportCharacterExtractPrompt } from "@/lib/ai/prompts/import-character-extract";
import { resolvePrompt } from "@/lib/ai/prompts/resolver";

export const maxDuration = 1800;

interface ExtractedChar {
  name: string;
  frequency: number;
  description: string;
  visualHint?: string;
}

interface ExtractedRelation {
  characterA: string;
  characterB: string;
  relationType: string;
  description?: string;
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: projectId } = await params;
  const userId = getUserIdFromRequest(request);

  const [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userId, userId)));

  if (!project) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const body = (await request.json()) as {
    text: string;
    modelConfig: { text: ProviderConfig | null };
  };

  if (!body.modelConfig?.text) {
    return NextResponse.json({ error: "No text model" }, { status: 400 });
  }

  const chunks = chunkText(body.text);
  const model = createLanguageModel(body.modelConfig.text);
  const importCharSystem = await resolvePrompt("import_character_extract", { userId, projectId });

  await addImportLog(
    projectId, 2, "running",
    `开始角色提取，共 ${chunks.length} 块`
  );

  // Extraction from all chunks — but not all at once: every chunk is a long
  // thinking-model call, and firing them in parallel makes each one slower
  // (they queue up behind each other at the provider) which is what pushed
  // the request past the timeout in the first place.
  let chunkResults: Array<{ chars: ExtractedChar[]; rels: ExtractedRelation[] }>;
  try {
    const settled = await mapWithConcurrency(
      chunks,
      2,
      async (chunk: string, idx: number) => {
        await addImportLog(
          projectId, 2, "running",
          `正在处理第 ${idx + 1}/${chunks.length} 块...`
        );

        const jsonMode = {
          openai: { response_format: { type: "json_object" } },
        };
        const result = await generateLongText({
          model,
          system: importCharSystem,
          prompt: buildImportCharacterExtractPrompt(chunk),
          providerOptions: jsonMode,
        });

        try {
          const parsed = JSON.parse(extractJSON(result.text));
          // Support both { characters, relationships } and legacy array format
          if (Array.isArray(parsed)) return { chars: parsed as ExtractedChar[], rels: [] as ExtractedRelation[] };
          return { chars: (parsed.characters || []) as ExtractedChar[], rels: (parsed.relationships || []) as ExtractedRelation[] };
        } catch {
          console.error(`[ImportChars] Chunk ${idx + 1} JSON parse failed. Raw:\n${result.text.slice(0, 500)}...`);
          await addImportLog(
            projectId, 2, "running",
            `第 ${idx + 1} 块 JSON 解析失败，正在重试...`
          );
          const retry = await generateLongText({
            model,
            system: importCharSystem,
            prompt: buildImportCharacterExtractPrompt(chunk) + "\n\nIMPORTANT: Return COMPLETE, VALID JSON.",
            providerOptions: jsonMode,
          });
          const parsed = JSON.parse(extractJSON(retry.text));
          if (Array.isArray(parsed)) return { chars: parsed as ExtractedChar[], rels: [] as ExtractedRelation[] };
          return { chars: (parsed.characters || []) as ExtractedChar[], rels: (parsed.relationships || []) as ExtractedRelation[] };
        }
      }
    );
    // mapWithConcurrency captures failures instead of throwing — surface the
    // first one so the user sees the real reason instead of "unknown error".
    const firstFailure = settled.find((r) => r.status === "rejected");
    if (firstFailure && firstFailure.status === "rejected") {
      throw firstFailure.reason instanceof Error
        ? firstFailure.reason
        : new Error(String(firstFailure.reason));
    }
    chunkResults = settled.map((r) =>
      r.status === "fulfilled"
        ? r.value
        : { chars: [] as ExtractedChar[], rels: [] as ExtractedRelation[] }
    );
  } catch (err) {
    const msg = describeModelError(err);
    await addImportLog(projectId, 2, "error", `角色提取失败: ${msg}`);
    return NextResponse.json({ error: msg }, { status: 500 });
  }

  // Merge & deduplicate characters by name, sum frequencies
  const charMap = new Map<string, ExtractedChar>();
  const allRelations: ExtractedRelation[] = [];

  for (const { chars, rels } of chunkResults) {
    for (const c of chars) {
      // A malformed entry (no name) must not break the whole import.
      const rawName = typeof c.name === "string" ? c.name.trim() : "";
      if (!rawName) {
        console.warn("[ImportChars] skipped an entry without a name");
        continue;
      }
      const key = rawName.toLowerCase();
      const existing = charMap.get(key);
      if (existing) {
        existing.frequency += c.frequency;
        if (c.description.length > existing.description.length) {
          existing.description = c.description;
        }
      } else {
        charMap.set(key, { ...c });
      }
    }
    allRelations.push(...rels);
  }

  const merged = [...charMap.values()].sort((a, b) => b.frequency - a.frequency);

  // Classify: frequency >= 2 = main, else guest
  const result = merged.map((c) => ({
    ...c,
    scope: c.frequency >= 2 ? ("main" as const) : ("guest" as const),
  }));

  // Deduplicate relationships
  const relSet = new Set<string>();
  const uniqueRelations = allRelations.filter((r) => {
    const key = [r.characterA, r.characterB].sort().join("↔");
    if (relSet.has(key)) return false;
    relSet.add(key);
    return true;
  });

  await addImportLog(
    projectId, 2, "done",
    `提取完成，共 ${result.length} 个角色（主角 ${result.filter((c) => c.scope === "main").length}，配角 ${result.filter((c) => c.scope === "guest").length}），${uniqueRelations.length} 个关系`,
    { characters: result, relationships: uniqueRelations }
  );

  return NextResponse.json({ characters: result, relationships: uniqueRelations });
}
