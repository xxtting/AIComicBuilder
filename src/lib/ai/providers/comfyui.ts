import type {
  AIProvider,
  TextOptions,
  ImageOptions,
  VideoProvider,
  VideoGenerateParams,
  VideoGenerateResult,
} from "../types";
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { id as genId } from "@/lib/id";
import {
  convertUItoAPI,
  isAPIGraph,
  isUIGraph,
  type ComfyUIGraph,
  type ComfyUIInputTypes,
} from "./comfyui-graph";

/**
 * ComfyUI provider.
 *
 * ComfyUI is a local/remote node graph engine. There is no "model API": you
 * submit a workflow graph (the API-format JSON exported from the ComfyUI UI),
 * ComfyUI runs it, and the artifacts show up in the run history.
 *
 * Flow:
 *   1. take the configured workflow template (API-format JSON)
 *   2. substitute {{placeholders}} with this call's values
 *   3. POST {baseUrl}/prompt  -> prompt_id
 *   4. poll {baseUrl}/history/{prompt_id} until the run finishes
 *   5. download the produced files through {baseUrl}/view and store them locally
 *
 * The last step matters: ComfyUI cleans its output folder, so the URL is not
 * a durable asset. Everything is copied into the local upload dir first.
 */

export interface ComfyUIProviderParams {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  uploadDir?: string;
  /** Workflow template (API-format JSON). Image workflow. */
  workflow?: string;
  /** Workflow template (API-format JSON). Video workflow. */
  workflowVideo?: string;
  /** Poll interval in ms. */
  pollIntervalMs?: number;
  /** Max wait time in ms. */
  timeoutMs?: number;
}

export const DEFAULT_COMFYUI_BASE_URL = "http://127.0.0.1:8188";

/**
 * Upper bound for the {{resolution}} placeholder.
 *
 * The app asks for large canvases (the character sheet asks for 2560x1440),
 * but diffusion models have a native sweet spot and a consumer GPU cannot
 * render 4K. Clamp instead of forwarding the requested size.
 */
export const DEFAULT_MAX_RESOLUTION = 1024;

export function resolveMaxResolution(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env.COMFYUI_MAX_RESOLUTION;
  if (!raw || raw.trim() === "") return DEFAULT_MAX_RESOLUTION;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 256) {
    console.warn(
      `[comfyui] invalid COMFYUI_MAX_RESOLUTION="${raw}", falling back to ${DEFAULT_MAX_RESOLUTION}`,
    );
    return DEFAULT_MAX_RESOLUTION;
  }
  return Math.floor(parsed);
}

// ── Pure helpers (exported for tests) ───────────────────────────────────────

/**
 * Replace `{{key}}` placeholders in a workflow template.
 * Unknown placeholders are left untouched so a broken template fails loudly
 * inside ComfyUI instead of silently losing a value.
 */
export function applyTemplatePlaceholders(
  template: string,
  vars: Record<string, string | number | undefined>
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (match, key: string) => {
    const value = vars[key];
    if (value === undefined || value === null) return match;
    return String(value);
  });
}

/**
 * Substitute placeholders inside an already-parsed workflow.
 *
 * Text-level substitution breaks as soon as a value contains a newline (the
 * character-sheet prompt is multi-line), because the injected text lands
 * inside a JSON string literal. Working on the parsed structure keeps the
 * JSON valid and preserves the type of numeric placeholders such as
 * {{seed}} or {{width}}.
 */
export function substituteInValue(
  value: unknown,
  vars: Record<string, string | number | undefined>,
): unknown {
  if (typeof value === "string") {
    const exact = /^\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}$/.exec(value);
    if (exact) {
      const replacement = vars[exact[1]];
      if (replacement !== undefined && replacement !== null) return replacement;
      return value;
    }
    return value.replace(
      /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g,
      (match, key: string) => {
        const replacement = vars[key];
        if (replacement === undefined || replacement === null) return match;
        return String(replacement);
      },
    );
  }
  if (Array.isArray(value)) {
    return value.map((item) => substituteInValue(item, vars));
  }
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[key] = substituteInValue(item, vars);
    }
    return result;
  }
  return value;
}

export interface Dimensions {
  width: number;
  height: number;
}

/**
 * Resolve pixel dimensions from an explicit size ("1024x1024") or an aspect
 * ratio ("16:9"). Falls back to 1024x1024.
 */
