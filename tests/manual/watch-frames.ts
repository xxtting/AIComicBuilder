const APP = 'http://127.0.0.1:3100';
const UID = '77f5d503c753465bbb4daa6164620d05';
const BASELINE = 3;

async function main() {
  const deadline = Date.now() + 25 * 60 * 1000;
  let last = BASELINE;
  for (;;) {
    const res = await fetch(`${APP}/api/projects/6sD1qqMmVIlT/generation-progress?episodeId=e6O7FQ8GDOYV`, {
      headers: { 'x-user-id': UID },
    });
    const p = await res.json();
    const frames = p.frames?.done ?? 0;
    const ts = new Date().toLocaleTimeString('zh-CN');
    console.log(ts, '| frames:', frames + '/' + p.frames?.total);
    if (frames > BASELINE) {
      console.log('NEW_FRAME_AT=' + ts + ' frames=' + frames);
      return;
    }
    if (Date.now() > deadline) {
      console.log('NO_PROGRESS_25MIN frames=' + frames);
      return;
    }
    await new Promise((r) => setTimeout(r, 20000));
  }
}

main().catch((e) => console.error('watch failed', e.message));
