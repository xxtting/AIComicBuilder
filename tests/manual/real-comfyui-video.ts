import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ComfyUIProvider } from '@/lib/ai/providers/comfyui';

const repo = '/root/.openclaw/workspace/projects/ai-comic-builder';
const workflow = fs.readFileSync(path.join(repo, 'templates/comfyui/minimax-h3-4step-sla.json'), 'utf8');
const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-h3-'));

const provider = new ComfyUIProvider({
  baseUrl: 'http://192.168.0.33:8188',
  uploadDir,
  workflow,
  workflowVideo: workflow,
  pollIntervalMs: 8000,
  timeoutMs: 40 * 60 * 1000,
});

const prompt =
  'A red panda walks through a neon-lit rainy street at night, camera slowly pushes in, '
  + 'rain streaks, puddle reflections, distant thunder and soft synth ambience.';

console.log('调用 generateVideo（MiniMax H3 4步 SLA，2 秒）...');
const t0 = Date.now();
try {
  const result = await provider.generateVideo({
    prompt,
    duration: 2,
    ratio: '16:9',
  } as never);
  console.log('SUCCESS', ((Date.now() - t0) / 1000).toFixed(1) + 's', result.filePath, fs.statSync(result.filePath).size, 'bytes');
} catch (err) {
  console.log('FAILED after', ((Date.now() - t0) / 1000).toFixed(1) + 's:', err instanceof Error ? err.message : String(err));
}
process.exit(0);
