import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ComfyUIProvider } from '@/lib/ai/providers/comfyui';

const repo = '/root/.openclaw/workspace/projects/ai-comic-builder';
const workflow = fs.readFileSync(path.join(repo, 'templates/comfyui/minimax-h3-4step-sla-flf2v.json'), 'utf8');
const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-flf2v-'));

const provider = new ComfyUIProvider({
  baseUrl: 'http://192.168.0.33:8188',
  uploadDir,
  workflow,
  workflowVideo: workflow,
  pollIntervalMs: 8000,
  timeoutMs: 40 * 60 * 1000,
});

const first = '/tmp/real_D_8B.png';
const last = '/tmp/h3_frame.png';

console.log('调用 generateVideo（首尾帧模式，2 秒）...');
const t0 = Date.now();
try {
  const result = await provider.generateVideo({
    prompt:
      'The red panda walks forward through the neon-lit rainy street, camera follows slowly,'
      + ' rain streaks, wet asphalt reflections, distant thunder.',
    duration: 2,
    ratio: '16:9',
    firstFrame: first,
    lastFrame: last,
  } as never);
  console.log('SUCCESS', ((Date.now() - t0) / 1000).toFixed(1) + 's', result.filePath, fs.statSync(result.filePath).size, 'bytes');
  console.log('LAST_FRAME=' + (result.lastFrameUrl ?? 'none'));
} catch (err) {
  console.log('FAILED after', ((Date.now() - t0) / 1000).toFixed(1) + 's:', err instanceof Error ? err.message : String(err));
}
process.exit(0);
