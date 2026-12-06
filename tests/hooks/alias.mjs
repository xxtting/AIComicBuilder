//
// Node ESM resolve hook:
//   - maps the Next.js path alias "@/..." to "src/..."
//   - resolves extensionless relative imports ("./blocks" -> "./blocks.ts")
//     because Node's ESM resolver requires explicit file extensions.
//
// Enables running the TypeScript sources directly under Node's built-in test
// runner without adding any dependency.
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";

const SRC_DIR = path.resolve(process.cwd(), "src");

const CANDIDATES = ["", ".ts", ".tsx", ".mts", ".js", ".mjs", "/index.ts", "/index.tsx"];

function firstExistingFile(base) {
  for (const ext of CANDIDATES) {
    const candidate = base + ext;
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // not a file, try the next candidate
    }
  }
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) {
    const target = firstExistingFile(path.join(SRC_DIR, specifier.slice(2)));
    if (target) {
      return { url: pathToFileURL(target).href, shortCircuit: true };
    }
  }

  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const parent = context.parentURL
      ? path.dirname(fileURLToPath(context.parentURL))
      : process.cwd();
    const target = firstExistingFile(path.resolve(parent, specifier));
    if (target) {
      return { url: pathToFileURL(target).href, shortCircuit: true };
    }
  }

  return nextResolve(specifier, context);
}
