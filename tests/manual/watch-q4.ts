import { DatabaseSync } from 'node:sqlite';

const DB = '/root/.openclaw/workspace/projects/ai-comic-builder/data/aicomic.db';
const COMFY = 'http://192.168.0.33:8188';
const Q4 = 'qwen-image-2.1-turbo-Q4_K_M.gguf';
const Q8 = 'qwen-image-2.1-turbo-Q8_0.gguf';

async function hasQ4(): Promise<boolean> {
  try {
    const res = await fetch(`${COMFY}/models/unet_gguf`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return false;
    const list = (await res.json()) as string[];
    return list.includes(Q4);
  } catch {
    return false;
  }
}

function switchWorkflow(): number {
  const db = new DatabaseSync(DB);
  const rows = db.prepare('select user_id, payload from user_model_settings').all();
  let changed = 0;
  for (const row of rows) {
    const state = JSON.parse(row.payload);
    for (const p of state.providers ?? []) {
      if (p.protocol !== 'comfyui' || typeof p.workflow !== 'string') continue;
      if (!p.workflow.includes(Q8)) continue;
      p.workflow = p.workflow.split(Q8).join(Q4);
      changed++;
    }
    if (changed > 0) {
      db.prepare('update user_model_settings set payload = ?, updated_at = ? where user_id = ?')
        .run(JSON.stringify(state), Date.now(), row.user_id);
    }
  }
  db.close();
  return changed;
}

async function main() {
  const deadline = Date.now() + 3 * 60 * 60 * 1000;
  while (Date.now() < deadline) {
    if (await hasQ4()) {
      console.log(new Date().toLocaleTimeString('zh-CN'), '检测到', Q4, '-> 切换工作流');
      const changed = switchWorkflow();
      console.log('已更新供应商数:', changed);
      if (changed > 0) {
        console.log('SWITCHED_OK');
        return;
      }
    }
    await new Promise((r) => setTimeout(r, 60000));
  }
  console.log('TIMEOUT_NO_Q4');
}

main().catch((e) => console.error('watcher failed:', e.message));
