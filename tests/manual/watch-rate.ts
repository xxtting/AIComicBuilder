const APP = 'http://127.0.0.1:3100';
const UID = '77f5d503c753465bbb4daa6164620d05';

async function main() {
  const stamps: number[] = [];
  let last = -1;
  const deadline = Date.now() + 50 * 60 * 1000;
  for (;;) {
    const res = await fetch(`${APP}/api/projects/6sD1qqMmVIlT/generation-progress?episodeId=e6O7FQ8GDOYV`, {
      headers: { 'x-user-id': UID },
    });
    const p = await res.json();
    const frames = p.frames?.done ?? 0;
    if (frames !== last) {
      stamps.push(Date.now());
      console.log(new Date().toLocaleTimeString('zh-CN'), 'frames:', frames);
      last = frames;
    }
    if (stamps.length >= 4) {
      const gaps = stamps.slice(1).map((s, i) => (s - stamps[i]) / 60000);
      console.log('GAPS_MIN=' + gaps.map((g) => g.toFixed(1)).join(','));
      const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length;
      console.log('AVG_MIN_PER_FRAME=' + avg.toFixed(2));
      console.log('ETA_HOURS=' + ((186 - frames) * avg / 60).toFixed(1));
      return;
    }
    if (Date.now() > deadline) { console.log('TIMEOUT frames=' + last); return; }
    await new Promise((r) => setTimeout(r, 20000));
  }
}

main().catch((e) => console.error('watch failed', e.message));
