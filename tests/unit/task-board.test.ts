import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  applyStatusChanges,
  computeGroupProgress,
  computeStageStats,
  computeStatusCounts,
  computeTaskProgress,
  extractRelatedIds,
  groupKey,
  isSecretKey,
  redactSecrets,
  stageOfType,
  summarizePayload,
  PIPELINE_STAGES,
} from "@/lib/tasks/overview";

describe("任务类型 → 流水线阶段", () => {
  it("七个阶段的顺序固定", () => {
    assert.deepEqual(
      PIPELINE_STAGES.map((stage) => stage.key),
      [
        "script",
        "character",
        "storyboard",
        "keyframePrompt",
        "frame",
        "video",
        "assemble",
      ],
    );
  });

  it("任务类型能映射到阶段", () => {
    assert.equal(stageOfType("script_parse"), "script");
    assert.equal(stageOfType("character_extract"), "character");
    assert.equal(stageOfType("shot_split"), "storyboard");
    assert.equal(stageOfType("keyframe_prompt_generate"), "keyframePrompt");
    assert.equal(stageOfType("frame_generate"), "frame");
    assert.equal(stageOfType("video_generate"), "video");
    assert.equal(stageOfType("video_assemble"), "assemble");
    assert.equal(stageOfType("unknown_type"), null);
  });
});

describe("payload 密钥脱敏", () => {
  it("识别常见密钥字段名，但不会误伤 maxTokens", () => {
    assert.equal(isSecretKey("apiKey"), true);
    assert.equal(isSecretKey("api_key"), true);
    assert.equal(isSecretKey("clientApiKey"), true);
    assert.equal(isSecretKey("appSecret"), true);
    assert.equal(isSecretKey("authorization"), true);
    assert.equal(isSecretKey("maxTokens"), false);
    assert.equal(isSecretKey("projectId"), false);
  });

  it("递归去掉 modelConfig 里的 apiKey", () => {
    const payload = {
      projectId: "p1",
      userId: "u1",
      modelConfig: {
        defaultTextModel: "gpt-4o",
        providers: [{ apiKey: "sk-secret-value", baseUrl: "https://x" }],
      },
    };

    const redacted = redactSecrets(payload) as {
      projectId: string;
      modelConfig: { providers: Array<{ apiKey: string; baseUrl: string }> };
    };

    assert.equal(redacted.projectId, "p1");
    assert.equal(redacted.modelConfig.providers[0].apiKey, "***");
    assert.equal(redacted.modelConfig.providers[0].baseUrl, "https://x");
    assert.ok(!JSON.stringify(redacted).includes("sk-secret-value"));
  });

  it("摘要里区分对象/数组/文本", () => {
    const fields = summarizePayload({
      shotId: "shot-1",
      overwrite: true,
      count: 3,
      shotIds: ["a", "b"],
      modelConfig: { apiKey: "sk-1" },
      empty: null,
    });

    const byKey = new Map(fields.map((field) => [field.key, field]));
    assert.equal(byKey.get("shotId")?.kind, "text");
    assert.equal(byKey.get("overwrite")?.kind, "boolean");
    assert.equal(byKey.get("count")?.kind, "number");
    assert.equal(byKey.get("shotIds")?.kind, "array");
    assert.equal(byKey.get("shotIds")?.value, "2");
    assert.equal(byKey.get("modelConfig")?.kind, "object");
    assert.equal(byKey.get("empty")?.kind, "empty");
    assert.equal(byKey.get("modelConfig")?.value, "1");
  });

  it("从 payload 里取出关联 id", () => {
    const related = extractRelatedIds({
      shotId: "shot-9",
      characterId: "char-3",
      episodeId: "ep-2",
      versionId: "v1",
    });
    assert.deepEqual(related, {
      shotId: "shot-9",
      characterId: "char-3",
      episodeId: "ep-2",
      versionId: "v1",
    });
  });
});

