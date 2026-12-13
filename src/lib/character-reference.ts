import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";

const uploadDir = process.env.UPLOAD_DIR || "./uploads";

/**
 * A four-view turnaround sheet is much wider than tall. A character sheet is
 * a single figure, usually square-ish.
 */
function looksLikeSheet(width: number, height: number): boolean {
  return width / height >= 1.4;
}

/**
 * Crop the front view out of a four-view turnaround sheet.
 *
 * Why this matters: a 4-panel sheet is easily read by the image model as
 * "four different people". In a shot that also contains four people the
 * model happily maps the four panels onto them and the character identity
 * is lost. Cropping to a single view keeps the reference unambiguous.
 *
 * Falls back to the original file when anything goes wrong.
 */
export async function prepareCharacterReference(refPath: string): Promise<string> {
  try {
    if (!fs.existsSync(refPath)) return refPath;

    const { width, height } = await probeSize(refPath);
    if (!width || !height || !looksLikeSheet(width, height)) return refPath;

    // Front view = leftmost panel. Trim the title band on top and the
    // name label at the bottom.
    const panelW = Math.floor(width / 4);
    const cropW = Math.floor(panelW * 0.92);
    const cropH = Math.floor(height * 0.86);
    const cropX = Math.floor((panelW - cropW) / 2);
    const cropY = Math.floor(height * 0.07);

    const cacheDir = path.resolve(uploadDir, "tmp", "character-refs");
    fs.mkdirSync(cacheDir, { recursive: true });
    const hash = crypto.createHash("md5").update(refPath).digest("hex").slice(0, 12);
    const out = path.join(cacheDir, `${hash}.png`);
    if (fs.existsSync(out)) return out;

    // Cut the white studio backdrop out and drop the figure onto a dark
    // neutral ground. A person on a white studio background reads as a
    // "model sheet" to the image model, and it answers with a line-up of
    // copies instead of a single character inside the scene.
    await new Promise<void>((resolve, reject) => {
      execFile(
        "ffmpeg",
        [
          "-v",
          "error",
          "-y",
          "-i",
          refPath,
          "-filter_complex",
          `[0:v]crop=${cropW}:${cropH}:${cropX}:${cropY},colorkey=0xFFFFFF:0.14:0.06[fg];` +
            `color=c=0x2b2724:s=${cropW}x${cropH}[bg];[bg][fg]overlay=format=auto`,
          "-frames:v",
          "1",
          out,
        ],
        (err) => (err ? reject(err) : resolve()),
      );
    });

    return fs.existsSync(out) ? out : refPath;
  } catch {
    return refPath;
  }
}

function probeSize(file: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    execFile(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height",
        "-of",
        "csv=s=x:p=0",
        file,
      ],
      (err, stdout) => {
        if (err) {
          resolve({ width: 0, height: 0 });
          return;
        }
        const [w, h] = stdout.trim().split("x").map((n) => parseInt(n, 10));
        resolve({ width: w || 0, height: h || 0 });
      },
    );
  });
}
