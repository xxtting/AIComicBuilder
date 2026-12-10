import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

async function main() {
  const items = JSON.parse(fs.readFileSync("/tmp/new_prompts.json", "utf8")) as Array<{
    sequence: number;
    size: string;
    angle: string;
    file: string;
  }>;
  const repo = "/root/.openclaw/workspace/projects/ai-comic-builder";
  const db = new DatabaseSync(repo + "/data/aicomic.db", { readOnly: true });
  const pairs = items.map((it) => {
    const row = db
      .prepare(
        "select a.file_url from shot_assets a join shots s on s.id=a.shot_id " +
          "where s.project_id='6sD1qqMmVIlT' and s.sequence=? and a.type='first_frame' " +
          "and a.file_url is not null and a.file_url<>'' limit 1",
      )
      .get(it.sequence) as { file_url: string } | undefined;
    return {
      seq: it.sequence,
      label: `${it.size}/${it.angle}`,
      old: row ? repo + "/" + row.file_url : null,
      nw: repo + "/" + it.file,
    };
  });
  fs.writeFileSync("/tmp/compare_pairs.json", JSON.stringify(pairs, null, 2));
  console.log("pairs written", pairs.length);
}

main();
