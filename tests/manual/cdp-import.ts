import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = '/root/.cache/ms-playwright/chromium-1223/chrome-linux64/chrome';
const PORT = 9393;
const TARGET = process.argv[2];
const OUT = process.argv[3];
const UID = process.argv[4];

const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
  `--remote-debugging-port=${PORT}`, '--window-size=1440,1200',
  '--user-data-dir=/tmp/cdp-import', 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let wsUrl = null;
for (let i = 0; i < 40 && !wsUrl; i++) {
  try {
    const list = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as Array<{ type: string; webSocketDebuggerUrl?: string }>;
    const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (page) wsUrl = page.webSocketDebuggerUrl;
  } catch {}
  if (!wsUrl) await sleep(250);
}

const ws = new WebSocket(wsUrl as string);
let id = 0;
const pending = new Map();
const errors: string[] = [];
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data as string) as { id?: number; method?: string; params?: any };
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id)!;
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
    return;
  }
  if (msg.method === 'Runtime.consoleAPICalled' && (msg.params?.type === 'error' || msg.params?.type === 'warning')) {
    errors.push('[' + msg.params.type + '] ' + (msg.params.args ?? []).map((a: any) => String(a.value ?? a.description ?? '')).join(' ').slice(0, 400));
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
const evaluate = async (expr: string) => {
  const res = (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })) as { result?: { value?: unknown } };
  return res.result?.value;
};

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1200, deviceScaleFactor: 1, mobile: false });

// 先打开站点并写入 uid，再进目标页
await send('Page.navigate', { url: 'http://127.0.0.1:3100/zh' });
await sleep(4000);
await evaluate(`localStorage.setItem('ai_comic_uid', ${JSON.stringify(UID)})`);
// The cookie wins (FingerprintProvider syncs cookie -> localStorage), so set it too.
await send('Network.enable');
await send('Network.setCookie', {
  name: 'ai_comic_uid',
  value: UID,
  domain: '127.0.0.1',
  path: '/',
});
console.log('uid set');

await send('Page.navigate', { url: TARGET });
await sleep(9000);

const info = await evaluate(`(() => {
  const rows = document.querySelectorAll('div.flex.items-start.gap-2').length;
  return { logRows: rows, title: document.title };
})()`);
console.log('page info:', JSON.stringify(info));

console.log('--- console error/warning ---');
console.log(errors.length ? errors.join('\n---\n') : '(无)');
const shot = (await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })) as { data: string };
fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
console.log('saved', OUT);
ws.close();
chrome.kill();
process.exit(0);