export function resolveDimensions(size?: string, aspectRatio?: string): Dimensions {
  if (size) {
    const match = /^\s*(\d+)\s*[x*×]\s*(\d+)\s*$/i.exec(size);
    if (match) {
      return { width: Number(match[1]), height: Number(match[2]) };
    }
  }
  if (aspectRatio) {
    const ratio = ASPECT_RATIOS[aspectRatio];
    if (ratio) return ratio;
  }
  return { width: 1024, height: 1024 };
}

export const ASPECT_RATIOS: Record<string, Dimensions> = {
  "1:1": { width: 1024, height: 1024 },
  "16:9": { width: 1344, height: 768 },
  "9:16": { width: 768, height: 1344 },
  "4:3": { width: 1152, height: 864 },
  "3:4": { width: 864, height: 1152 },
  "3:2": { width: 1216, height: 832 },
  "2:3": { width: 832, height: 1216 },
};

/**
 * Labels used by ComfyUI's ResolutionSelector node.
 *
 * The node takes "16:9 (Widescreen)" rather than "16:9", so a template that
 * feeds it needs the long form.
 */
export const ASPECT_RATIO_LABELS: Record<string, string> = {
  "1:1": "1:1 (Square)",
  "2:3": "2:3 (Portrait Photo)",
  "3:2": "3:2 (Photo)",
  "3:4": "3:4 (Portrait Standard)",
  "4:3": "4:3 (Standard)",
  "9:16": "9:16 (Portrait Widescreen)",
  "16:9": "16:9 (Widescreen)",
  "21:9": "21:9 (Ultrawide)",
};

/**
 * Default negative prompt.
 *
 * The templates left it empty, which let the model produce soft, smudged
 * frames. These terms only rule out defects, so a project style that asks
 * for a painterly look is not fought.
 */
export const DEFAULT_NEGATIVE_PROMPT = [
  "模糊",
  "模糊不清",
  "低分辨率",
  "噪点",
  "涂抹感",
  "过度柔焦",
  "失焦",
  "过曝",
  "文字",
  "水印",
  "logo",
  "字幕",
  "多余手指",
  "手部畸形",
  "面部畸变",
  // The reference sheets used to leak their layout into the shot: the model
  // painted a crowd of copies of the same character instead of one person.
  "重复人物",
  "同一个人的多个副本",
  "人物排成一排",
  "人群",
  "角色设定表",
  "分栏构图",
  "半透明残影",
  "双重曝光",
  // The scenes are night-time by design, but the renders came back so dark
  // that the subject was unreadable.
  "过暗",
  "死黑",
  "看不清主体",
  "完全漆黑无细节",
].join("，");

/** Default target megapixels for templates that use a ResolutionSelector. */
export const DEFAULT_MEGAPIXELS = 0.7;

export function resolveMegapixels(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env.COMFYUI_MEGAPIXELS;
  if (!raw || raw.trim() === "") return DEFAULT_MEGAPIXELS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    console.warn(
      `[comfyui] invalid COMFYUI_MEGAPIXELS="${raw}", falling back to ${DEFAULT_MEGAPIXELS}`,
    );
    return DEFAULT_MEGAPIXELS;
  }
  return parsed;
}

export interface ComfyUIOutputFile {
  filename: string;
  subfolder: string;
  type: string;
}

interface ComfyUIHistoryEntry {
  outputs?: Record<string, { images?: ComfyUIOutputFile[]; gifs?: ComfyUIOutputFile[] }>;
  status?: { completed?: boolean; messages?: unknown[] };
}

/**
 * Collect every artifact produced by a finished ComfyUI run.
 * `gifs` holds video outputs (VideoHelperSuite writes them there),
 * `images` holds still frames and image outputs.
 */
export function collectOutputFiles(
  history: Record<string, ComfyUIHistoryEntry>,
): ComfyUIOutputFile[] {
  const files: ComfyUIOutputFile[] = [];
  for (const entry of Object.values(history ?? {})) {
    for (const output of Object.values(entry.outputs ?? {})) {
      for (const file of output.gifs ?? []) files.push(file);
      for (const file of output.images ?? []) files.push(file);
    }
  }
  return files;
}

const VIDEO_EXTENSIONS = [".mp4", ".webm", ".gif", ".mov"];

