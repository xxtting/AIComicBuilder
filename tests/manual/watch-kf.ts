const APP = 'http://127.0.0.1:3100';
const UID = '77f5d503c753465bbb4daa6164620d05';
const TASK = 'rpSsuYxyjLnG';
const PROJECT = '6sD1qqMmVIlT';
const EPISODE = 'e6O7FQ8GDOYV';

async function main() {
  const started = Date.now();
  for (;;) {
    const res = await fetch(`${APP}/api/projects/${PROJECT}/tasks?ids=${TASK}`, {
      headers: { 'x-user-id': UID },
    });
    const data = await res.json();
    const task = (data.tasks || [])[0] || {};
    const prog = await fetch(
      `${APP}/api/projects/${PROJECT}/generation-progress?episodeId=${EPISODE}`,
      { headers: { 'x-user-id': UID } },
    );
    const p = await prog.json();
    console.log(
      new Date().toLocaleTimeString('zh-CN'),
      '| task:', task.status,
      '| prompts:', `${p.keyframePrompts?.done}/${p.keyframePrompts?.total}`,
      '| frames:', p.frames?.done,
      '| videos:', p.videos?.done,
      '| elapsed:', `${Math.round((Date.now() - started) / 60000)}min`,
    );
    if (task.status === 'completed' || task.status === 'failed') {
      console.log('FINAL_STATUS=' + task.status);
      console.log('FINAL_RESULT=' + JSON.stringify(task.result ?? task.error));
      return;
    }
    await new Promise((r) => setTimeout(r, 20000));
  }
}

main().catch((e) => {
  console.error('watcher failed:', e.message);
  process.exit(1);
});
