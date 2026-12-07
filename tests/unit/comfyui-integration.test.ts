import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ComfyUIProvider } from "@/lib/ai/providers/comfyui";

interface FakeServer {
  url: string;
  submitted: Array<Record<string, unknown>>;
  uploads: string[];
  close: () => Promise<void>;
}

/** Minimal fake ComfyUI: /prompt, /history, /view, /upload/image. */
async function startFakeComfyUI(options?: { video?: boolean }): Promise<FakeServer> {
  const submitted: Array<Record<string, unknown>> = [];
  const uploads: string[] = [];
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x42]);
  const mp4Bytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);

  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/prompt") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        submitted.push(JSON.parse(body));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ prompt_id: "pid-1", number: 1, node_errors: {} }));
      });
      return;
    }
    if (req.method === "GET" && req.url?.startsWith("/history/")) {
      const outputs = options?.video
        ? { "9": { gifs: [{ filename: "clip.mp4", subfolder: "", type: "output" }] } }
        : { "9": { images: [{ filename: "frame.png", subfolder: "", type: "output" }] } };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ "pid-1": { outputs, status: { completed: true } } }));
      return;
    }
    if (req.method === "GET" && req.url?.startsWith("/view")) {
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.end(options?.video ? mp4Bytes : pngBytes);
      return;
    }
    if (req.method === "POST" && req.url === "/upload/image") {
      uploads.push(req.url);
      let size = 0;
      req.on("data", (chunk) => {
        size += chunk.length;
      });
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ name: "uploaded.png", subfolder: "", type: "input", size }));
      });
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    url: `http://127.0.0.1:${port}`,
    submitted,
    uploads,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const IMAGE_WORKFLOW = JSON.stringify({
  "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "{{checkpoint}}" } },
  "3": { class_type: "KSampler", inputs: { text: "{{prompt}}", seed: "{{seed}}", width: "{{width}}", height: "{{height}}" } },
});

describe("ComfyUI provider (integration against a fake server)", () => {
  let server: FakeServer;
  let uploadDir: string;

  before(async () => {
    server = await startFakeComfyUI();
    uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "acb-comfy-"));
  });

  after(async () => {
    await server.close();
    fs.rmSync(uploadDir, { recursive: true, force: true });
  });

  it("generates an image: renders the template, queues it, stores the result locally", async () => {
    const provider = new ComfyUIProvider({
      baseUrl: server.url,
      model: "sd_xl.safetensors",
      uploadDir,
      workflow: IMAGE_WORKFLOW,
      pollIntervalMs: 10,
    });

    const filePath = await provider.generateImage("a red panda", { aspectRatio: "16:9" });

    assert.equal(server.submitted.length, 1);
    const graph = server.submitted[0].prompt as Record<string, any>;
    assert.equal(graph["3"].inputs.text, "a red panda");
    // placeholders are substituted on the parsed structure, so numeric
    // placeholders keep their numeric type
    assert.equal(graph["3"].inputs.width, 1344);
    assert.equal(graph["3"].inputs.height, 768);
    assert.equal(graph["1"].inputs.ckpt_name, "sd_xl.safetensors");

    assert.ok(fs.existsSync(filePath), "the downloaded image should exist on disk");
    assert.ok(filePath.includes(path.join("uploads", "images")) || filePath.includes("images"));
    assert.ok(fs.statSync(filePath).size > 0);
  });

  it("fails fast with a clear message when no workflow template is configured", async () => {
    const provider = new ComfyUIProvider({ baseUrl: server.url, uploadDir });
    await assert.rejects(() => provider.generateImage("x"), /no workflow template/i);
  });
});

describe("ComfyUI provider (video against a fake server)", () => {
  it("generates a video and stores it locally", async () => {
    const server = await startFakeComfyUI({ video: true });
    const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "acb-comfy-v-"));
    try {
      const provider = new ComfyUIProvider({
        baseUrl: server.url,
        uploadDir,
        workflowVideo: IMAGE_WORKFLOW,
        pollIntervalMs: 10,
      });

      const result = await provider.generateVideo({
        prompt: "camera pans left",
        duration: 5,
        ratio: "16:9",
        initialImage: "",
      } as never);

      assert.ok(result.filePath.endsWith(".mp4"));
      assert.ok(fs.existsSync(result.filePath));
    } finally {
      await server.close();
      fs.rmSync(uploadDir, { recursive: true, force: true });
    }
  });
});