describe("进度统计", () => {
  it("批量任务用 result 里的真实进度", () => {
    assert.deepEqual(
      computeTaskProgress("keyframe_prompt_generate", "completed", {
        updatedCount: 8,
        totalShots: 10,
      }),
      { done: 8, total: 10 },
    );
  });

  it("单任务用 0/1 或 1/1 表示", () => {
    assert.deepEqual(computeTaskProgress("frame_generate", "running", null), {
      done: 0,
      total: 1,
    });
    assert.deepEqual(computeTaskProgress("frame_generate", "completed", null), {
      done: 1,
      total: 1,
    });
  });

  it("同组进度按 类型+项目+剧集 归并", () => {
    const map = computeGroupProgress([
      { type: "frame_generate", status: "completed", projectId: "p1", episodeId: "e1" },
      { type: "frame_generate", status: "completed", projectId: "p1", episodeId: "e1" },
      { type: "frame_generate", status: "failed", projectId: "p1", episodeId: "e1" },
      { type: "frame_generate", status: "running", projectId: "p2", episodeId: "e1" },
    ]);

    assert.deepEqual(map.get(groupKey("frame_generate", "p1", "e1")), {
      done: 2,
      total: 3,
    });
    assert.deepEqual(map.get(groupKey("frame_generate", "p2", "e1")), {
      done: 0,
      total: 1,
    });
  });

  it("阶段统计并高亮当前阶段", () => {
    const stages = computeStageStats([
      { type: "script_parse", status: "completed" },
      { type: "character_extract", status: "completed" },
      { type: "frame_generate", status: "running" },
      { type: "frame_generate", status: "pending" },
    ]);

    const script = stages.find((stage) => stage.key === "script");
    const frame = stages.find((stage) => stage.key === "frame");
    const video = stages.find((stage) => stage.key === "video");

    assert.equal(script?.total, 1);
    assert.equal(script?.completed, 1);
    assert.equal(script?.percent, 100);
    assert.equal(frame?.running, 1);
    assert.equal(frame?.pending, 1);
    assert.equal(frame?.active, true);
    assert.equal(video?.active, false);
  });

  it("状态计数覆盖全部状态", () => {
    const counts = computeStatusCounts([
      { status: "running" },
      { status: "pending" },
      { status: "pending" },
      { status: "completed" },
      { status: "failed" },
      { status: "cancelled" },
    ]);

    assert.equal(counts.total, 6);
    assert.equal(counts.running, 1);
    assert.equal(counts.pending, 2);
    assert.equal(counts.completed, 1);
    assert.equal(counts.failed, 1);
    assert.equal(counts.cancelled, 1);
  });
});

describe("SSE 增量更新统计", () => {
  const baseStages = computeStageStats([
    { type: "frame_generate", status: "running" },
    { type: "frame_generate", status: "pending" },
  ]);
  const baseStats = computeStatusCounts([
    { status: "running" },
    { status: "pending" },
  ]);

  it("状态变化会同时更新阶段和总数", () => {
    const { stages, stats } = applyStatusChanges(baseStages, baseStats, [
      { type: "frame_generate", from: "running", to: "completed" },
    ]);

    const frame = stages.find((stage) => stage.key === "frame");
    assert.equal(frame?.running, 0);
    assert.equal(frame?.completed, 1);
    assert.equal(frame?.total, 2);
    assert.equal(stats.running, 0);
    assert.equal(stats.completed, 1);
    assert.equal(stats.total, 2);
  });

  it("新增任务会增加总数，删除任务会减少总数", () => {
    const added = applyStatusChanges(baseStages, baseStats, [
      { type: "frame_generate", from: null, to: "pending" },
    ]);
    assert.equal(added.stats.total, 3);
    assert.equal(
      added.stages.find((stage) => stage.key === "frame")?.total,
      3,
    );

    const removed = applyStatusChanges(baseStages, baseStats, [
      { type: "frame_generate", from: "pending", to: null },
    ]);
    assert.equal(removed.stats.total, 1);
    assert.equal(
      removed.stages.find((stage) => stage.key === "frame")?.total,
      1,
    );
  });

  it("当前阶段会跟着状态变化移动", () => {
    const { stages } = applyStatusChanges(baseStages, baseStats, [
      { type: "frame_generate", from: "running", to: "completed" },
      { type: "frame_generate", from: "pending", to: "completed" },
    ]);
    assert.equal(
      stages.some((stage) => stage.active),
      false,
    );

    const next = applyStatusChanges(stages, baseStats, [
      { type: "video_generate", from: null, to: "running" },
    ]);
    const video = next.stages.find((stage) => stage.key === "video");
    assert.equal(video?.active, true);
  });
});
