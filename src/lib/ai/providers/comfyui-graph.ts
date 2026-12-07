/**
 * ComfyUI graph conversion: UI format -> API format.
 *
 * ComfyUI's "Save" button exports the **UI** format (a node graph with links),
 * while `POST /prompt` only accepts the **API** format (a flat map of
 * `{ nodeId: { class_type, inputs } }`). The official templates served by
 * `/api/workflow_templates/*.json` are UI format too.
 *
 * This module converts one into the other so users can paste whatever they
 * exported and it still runs.
 */

/** Input types that are connections rather than widgets. */
export const LINK_TYPES = new Set([
  "MODEL",
  "CLIP",
  "CLIP_VISION",
  "CLIP_VISION_OUTPUT",
  "VAE",
  "LATENT",
  "IMAGE",
  "MASK",
  "CONDITIONING",
  "CONTROL_NET",
  "AUDIO",
  "VIDEO",
  "NOISE",
  "GUIDER",
  "SAMPLER",
  "SIGMAS",
  "GLIGEN",
  "STYLE_MODEL",
  "PHOTOMAKER",
  "UPSCALE_MODEL",
]);

export interface ComfyUIInputSpec {
  input?: {
    required?: Record<string, unknown>;
    optional?: Record<string, unknown>;
  };
}

export type ComfyUIInputTypes = Record<string, ComfyUIInputSpec>;

export interface ComfyUIGraph {
  nodes?: Array<Record<string, unknown>>;
  links?: unknown[];
  [key: string]: unknown;
}

/** True when the graph is already in API format (a map keyed by node id). */
export function isAPIGraph(graph: unknown): boolean {
  if (!graph || typeof graph !== "object") return false;
  if (Array.isArray(graph)) return false;
  const entries = Object.values(graph as Record<string, unknown>);
  if (entries.length === 0) return false;
  return entries.every(
    (entry) =>
      !!entry &&
      typeof entry === "object" &&
      typeof (entry as { class_type?: unknown }).class_type === "string"
  );
}

/** True when the graph looks like the UI format (nodes array + links). */
export function isUIGraph(graph: unknown): boolean {
  if (!graph || typeof graph !== "object") return false;
  const g = graph as ComfyUIGraph;
  return Array.isArray(g.nodes) && Array.isArray(g.links);
}

function specType(spec: unknown): string | null {
  if (typeof spec === "string") return spec;
  if (Array.isArray(spec) && typeof spec[0] === "string") return spec[0];
  return null;
}

function isLinkInput(spec: unknown): boolean {
  const type = specType(spec);
  if (!type) return false;
  if (Array.isArray(spec) && Array.isArray(spec[0])) return false; // combo widget
  return LINK_TYPES.has(type);
}

function specConfig(spec: unknown): Record<string, unknown> | undefined {
  if (Array.isArray(spec) && spec.length > 1 && spec[1] && typeof spec[1] === "object") {
    return spec[1] as Record<string, unknown>;
  }
  return undefined;
}

/**
 * Convert a UI-format graph into API format.
 *
 * @param ui the parsed UI graph
 * @param inputTypes `/object_info` output, used to tell widgets from links
 *        and to know the order the widget values appear in
 */
