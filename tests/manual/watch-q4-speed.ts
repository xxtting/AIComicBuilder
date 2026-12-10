const APP = 'http://127.0.0.1:3100';
const UID = '77f5d503c753465bbb4daa6164620d05';
const COMFY = 'http://192.168.0.33:8188';

async function jobDurations(): Promise<number[]> {
  try {
    const res = await fetch(`${COMFY}/history`, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return [];
    const d = (await res.json()) as Record<string, any>;
    const out: number[] = [];
    for (const e of Object.values(d)) {
      const st = e.status || {};
      const msgs = st.messages || [];
      let start: number | null = null;
      let end: number | null = null;
      for (const m of msgs) {
        if (!Array.isArray(m) || m.length < 2) continue;
        if (m[0] === 'execution_start') start = m[1].timestamp;
        if (m[0] === 'execution_success' || m[0] === 'execution_error') end = m[1].timestamp;
      }
      const comp = st.completed;
      if (start && (end || comp) && (end || comp) > start) out.push(((end || comp) - start) / 1000);
    }
    return out.sort((a, b) => a - b);
  } catch {
    return [];
  }
}

async function main() {
  const deadline = Date.now() + 30 * 60 * 1000;
  let prev = -1;
  while (Date.now() < deadline) {
    const res = await fetch(`${APP}/api/projects/6sD1qqMmVIlT/generation-progress?episodeId=e6O7FQ8GDOYV`, { headers: { 'x-user-id': UID } });
    const p = await res.json();
    const frames = p.frames?.done ?? 0;
    const durs = await jobDurations();
    console.log(
      new Date().toLocaleTimeString('zh-CN'),
      '| frames:', frames,
      '| 最近渲染耗时(秒):', durs.slice(-5).map((d) => Math.round(d)).join(','),
    );
    if (prev >= 0 && frames > prev + 2) {
      console.log('ADVANCED frames=' + frames);
      console.log('RECENT_DURATIONS=' + durs.slice(-8).map((d) => Math.round(d)).join(','));
      return;
    }
    if (prev < 0) prev = frames;
    await new Promise((r) => setTimeout(r, 30000));
  }
  console.log('TIMEOUT');
}

main().catch((e) => console.error('watch failed', e.message));