export function isVideoFile(filename: string): boolean {
  const lower = filename.toLowerCase();
  return VIDEO_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function pickVideoFile(files: ComfyUIOutputFile[]): ComfyUIOutputFile | undefined {
  return files.find((f) => isVideoFile(f.filename));
}

export function pickImageFile(files: ComfyUIOutputFile[]): ComfyUIOutputFile | undefined {
  return files.find((f) => !isVideoFile(f.filename));
}

// ── Provider ────────────────────────────────────────────────────────────────


/**
 * Override the sampler step count when COMFYUI_STEPS is set.
 *
 * On a 10GB card the Qwen-Image workflow runs ~44s per step (the weights
 * stream in and out of VRAM), so 25 steps is ~18 minutes per image. Fewer
 * steps trades a little detail for a lot of time.
 */
export function resolveSteps(
  env: Record<string, string | undefined> = process.env,
): number | undefined {
  const raw = env.COMFYUI_STEPS;
  if (!raw || raw.trim() === "") return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) {
    console.warn(`[comfyui] invalid COMFYUI_STEPS="${raw}", ignoring`);
    return undefined;
  }
  return Math.floor(parsed);
}

export function applyStepOverride(graph: Record<string, unknown>): void {
  const steps = resolveSteps();
  if (!steps) return;
  for (const node of Object.values(graph)) {
    const n = node as { class_type?: string; inputs?: Record<string, unknown> };
    if (!n || typeof n !== "object" || !n.inputs) continue;
    if (typeof n.class_type === "string" && /sampler/i.test(n.class_type)) {
      if (typeof n.inputs.steps === "number") {
        n.inputs.steps = steps;
      }
    }
  }
}

/**
 * Drop nodes whose placeholders never got a value (for example a LoadImage
 * for a reference image the caller did not provide) and unlink them.
 *
 * Without this a workflow with optional reference slots would submit the
 * literal placeholder as a filename and ComfyUI would fail the whole job.
 */
function pruneUnresolvedNodes(graph: Record<string, unknown>): void {
  const dead = new Set<string>();
  for (const [id, node] of Object.entries(graph)) {
    const inputs = (node as { inputs?: Record<string, unknown> })?.inputs;
    if (!inputs) continue;
    if (JSON.stringify(inputs).includes("{{")) dead.add(id);
  }
  if (dead.size === 0) return;
  for (const id of dead) delete graph[id];
  for (const node of Object.values(graph)) {
    const inputs = (node as { inputs?: Record<string, unknown> })?.inputs;
    if (!inputs) continue;
    for (const [key, value] of Object.entries(inputs)) {
      if (!Array.isArray(value)) continue;
      const filtered = value.filter(
        (link) => !Array.isArray(link) || !dead.has(String(link[0])),
      );
      if (filtered.length !== value.length) inputs[key] = filtered;
    }
  }
}

/**
 * Reference images are consumed by the VISION encoder, not by the sampler.
 * A 2560x1440 prop sheet costs several times what a 640x640 sheet costs,
 * and on a 10GB card the extra VRAM pressure makes the whole render crawl
 * (measured: 7-8 minutes per image with full-size references).
 *
 * Downscale every reference to at most REF_MAX_EDGE pixels before it is
 * uploaded. The identity/location information survives; the render time
 * does not.
 */
const REF_MAX_EDGE = Number(process.env.COMFYUI_REF_MAX_EDGE ?? 640);

async function downscaleReference(filePath: string): Promise<string> {
  try {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const run = promisify(execFile);

    const probe = await run("ffprobe", [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height",
      "-of",
      "csv=p=0",
      filePath,
    ]);
    const [w, h] = probe.stdout
      .trim()
      .split(",")
      .map((v) => Number(v.trim()));
    if (!w || !h) return filePath;
    const longest = Math.max(w, h);
    if (longest <= REF_MAX_EDGE) return filePath;

    const scale = REF_MAX_EDGE / longest;
    const outDir = path.resolve(
      process.env.UPLOAD_DIR || "./uploads",
      "tmp",
      "ref-scaled",
    );
    fs.mkdirSync(outDir, { recursive: true });
    const key = crypto
      .createHash("md5")
      .update(`${filePath}:${REF_MAX_EDGE}`)
      .digest("hex")
      .slice(0, 12);
    const out = path.join(outDir, `${key}.png`);
    if (fs.existsSync(out)) return out;

    await run("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-i",
      filePath,
      "-vf",
      `scale=${Math.round(w * scale)}:${Math.round(h * scale)}`,
      out,
    ]);
    return fs.existsSync(out) ? out : filePath;
  } catch {
    return filePath;
  }
}

