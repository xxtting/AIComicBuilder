import fs from 'node:fs';
import { convertUItoAPI, isUIGraph } from '@/lib/ai/providers/comfyui-graph';

const template = fs.readFileSync('templates/comfyui/qwen-image-2.1-t2i-gguf.json', 'utf8');
const parsed = JSON.parse(template);
console.log('isUIGraph:', isUIGraph(parsed));

const oiRes = await fetch('http://192.168.0.33:8188/object_info');
const inputTypes = await oiRes.json();
const api = convertUItoAPI(parsed, inputTypes);
fs.writeFileSync('/tmp/qwen_ui.api.json', JSON.stringify(api, null, 2));
console.log('节点数:', Object.keys(api).length);
for (const [id, n] of Object.entries(api)) {
  console.log(' ', id, n.class_type, JSON.stringify(n.inputs).slice(0, 150));
}

console.log('--- 提交校验 ---');
const res = await fetch('http://192.168.0.33:8188/prompt', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ prompt: api, client_id: 'acb-qwenui-check' }),
});
const txt = await res.text();
if (res.ok) { console.log('接受! prompt_id=', JSON.parse(txt).prompt_id); }
else {
  const j = JSON.parse(txt);
  console.log('错误:', j.error?.message, '|', j.error?.details);
  for (const [nid, info] of Object.entries(j.node_errors ?? {})) {
    for (const e of info.errors ?? []) console.log('  node', nid, e.type, ':', String(e.details).slice(0, 160));
  }
}
