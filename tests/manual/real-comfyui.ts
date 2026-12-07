import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ComfyUIProvider } from '@/lib/ai/providers/comfyui';

const repo = '/root/.openclaw/workspace/projects/ai-comic-builder';
const workflow = fs.readFileSync(path.join(repo, 'templates/comfyui/qwen-image-2.1-turbo.json'), 'utf8');
const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-real-'));

const provider = new ComfyUIProvider({
  baseUrl: 'http://192.168.0.33:8188',
  uploadDir,
  workflow,
  pollIntervalMs: 5000,
  timeoutMs: 20 * 60 * 1000,
});

console.log('provider 已构造，开始调用真机 generateImage...');
const t0 = Date.now();
try {
  const filePath = await provider.generateImage(
    'a red panda walking on a neon-lit rainy street at night, cinematic lighting, highly detailed',
    { aspectRatio: '1:1' },
  );
  const stat = fs.statSync(filePath);
  console.log('SUCCESS', ((Date.now() - t0) / 1000).toFixed(1) + 's', filePath, stat.size, 'bytes');
} catch (err) {
  console.log('FAILED after', ((Date.now() - t0) / 1000).toFixed(1) + 's:', err instanceof Error ? err.message : String(err));
}
process.exit(0);
