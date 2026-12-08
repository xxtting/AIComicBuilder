/**
 * Agent platform registry — the single source of truth.
 *
 * The settings UI and the API validation both read this list, so a new
 * channel only has to be added here (plus its caller in agent-caller.ts).
 *
 * `appId` means something different per platform:
 *   - bailian : the DashScope application id
 *   - dify    : the Dify base URL (the app id is baked into the workflow)
 *   - coze    : the bot id
 *   - openai  : unused (the model id is used instead)
 *   - custom  : unused (the full URL lives in the extra config)
 */
export type AgentPlatformId =
  | "bailian"
  | "dify"
  | "coze"
  | "openai"
  | "custom";

export interface AgentPlatformDef {
  id: AgentPlatformId;
  /** i18n key: settings.agentPlatform_<labelKey> */
  labelKey: string;
  /** i18n key describing the app id field */
  appIdLabelKey: string;
  /** i18n key with an example value */
  appIdPlaceholderKey: string;
  /** i18n key with a one line explanation */
  descKey: string;
  /** extra form fields the platform needs */
  fields: Array<"baseUrl" | "modelId" | "extra">;
  /** whether an API key is required */
  requiresApiKey: boolean;
  /** whether the platform can stream its answer */
  supportsStreaming: boolean;
}

export const AGENT_PLATFORMS: AgentPlatformDef[] = [
  {
    id: "bailian",
    labelKey: "bailian",
    appIdLabelKey: "agentAppId_bailian",
    appIdPlaceholderKey: "agentAppIdPlaceholder_bailian",
    descKey: "agentPlatformDesc_bailian",
    fields: [],
    requiresApiKey: true,
    supportsStreaming: true,
  },
  {
    id: "dify",
    labelKey: "dify",
    appIdLabelKey: "agentAppId_dify",
    appIdPlaceholderKey: "agentAppIdPlaceholder_dify",
    descKey: "agentPlatformDesc_dify",
    fields: [],
    requiresApiKey: true,
    supportsStreaming: true,
  },
  {
    id: "coze",
    labelKey: "coze",
    appIdLabelKey: "agentAppId_coze",
    appIdPlaceholderKey: "agentAppIdPlaceholder_coze",
    descKey: "agentPlatformDesc_coze",
    fields: [],
    requiresApiKey: true,
    supportsStreaming: false,
  },
  {
    id: "openai",
    labelKey: "openai",
    appIdLabelKey: "agentAppId_openai",
    appIdPlaceholderKey: "agentAppIdPlaceholder_openai",
    descKey: "agentPlatformDesc_openai",
    fields: ["baseUrl", "modelId"],
    requiresApiKey: true,
    supportsStreaming: true,
  },
  {
    id: "custom",
    labelKey: "custom",
    appIdLabelKey: "agentAppId_custom",
    appIdPlaceholderKey: "agentAppIdPlaceholder_custom",
    descKey: "agentPlatformDesc_custom",
    fields: ["extra"],
    requiresApiKey: false,
    supportsStreaming: false,
  },
];

export const AGENT_PLATFORM_IDS: AgentPlatformId[] = AGENT_PLATFORMS.map(
  (p) => p.id,
);

export function getAgentPlatform(
  id: string | undefined | null,
): AgentPlatformDef | undefined {
  return AGENT_PLATFORMS.find((p) => p.id === id);
}

export function isAgentPlatformId(id: unknown): id is AgentPlatformId {
  return typeof id === "string" && AGENT_PLATFORM_IDS.includes(id as AgentPlatformId);
}

/**
 * Extra configuration for the "custom" channel.
 *
 * `bodyTemplate` may contain the placeholder {{prompt}}; it is sent as the
 * request body (a JSON object is merged, a plain string is sent verbatim).
 * `outputPath` is a dot path into the JSON response ("data.answer"), or
 * omitted to use the raw response body.
 */
export interface AgentExtraConfig {
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  bodyTemplate?: string;
  outputPath?: string;
}

export function parseAgentExtra(raw: unknown): AgentExtraConfig {
  if (!raw) return {};
  if (typeof raw === "object") return raw as AgentExtraConfig;
  if (typeof raw !== "string") return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as AgentExtraConfig) : {};
  } catch {
    return {};
  }
}

export function readJsonPath(source: unknown, path: string): unknown {
  if (!path) return source;
  let current: unknown = source;
  for (const segment of path.split(".")) {
    if (current === null || current === undefined) return undefined;
    if (typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}
