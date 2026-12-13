// Headless browser check via Chrome DevTools Protocol: load page, run actions, capture errors + screenshot.
// usage: node scripts/check_page.mjs <url> <out.png> [waitMs] [jsToRunAfterLoad]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const [url, out, waitMs = '8000', action = ''] = process.argv.slice(2);
const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp-'));
const proc = spawn(chrome, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9333', `--user-data-dir=${profile}`, '--window-size=1600,1150', 'about:blank']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target;
for (let i = 0; i < 50 && !target; i++) { await sleep(200); try { target = (await (await fetch('http://127.0.0.1:9333/json')).json()).find((t) => t.type === 'page'); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pending = new Map();
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
  if (d.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(d.params.type)) console.log('console.' + d.params.type, d.params.args.map((a) => a.value ?? a.description).join(' '));
  if (d.method === 'Runtime.exceptionThrown') console.log('EXCEPTION', d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text);
};
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evaluate = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1150, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url });
await sleep(+waitMs);
if (action) { await evaluate(action); await sleep(+waitMs); }
console.log('status:', await evaluate(`document.getElementById('status').textContent`));
console.log('title:', await evaluate(`document.getElementById('mapTitle').textContent`));
console.log('kpis:', await evaluate(`[...document.querySelectorAll('.kpi')].map(k=>k.innerText.replace(/\\n/g,' ')).join(' | ')`));
console.log('seat-line d length:', await evaluate(`document.querySelector('.seat-line').getAttribute('d')?.length`));
const clip = process.env.CLIP ? JSON.parse(process.env.CLIP) : undefined;
console.log('err-check:', await evaluate("document.getElementById('status').className"));
const shot = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 2 } } : {}) });
fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
ws.close(); proc.kill();
