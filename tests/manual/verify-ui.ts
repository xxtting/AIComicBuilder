import { spawn } from 'node:child_process';
import fs from 'node:fs';
import Database from 'better-sqlite3';

const CHROME = '/root/.cache/ms-playwright/chromium-1223/chrome-linux64/chrome';
const PORT = 9366;
const APP = 'http://127.0.0.1:3100';

const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
  `--remote-debugging-port=${PORT}`, '--window-size=1440,1100',
  '--user-data-dir=/tmp/cdp-self', 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let wsUrl = null;
for (let i = 0; i < 40 && !wsUrl; i++) {
  try {
    const list = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as Array<{
      type: string;
      webSocketDebuggerUrl?: string;
    }>;
    const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (page) wsUrl = page.webSocketDebuggerUrl;
  } catch {}
  if (!wsUrl) await sleep(250);
}

const ws = new WebSocket(wsUrl);
let id = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
  }
});
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
const send = (method: string, params: Record<string, unknown> = {}) => {
  const msgId = ++id;
  return new Promise((resolve, reject) => {
    pending.set(msgId, { resolve, reject });
    ws.send(JSON.stringify({ id: msgId, method, params }));
  });
};
const evaluate = async (expression: string) => {
  const r = (await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  })) as { result?: { value?: unknown } };
  return r.result?.value;
};

await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });

// 1) 先访问一次，拿到这个浏览器自己的 uid
await send('Page.navigate', { url: APP + '/zh' });
await sleep(5000);
const uid = (await evaluate(
  "localStorage.getItem('ai_comic_uid') || document.cookie.match(/ai_comic_uid=([^;]+)/)?.[1] || ''",
)) as string;
console.log('browser uid:', uid);

// 2) 按这个 uid 建项目 + 种角色
const H = { 'Content-Type': 'application/json', 'x-user-id': uid };
const pRes = await fetch(APP + '/api/projects', { method: 'POST', headers: H, body: JSON.stringify({ title: 'ComfyUI 四视图验证' }) });
const project = await pRes.json();
console.log('project:', project.id);

const db = new Database('data/aicomic.db');
db.prepare('insert or replace into characters (id, project_id, name, description, visual_hint, reference_image, reference_image_history, scope, performance_style, height_cm, body_type, is_stale) values (?,?,?,?,?,?,?,?,?,?,?,?)')
  .run('ch_momo_ui', project.id, '墨墨',
    '红熊猫，赛博朋克霓虹雨夜都市的夜班信使。蓬松的暗红色毛发，圆耳，琥珀色眼睛机敏警觉。'
      + '穿黑色机能风冲锋衣，肩部有发光青色条纹，腰间挂发光信筒，四爪利落。'
      + '整体风格：赛博朋克 3D CG 渲染，低饱和暗沉色调，电影感布光。',
    '', null, '[]', 'main', '', 0, 'average', 0);
db.close();

console.log('触发四视图生成...');
const t0 = Date.now();
const gen = await fetch(APP + '/api/projects/' + project.id + '/generate', { method: 'POST', headers: H, body: JSON.stringify({ action: 'batch_character_image' }) });
console.log('->', gen.status, ((Date.now() - t0) / 1000).toFixed(1) + 's', (await gen.text()).slice(0, 240));

// 3) 打开角色页截图
await send('Page.navigate', { url: APP + '/zh/project/' + project.id + '/characters' });
await sleep(8000);
const probe = await evaluate("JSON.stringify({ text: document.body.innerText.slice(0,120), imgs: document.querySelectorAll('img').length })");
console.log('probe:', probe);
const shot = (await send('Page.captureScreenshot', {
  format: 'png',
  captureBeyondViewport: true,
})) as { data: string };
fs.writeFileSync('/tmp/chars_final.png', Buffer.from(shot.data, 'base64'));
console.log('saved /tmp/chars_final.png');
console.log('PROJECT=' + project.id);
ws.close();
chrome.kill();
process.exit(0);
