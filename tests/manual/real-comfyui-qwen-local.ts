import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ComfyUIProvider } from '@/lib/ai/providers/comfyui';

const repo = '/root/.openclaw/workspace/projects/ai-comic-builder';
const workflow = fs.readFileSync(path.join(repo, 'templates/comfyui/qwen-image-2.1-t2i-gguf-local.json'), 'utf8');
const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-qwenlocal-'));

const provider = new ComfyUIProvider({
  baseUrl: 'http://192.168.0.33:8188',
  uploadDir,
  workflow,
  pollIntervalMs: 8000,
  timeoutMs: 30 * 60 * 1000,
});

console.log('调用 generateImage（出品方结构 + 本机模型，1:1）...');
const t0 = Date.now();
try {
  const filePath = await provider.generateImage(
    'A red panda in a neon-lit rainy street at night, cinematic lighting, highly detailed',
    { aspectRatio: '1:1' },
  );
  console.log('SUCCESS', ((Date.now() - t0) / 1000).toFixed(1) + 's', filePath, fs.statSync(filePath).size, 'bytes');
} catch (err) {
  console.log('FAILED after', ((Date.now() - t0) / 1000).toFixed(1) + 's:', err instanceof Error ? err.message : String(err));
}
process.exit(0);
