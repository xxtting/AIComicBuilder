import { getPromptDefinition, getDefaultSlotContents } from "@/lib/ai/prompts/registry";
import { buildShotSplitPrompt } from "@/lib/ai/prompts/shot-split";
import fs from "node:fs";

async function main() {
  const def = getPromptDefinition("shot_split")!;
  const slots = getDefaultSlotContents("shot_split") ?? {};
  const systemPrompt = def.buildFullPrompt(slots, { minDuration: 3, maxDuration: 12 });

  const settings = JSON.parse(
    fs.readFileSync("/tmp/model_settings.json", "utf8"),
  );
  const prov = settings.providers.find((p: any) => p.protocol === "openai");

  const screenplay = "第一场 内景 破庙 夜\\n沈砚：（低声）册子上我的名字被划掉了。\\n沈母：（虚弱）水。";
  const characterDescriptions = "角色：沈砚\\n外貌：男，十九岁，瘦削，黑色长发以旧布条高束\\n角色：沈母\\n外貌：女，四十八岁，极度消瘦，黑发夹灰松挽";
  const userPrompt = buildShotSplitPrompt(screenplay, characterDescriptions, undefined, undefined, undefined);

  const res = await fetch(`${prov.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${prov.apiKey}` },
    body: JSON.stringify({
      model: "MiniMax-M3",
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      temperature: 0.5,
      max_tokens: 8000,
    }),
  });
  const json = (await res.json()) as any;
  const content = json.choices?.[0]?.message?.content ?? "";
  fs.writeFileSync("/tmp/raw_shot_split.txt", content);
  console.log("len", content.length);
  console.log(content.slice(0, 1800));
}

main().catch((e) => { console.error(e); process.exit(1); });
