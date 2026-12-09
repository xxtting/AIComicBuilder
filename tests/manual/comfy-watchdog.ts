import { DatabaseSync } from 'node:sqlite';

const DB = '/root/.openclaw/workspace/projects/ai-comic-builder/data/aicomic.db';
const PRIMARY = 'http://192.168.0.33:8188';

async function reachable(url: string): Promise<boolean> {
  try {
    const res = await fetch(url + '/system_stats', { signal: AbortSignal.timeout(6000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function scanLan(): Promise<string | null> {
  const targets: string[] = [];
  for (let i = 1; i < 255; i++) targets.push(`http://192.168.0.${i}:8188`);
  const found: string[] = [];
  for (let i = 0; i < targets.length; i += 32) {
    const slice = targets.slice(i, i + 32);
    const results = await Promise.all(slice.map((t) => reachable(t)));
    slice.forEach((t, idx) => { if (results[idx]) found.push(t); });
  }
  return found.length === 1 ? found[0] : null;
}

function resumeQueue() {
  const db = new DatabaseSync(DB);
  const r = db
    .prepare("update tasks set scheduled_at = null where status = 'pending' and scheduled_at is not null")
    .run();
  console.log('队列已恢复:', r.changes, '个任务');
  db.close();
}

function repointBaseUrl(url: string) {
  const db = new DatabaseSync(DB);
  const rows = db.prepare('select user_id, payload from user_model_settings').all();
  for (const row of rows) {
    const state = JSON.parse(row.payload);
    let changed = false;
    for (const p of state.providers ?? []) {
      if (p.protocol === 'comfyui' && p.baseUrl && p.baseUrl.includes('192.168.0.33')) {
        p.baseUrl = url.replace(/\/+$/, '');
        changed = true;
      }
    }
    if (changed) {
      db.prepare('update user_model_settings set payload = ?, updated_at = ? where user_id = ?')
        .run(JSON.stringify(state), Date.now(), row.user_id);
      console.log('已把 ComfyUI 地址改指向', url);
    }
  }
  db.close();
}

async function main() {
  let ticks = 0;
  // Only resume after an offline -> online transition. While ComfyUI never
  // went down, a manual pause must stay in place.
  let sawOffline = false;
  for (;;) {
    ticks++;
    if (await reachable(PRIMARY)) {
      if (sawOffline) {
        console.log(new Date().toLocaleTimeString('zh-CN'), 'ComfyUI 恢复 -> 恢复队列');
        resumeQueue();
        return;
      }
      console.log(new Date().toLocaleTimeString('zh-CN'), 'ComfyUI 在线（等待离线->上线切换）');
    } else {
      sawOffline = true;
      console.log(new Date().toLocaleTimeString('zh-CN'), 'ComfyUI 离线');
      if (ticks % 4 === 0) {
        const found = await scanLan();
        if (found) {
          console.log('在局域网找到 ComfyUI:', found);
          repointBaseUrl(found);
        }
      }
    }
    await new Promise((r) => setTimeout(r, 30000));
  }
}

main().catch((e) => console.error('watchdog error:', e.message));