export class ComfyUIProvider implements AIProvider, VideoProvider {
  private apiKey: string;
  private baseUrl: string;
  private model: string;
  private uploadDir: string;
  private workflow?: string;
  private workflowVideo?: string;
  private pollIntervalMs: number;
  private timeoutMs: number;
  private inputTypesCache: ComfyUIInputTypes | null = null;
  private maxResolution: number;
  private megapixels: number;

  constructor(params?: ComfyUIProviderParams) {
    this.apiKey = params?.apiKey || "";
    this.baseUrl = (params?.baseUrl || process.env.COMFYUI_BASE_URL || DEFAULT_COMFYUI_BASE_URL).replace(
      /\/+$/,
      "",
    );
    this.model = params?.model || process.env.COMFYUI_MODEL || "";
    this.uploadDir = params?.uploadDir || process.env.UPLOAD_DIR || "./uploads";
    this.workflow = params?.workflow || process.env.COMFYUI_WORKFLOW || "";
    this.workflowVideo =
      params?.workflowVideo || process.env.COMFYUI_WORKFLOW_VIDEO || this.workflow;
    this.pollIntervalMs = params?.pollIntervalMs ?? 2000;
    // A heavy render on a consumer GPU can take longer than 15 minutes
    // (the turnaround sheet did). Give it room before declaring a timeout.
    this.timeoutMs = params?.timeoutMs ?? 45 * 60 * 1000;
    this.maxResolution = resolveMaxResolution();
    this.megapixels = resolveMegapixels();
  }

  async generateText(_prompt: string, _options?: TextOptions): Promise<string> {
    throw new Error("ComfyUI workflows do not produce text output");
  }

  async generateImage(prompt: string, options?: ImageOptions): Promise<string> {
    const template = this.workflow;
    if (!template) {
      throw new Error(
        "ComfyUI: no workflow template configured. Set one in Settings > Image models > ComfyUI.",
      );
    }

    await this.assertReachable();

    const dims = resolveDimensions(options?.size, options?.aspectRatio);
    const refs = options?.referenceImages ?? [];
    const uploadedRefs = await this.uploadImages(refs);

    const vars: Record<string, string | number | undefined> = {
      prompt,
      negative_prompt: options?.negativePrompt ?? DEFAULT_NEGATIVE_PROMPT,
      // A caller-provided seed keeps a render reproducible across retries;
      // without one every attempt samples fresh noise.
      seed: options?.seed ?? Math.floor(Math.random() * 2 ** 31),
      width: dims.width,
      height: dims.height,
      // Some models (e.g. Qwen-Image) take a single "resolution" instead of
      // explicit width/height.
      resolution: Math.min(Math.max(dims.width, dims.height), this.maxResolution),
      aspect_ratio: options?.aspectRatio ?? "16:9",
      aspect_ratio_label:
        ASPECT_RATIO_LABELS[options?.aspectRatio ?? "16:9"] ??
        ASPECT_RATIO_LABELS["16:9"],
      megapixels: this.megapixels,
      model: this.model,
      checkpoint: this.model,
      filename_prefix: `acb_${genId()}`,
    };
    uploadedRefs.forEach((ref, index) => {
      vars[`ref_${index}`] = ref;
      vars[`reference_${index}`] = ref;
    });

    const graph = await this.buildGraph(template, vars);
    const promptId = await this.queue(graph);
    const files = await this.waitForOutputs(promptId);
    const image = pickImageFile(files);
    if (!image) {
      throw new Error("ComfyUI: the workflow produced no image output");
    }
    return this.downloadTo(image, "images");
  }