export function convertUItoAPI(
  ui: ComfyUIGraph,
  inputTypes: ComfyUIInputTypes = {},
): Record<string, { class_type: string; inputs: Record<string, unknown>; _meta?: { title: string } }> {
  const linkMap = new Map<number, { originId: number; originSlot: number }>();
  for (const link of ui.links ?? []) {
    if (Array.isArray(link) && link.length >= 3) {
      linkMap.set(Number(link[0]), { originId: Number(link[1]), originSlot: Number(link[2]) });
    } else if (link && typeof link === "object") {
      const l = link as { id?: number; origin_id?: number; origin_slot?: number };
      if (l.id !== undefined) {
        linkMap.set(Number(l.id), {
          originId: Number(l.origin_id ?? 0),
          originSlot: Number(l.origin_slot ?? 0),
        });
      }
    }
  }

  const api: Record<string, { class_type: string; inputs: Record<string, unknown>; _meta?: { title: string } }> = {};

  for (const node of ui.nodes ?? []) {
    const id = String(node.id);
    const classType = String(node.type ?? "");
    if (!classType) continue;

    // Frontend-only nodes (MarkdownNote, ...) do not exist on the backend and
    // would make ComfyUI reject the whole graph with "missing_node_type".
    // They are always leaves, so dropping the ones we cannot resolve is safe.
    if (inputTypes[classType] === undefined && !nodeHasLinks(node)) {
      continue;
    }

    const spec = inputTypes[classType]?.input ?? {};
    const ordered = [
      ...Object.entries(spec.required ?? {}),
      ...Object.entries(spec.optional ?? {}),
    ];

    const uiInputs = new Map<string, { link?: number | null }>();
    for (const raw of (node.inputs as Array<Record<string, unknown>>) ?? []) {
      if (raw && typeof raw.name === "string") {
        uiInputs.set(raw.name, { link: (raw.link as number | null) ?? null });
      }
    }

    const widgets = Array.isArray(node.widgets_values)
      ? [...(node.widgets_values as unknown[])]
      : [];

    // Newer ComfyUI exports carry `widgets_values_named`, which maps every
    // widget to its input name. The positional order of `widgets_values` does
    // NOT always follow the INPUT_TYPES order (dynamic combo widgets such as
    // SaveImageAdvanced's "format.bit_depth" / "format.input_color_space"
    // are interleaved differently), so named values must win when present.
    const named = (node.widgets_values_named ?? null) as Record<
      string,
      unknown
    > | null;
    const specByName = new Map<string, unknown>(ordered);

    const inputs: Record<string, unknown> = {};

    // 1) connections
    for (const [name, info] of uiInputs) {
      if (info.link === null || info.link === undefined) continue;
      const link = linkMap.get(Number(info.link));
      // ComfyUI looks the origin node up by string key, so the id must be a
      // string here (["13", 0]); a numeric id makes its validator throw KeyError.
      if (link) inputs[name] = [String(link.originId), link.originSlot];
    }

    if (named && typeof named === "object") {
      // 2a) named widget values: exact, no guessing
      for (const [name, value] of Object.entries(named)) {
        if (name === "control_after_generate") continue;
        if (inputs[name] !== undefined) continue;
        const base = name.split(".")[0];
        const baseSpec = specByName.get(base);
        if (baseSpec !== undefined && isLinkInput(baseSpec)) continue;
        inputs[name] = value;
      }
    } else {
      // 2b) positional widget values, in INPUT_TYPES order
      let cursor = 0;
      for (const [name, rawSpec] of ordered) {
        if (inputs[name] !== undefined) continue;
        if (isLinkInput(rawSpec)) continue;
        if (cursor >= widgets.length) continue;
        const value = widgets[cursor++];
        if (value === undefined) continue;
        inputs[name] = value;
        const config = specConfig(rawSpec);
        if (config && config.control_after_generate) {
          // seeds carry an extra "control after generate" widget that is not an input
          cursor++;
        }
      }
    }

    const entry: { class_type: string; inputs: Record<string, unknown>; _meta?: { title: string } } = {
      class_type: classType,
      inputs,
    };
    if (typeof node.title === "string" && node.title) {
      entry._meta = { title: node.title };
    }
    api[id] = entry;
  }

  return api;
}

function nodeHasLinks(node: Record<string, unknown>): boolean {
  const inputs = (node.inputs as Array<Record<string, unknown>>) ?? [];
  if (inputs.some((i) => i && i.link !== null && i.link !== undefined)) return true;
  const outputs = (node.outputs as Array<Record<string, unknown>>) ?? [];
  return outputs.some(
    (o) =>
      o &&
      Array.isArray(o.links) &&
      (o.links as unknown[]).length > 0,
  );
}
