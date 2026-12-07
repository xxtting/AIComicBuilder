import { createOpenAI } from "@ai-sdk/openai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import type { LanguageModel } from "ai";
import {
  extractFencedBlock,
  extractJSONBlock,
  stripControlChars,
  stripReasoningBlocks,
} from "@/lib/ai/json-extract";

export interface ProviderConfig {
  protocol: string;
  baseUrl: string;
  apiKey: string;
  secretKey?: string;
  modelId: string;
}

export function createLanguageModel(config: ProviderConfig): LanguageModel {
  switch (config.protocol) {
    case "openai": {
      const provider = createOpenAI({
        apiKey: config.apiKey,
        baseURL: config.baseUrl,
      });
      return provider.chat(config.modelId);
    }
    case "gemini": {
      const provider = createGoogleGenerativeAI({
        apiKey: config.apiKey,
      });
      return provider(config.modelId);
    }
    default:
      throw new Error(`Unsupported protocol: ${config.protocol}`);
  }
}

/**
 * Strip markdown code fences from AI response if present.
 */
function isParseableJSON(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

export function extractJSON(text: string): string {
  // Tolerant extraction: a model may wrap the JSON in a markdown fence, add a
  // preamble like "好的，结果如下：", or append commentary afterwards. Every
  // caller of this helper feeds the result to JSON.parse, so returning the
  // first balanced JSON block is what makes those call sites survive.
  const raw = stripReasoningBlocks((text ?? "").trim());

  const fenced = extractFencedBlock(raw);
  if (fenced) {
    const cleaned = stripControlChars(fenced);
    if (isParseableJSON(cleaned)) return cleaned;
  }

  const block = extractJSONBlock(raw);
  if (block) {
    const cleaned = stripControlChars(block);
    if (isParseableJSON(cleaned)) return cleaned;
  }

  // Fallback: original behaviour (raw text without control characters)
  return stripControlChars(raw);
}