  async generateVideo(params: VideoGenerateParams): Promise<VideoGenerateResult> {
    const template = this.workflowVideo;
    if (!template) {
      throw new Error(
        "ComfyUI: no video workflow template configured. Set one in Settings > Video models > ComfyUI.",
      );
    }

    await this.assertReachable();

    // Video models are big (MiniMax H3 int8 + video/audio VAEs). If the image
    // model is still cached in VRAM, ComfyUI has to stream the video weights
    // in and out of VRAM on every step — measured 6 minutes instead of ~90
    // seconds. Evicting the cached models first is a cheap fix.
    await this.freeMemory();

    const dims = resolveDimensions(undefined, params.ratio);
    const uploadedRefs = await this.uploadImages(params.referenceImages ?? []);

    const vars: Record<string, string | number | undefined> = {
      prompt: params.prompt,
      negative_prompt: "",
      seed: Math.floor(Math.random() * 2 ** 31),
      width: dims.width,
      height: dims.height,
      resolution: Math.min(Math.max(dims.width, dims.height), this.maxResolution),
      aspect_ratio: params.ratio ?? "16:9",
      aspect_ratio_label:
        ASPECT_RATIO_LABELS[params.ratio ?? "16:9"] ??
        ASPECT_RATIO_LABELS["16:9"],
      megapixels: this.megapixels,
      duration: params.duration,
      // Video models usually work in frames; 24 fps matches the common
      // ComfyUI video templates.
      length: Math.max(1, Math.round(params.duration * 24)),
      model: this.model,
      checkpoint: this.model,
      filename_prefix: `acb_${genId()}`,
    };

    if ("firstFrame" in params && params.firstFrame) {
      const uploaded = await this.uploadImages([params.firstFrame]);
      vars.first_frame = uploaded[0];
      vars.initial_image = uploaded[0];
    }
    if ("lastFrame" in params && params.lastFrame) {
      const uploaded = await this.uploadImages([params.lastFrame]);
      vars.last_frame = uploaded[0];
    }
    if ("initialImage" in params && params.initialImage) {
      const uploaded = await this.uploadImages([params.initialImage]);
      vars.initial_image = uploaded[0];
      vars.first_frame = uploaded[0];
    }
    uploadedRefs.forEach((ref, index) => {
      vars[`ref_${index}`] = ref;
      vars[`reference_${index}`] = ref;
    });

    const graph = await this.buildGraph(template, vars);
    const promptId = await this.queue(graph);
    const files = await this.waitForOutputs(promptId);
    const video = pickVideoFile(files);
    if (!video) {
      throw new Error("ComfyUI: the workflow produced no video output");
    }
    const filePath = await this.downloadTo(video, "videos");

    const lastFrame = files.find((f) => !isVideoFile(f.filename));
    const lastFrameUrl = lastFrame ? await this.downloadTo(lastFrame, "images") : undefined;

    return { filePath, lastFrameUrl };
  }

  // ── internals ─────────────────────────────────────────────────────────────

