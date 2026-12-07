import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ComfyUIProvider } from '@/lib/ai/providers/comfyui';
import { buildCharacterTurnaroundPrompt } from '@/lib/ai/prompts/character-image';

const repo = '/root/.openclaw/workspace/projects/ai-comic-builder';
const workflow = fs.readFileSync(path.join(repo, 'templates/comfyui/qwen-image-2.1-t2i-gguf-local.json'), 'utf8');
const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-fv-'));

const provider = new ComfyUIProvider({
  baseUrl: 'http://192.168.0.33:8188',
  uploadDir,
  workflow,
  pollIntervalMs: 8000,
  timeoutMs: 30 * 60 * 1000,
});

const prompt = buildCharacterTurnaroundPrompt(
  '红熊猫，赛博朋克霓虹雨夜都市的夜班信使。蓬松的暗红色毛发，圆耳，琥珀色眼睛机敏警觉。'
    + '穿黑色机能风冲锋衣，肩部有发光青色条纹，腰间挂发光信筒，四爪利落。'
    + '整体风格：赛博朋克 3D CG 渲染，低饱和暗沉色调，电影感布光。',
  '墨墨',
);
console.log('提示词长度:', prompt.length);
console.log('调用 generateImage（出品方工作流 + 真实四视图提示词，16:9）...');
const t0 = Date.now();
try {
  const filePath = await provider.generateImage(prompt, { size: '2560x1440', aspectRatio: '16:9', quality: 'hd' });
  console.log('SUCCESS', ((Date.now() - t0) / 1000).toFixed(1) + 's', filePath, fs.statSync(filePath).size, 'bytes');
} catch (err) {
  console.log('FAILED after', ((Date.now() - t0) / 1000).toFixed(1) + 's:', err instanceof Error ? err.message : String(err));
}
process.exit(0);
