import type { tasks } from "@/lib/db/schema";
import type { InferSelectModel } from "drizzle-orm";

export type Task = InferSelectModel<typeof tasks>;

export type TaskType = Task["type"];

export type TaskHandler = (task: Task) => Promise<unknown>;

export type TaskHandlerMap = Partial<Record<NonNullable<TaskType>, TaskHandler>>;

/**
 * Lanes.
 *
 * One worker processed every task one after another, so a five-minute video
 * render blocked the keyframe prompts the NEXT shots needed — the pipeline
 * looked stuck while the GPU was actually busy.
 *
 * The lanes split by what the task consumes:
 *  - "text"   talks to a text API (or ffmpeg). No GPU.
 *  - "render" occupies the ComfyUI box. Only ONE of these may run at a time,
 *    otherwise the single GPU runs out of VRAM.
 */
export type TaskLane = "text" | "render";

/** Task types that only need network/CPU work — safe to run beside a render. */
export const TEXT_LANE_TYPES: NonNullable<TaskType>[] = [
  "script_outline",
  "script_parse",
  "character_extract",
  "prop_extract",
  "scene_extract",
  "keyframe_prompt_generate",
  "shot_split",
  "voice_generate",
  // ffmpeg runs locally on the CPU, the GPU box is free while it works.
  "video_assemble",
];

/** Task types that occupy the ComfyUI box — one at a time. */
export const RENDER_LANE_TYPES: NonNullable<TaskType>[] = [
  "character_image",
  "prop_image",
  "scene_image",
  "frame_generate",
  "video_generate",
];

export function laneForType(type: string): TaskLane {
  return (TEXT_LANE_TYPES as string[]).includes(type) ? "text" : "render";
}

export function typesForLane(lane: TaskLane): NonNullable<TaskType>[] {
  return lane === "text" ? TEXT_LANE_TYPES : RENDER_LANE_TYPES;
}