  /**
   * Render the template and make sure it ends up in API format.
   *
   * Templates exported from the ComfyUI UI are in UI format; they are
   * converted with the server's own /object_info so widget names and
   * connection types line up.
   */
  private async buildGraph(
    template: string,
    vars: Record<string, string | number | undefined>,
  ): Promise<Record<string, unknown>> {
    try {
      const parsed = substituteInValue(JSON.parse(template), vars) as unknown;
      if (!parsed || typeof parsed !== "object") {
        throw new Error("workflow template is not a JSON object");
      }
      let graph: Record<string, unknown>;
      if (isUIGraph(parsed)) {
        const inputTypes = await this.fetchInputTypes();
        graph = convertUItoAPI(parsed as ComfyUIGraph, inputTypes) as unknown as Record<
          string,
          unknown
        >;
      } else {
        if (!isAPIGraph(parsed)) {
          throw new Error("workflow template is neither API format nor UI format");
        }
        graph = parsed as Record<string, unknown>;
      }
      applyStepOverride(graph);
      pruneUnresolvedNodes(graph);
      return graph;
    } catch (err) {
      throw new Error(
        `ComfyUI: invalid workflow template JSON (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  }

  /** /object_info tells us which inputs are widgets and which are links. */
  private async fetchInputTypes(): Promise<ComfyUIInputTypes> {
    if (this.inputTypesCache) return this.inputTypesCache;
    const res = await fetch(`${this.baseUrl}/object_info`, {
      headers: this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      throw new Error(
        `ComfyUI /object_info failed: ${res.status} (needed to convert a UI-format workflow)`,
      );
    }
    this.inputTypesCache = (await res.json()) as ComfyUIInputTypes;
    return this.inputTypesCache;
  }

  private async queue(graph: Record<string, unknown>): Promise<string> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/prompt`, {
        method: "POST",
        headers,
        body: JSON.stringify({ prompt: graph, client_id: `acb_${genId()}` }),
        // Submitting is fast; only the render takes minutes. A bounded
        // timeout keeps a dead ComfyUI box from blocking the task worker
        // for the default 5 minutes per call.
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      // "fetch failed" says nothing useful. Name the endpoint that is down —
      // this is almost always the ComfyUI box being powered off / crashed.
      throw new Error(
        `ComfyUI 不可达 (${this.baseUrl}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`ComfyUI /prompt failed: ${res.status} ${text}`);
    }

    const json = (await res.json()) as { prompt_id?: string; error?: unknown };
    if (!json.prompt_id) {
      throw new Error(`ComfyUI /prompt returned no prompt_id: ${JSON.stringify(json)}`);
    }
    return json.prompt_id;
  }

  /**
   * Fail fast (and with a useful message) when the ComfyUI box is down.
   *
   * Without this the provider throws an opaque "fetch failed" and the task
   * queue burns through every pending job in seconds.
   */

  /** Best-effort: ask ComfyUI to drop cached models and free VRAM. */
  private async freeMemory(): Promise<void> {
    try {
      await fetch(`${this.baseUrl}/free`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
        },
        body: JSON.stringify({ unload_models: true, free_memory: true }),
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      // Best effort only — a failed cleanup must not break the render.
    }
  }

  private async assertReachable(): Promise<void> {
    try {
      const res = await fetch(`${this.baseUrl}/system_stats`, {
        headers: this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : undefined,
        signal: AbortSignal.timeout(8000),
      });
      // Any HTTP answer means the box is up. A 404 just means this build of
      // ComfyUI has no /system_stats endpoint — that is not an outage.
      void res;
    } catch (err) {
      throw new Error(
        `ComfyUI 不可达 (${this.baseUrl}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async waitForOutputs(promptId: string): Promise<ComfyUIOutputFile[]> {
    const deadline = Date.now() + this.timeoutMs;
    for (;;) {
      const res = await fetch(`${this.baseUrl}/history/${promptId}`, {
        headers: this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : undefined,
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        throw new Error(`ComfyUI /history failed: ${res.status}`);
      }
      const history = (await res.json()) as Record<string, ComfyUIHistoryEntry>;
      const entry = history?.[promptId];
      if (entry) {
        const files = collectOutputFiles(history);
        if (files.length > 0) return files;
      }
      if (Date.now() > deadline) {
        throw new Error(`ComfyUI: timed out after ${this.timeoutMs}ms waiting for ${promptId}`);
      }
      await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
    }
  }

  /** Upload local images so the workflow can reference them as [input] files. */
  private async uploadImages(filePaths: string[]): Promise<string[]> {
    const uploaded: string[] = [];
    for (const filePath of filePaths) {
      if (!filePath) continue;
      if (/^https?:\/\//i.test(filePath)) {
        uploaded.push(filePath);
        continue;
      }
      if (!fs.existsSync(filePath)) {
        throw new Error(`ComfyUI: reference image not found: ${filePath}`);
      }
      const buffer = fs.readFileSync(await downscaleReference(filePath));
      const form = new FormData();
      form.append(
        "image",
        new Blob([new Uint8Array(buffer)]),
        path.basename(filePath),
      );
      form.append("type", "input");
      form.append("overwrite", "true");
      const res = await fetch(`${this.baseUrl}/upload/image`, {
        method: "POST",
        headers: this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : undefined,
        body: form,
        // Without a deadline this request can hang forever and the single
        // task worker stops picking up anything else — it happened here: one
        // stalled upload froze the whole frame queue for 88 minutes.
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`ComfyUI /upload/image failed: ${res.status} ${text}`);
      }
      const json = (await res.json()) as { name?: string; subfolder?: string };
      if (!json.name) {
        throw new Error(`ComfyUI /upload/image returned no name: ${JSON.stringify(json)}`);
      }
      uploaded.push(json.subfolder ? `${json.subfolder}/${json.name}` : json.name);
    }
    return uploaded;
  }

  /** Download a produced artifact and store it under the local upload dir. */
  private async downloadTo(file: ComfyUIOutputFile, kind: "images" | "videos"): Promise<string> {
    const params = new URLSearchParams({
      filename: file.filename,
      subfolder: file.subfolder ?? "",
      type: file.type ?? "output",
    });
    const res = await fetch(`${this.baseUrl}/view?${params.toString()}`, {
      headers: this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : undefined,
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      throw new Error(`ComfyUI /view failed: ${res.status}`);
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    const ext = path.extname(file.filename) || (kind === "videos" ? ".mp4" : ".png");
    const dir = path.join(this.uploadDir, kind);
    fs.mkdirSync(dir, { recursive: true });
    const filepath = path.join(dir, `${genId()}${ext}`);
    fs.writeFileSync(filepath, buffer);
    return filepath;
  }
}

/**
 * Deterministic 31-bit seed from a string (FNV-1a).
 *
 * Used so the same shot with the same reference set renders the same frame
 * on every retry instead of resampling.
 */
export function stableSeed(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % 2147483647;
}
