/**
 * Tolerant JSON extraction for LLM output.
 *
 * Models rarely return pure JSON: they wrap it in markdown fences, prepend
 * "好的，这是结果：", or append a short explanation afterwards. A bare
 * `JSON.parse(result)` turns any of that into a 500 and kills the whole
 * pipeline stage.
 *
 * `parseJSONLoose` tries, in order:
 *   1. the raw text,
 *   2. the content of the first markdown code fence,
 *   3. the first balanced {...} / [...] block found in the text,
 *   4. the same, after stripping control characters.
 */

/** Remove control characters that break JSON.parse (except \n \r \t). */
export function stripControlChars(text: string): string {
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
}

/** Content of the first markdown code fence, if any. */
export function extractFencedBlock(text: string): string | null {
  const match = text.match(/```(?:json|JSON)?\s*([\s\S]*?)```/);
  return match ? match[1].trim() : null;
}

/**
 * Remove reasoning blocks emitted by thinking models.
 *
 * Models such as DeepSeek-R1 / Qwen-thinking answer with a `<think>...`
 * block before the actual answer. The reasoning text itself often contains
 * brackets and quotes, so it has to go before any JSON block is located —
 * otherwise the extractor happily returns a fragment of the reasoning.
 */
export function stripReasoningBlocks(text: string): string {
  return text
    .replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, "")
    .replace(/<reasoning>[\s\S]*?<\/reasoning>/gi, "")
    .replace(/<\|im_(?:start|end)\|>/gi, "")
    .trim();
}

/**
 * Find the first balanced JSON object or array in the text.
 *
 * String literals and escapes are respected, so braces inside strings do not
 * break the balance.
 */
export function extractJSONBlock(text: string): string | null {
  const source = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch !== "{" && ch !== "[") continue;

    const closeCh = ch === "{" ? "}" : "]";
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let j = i; j < source.length; j++) {
      const cur = source[j];

      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (cur === "\\") {
          escaped = true;
        } else if (cur === '"') {
          inString = false;
        }
        continue;
      }

      if (cur === '"') {
        inString = true;
        continue;
      }

      if (cur === ch) depth++;
      else if (cur === closeCh) {
        depth--;
        if (depth === 0) {
          return source.slice(i, j + 1);
        }
      }
    }
  }
  return null;
}

/**
 * Parse JSON from an LLM response, tolerating the usual noise around it.
 *
 * @param text raw model output
 * @param context short label used in the error message
 */
export function parseJSONLoose<T = unknown>(text: string, context?: string): T {
  const label = context ? ` for ${context}` : "";
  const attempts: string[] = [];

  const raw = stripReasoningBlocks((text ?? "").trim());
  if (!raw) {
    throw new Error(`Empty JSON response${label}`);
  }

  attempts.push(raw);

  const fenced = extractFencedBlock(raw);
  if (fenced) attempts.push(fenced);

  const block = extractJSONBlock(raw);
  if (block) attempts.push(block);

  const cleanedBlock = block ? stripControlChars(block) : null;
  if (cleanedBlock && cleanedBlock !== block) attempts.push(cleanedBlock);

  const cleanedFenced = fenced ? stripControlChars(fenced) : null;
  if (cleanedFenced && cleanedFenced !== fenced) attempts.push(cleanedFenced);

  let lastError: unknown;
  for (const attempt of attempts) {
    try {
      return JSON.parse(attempt) as T;
    } catch (err) {
      lastError = err;
    }
  }

  const snippet = raw.slice(0, 200).replace(/\s+/g, " ");
  throw new Error(
    `Could not parse JSON${label}: ${lastError instanceof Error ? lastError.message : String(lastError)}. Output started with: ${snippet}`,
  );
}
