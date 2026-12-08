import fs from "node:fs";

const APP = 'http://127.0.0.1:3100';
const UID = fs.readFileSync('/tmp/uid.txt', 'utf8').trim();
const PID = fs.readFileSync('/tmp/testpid.txt', 'utf8').trim();
const modelConfig = JSON.parse(fs.readFileSync('/tmp/modelcfg.json', 'utf8'));
const text = fs.readFileSync('/tmp/long_script.txt', 'utf8');

async function main() {
  console.log('项目', PID, '| 文本长度', text.length, '字符');
  const t0 = Date.now();
  const res = await fetch(`${APP}/api/projects/${PID}/import/characters`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-user-id': UID },
    body: JSON.stringify({ text, modelConfig }),
  });
  const body = await res.text();
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log('HTTP', res.status, `${secs}s`);
  console.log('响应:', body.slice(0, 600));
}

main().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
