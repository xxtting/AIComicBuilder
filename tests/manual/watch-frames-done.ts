const APP = 'http://127.0.0.1:3100';
const UID = '77f5d503c753465bbb4daa6164620d05';

async function main() {
  const deadline = Date.now() + 4 * 60 * 60 * 1000;
  let last = -1;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${APP}/api/projects/6sD1qqMmVIlT/generation-progress?episodeId=e6O7FQ8GDOYV`, { headers: { 'x-user-id': UID } });
      const p = await res.json();
      const f = p.frames?.done ?? 0;
      const v = p.videos?.done ?? 0;
      if (f !== last) {
        console.log(new Date().toLocaleTimeString('zh-CN'), 'frames:', f + '/' + p.frames?.total, 'videos:', v + '/' + p.videos?.total);
        last = f;
      }
      if (f >= (p.frames?.total ?? 186)) {
        console.log('FRAMES_DONE videos=' + v);
        return;
      }
    } catch (e) {
      console.log('poll failed', String(e).slice(0, 80));
    }
    await new Promise((r) => setTimeout(r, 60000));
  }
  console.log('TIMEOUT frames=' + last);
}

main().catch((e) => console.error('watch failed', e.message));
