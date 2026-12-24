// Dev-only screenshot tour using a headless Chromium browser (Edge or Chrome)
// over the DevTools protocol. No extra npm packages needed (Node 22+).
//   node scripts/shots.mjs <browserExe> [baseUrl] [outDir]
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [exe, base = 'http://localhost:3917', out = '.'] = process.argv.slice(2);
const port = 9333;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = spawn(exe, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${port}`,
  `--user-data-dir=${mkdtempSync(join(tmpdir(), 'cc-shots-'))}`, '--window-size=1400,900', 'about:blank'], { stdio: 'ignore' });

let ws, seq = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});

try {
  let target;
  for (let i = 0; i < 40 && !target; i++) {
    await wait(250);
    target = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())
      .then((l) => l.find((t) => t.type === 'page')).catch(() => null);
  }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
    }
  });
  await send('Page.enable');
  const go = async (url) => { await send('Page.navigate', { url }); await wait(1500); };
  const js = (expression) => send('Runtime.evaluate', { expression, awaitPromise: true });
  const size = (width, height, mobile = false) =>
    send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  const shot = async (name) => {
    await wait(800);
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    const file = join(out, `smoke-${name}.png`);
    writeFileSync(file, Buffer.from(data, 'base64'));
    console.log(file);
  };

  await size(1400, 900);
  await go(`${base}/`);
  await shot('board-anon');
  await go(`${base}/terms.html`);
  await js('window.scrollTo(0, document.body.scrollHeight)');
  await shot('terms-page');
  await go(`${base}/auth/dev?name=Reacher`);
  await shot('terms');
  await js("document.querySelector('#termsCheck').click(); document.querySelector('#termsAccept').click()");
  await wait(800);
  await js("document.querySelector('#profileForm [name=rsi]').value = 'Tester_SC'; document.querySelector('#profileForm button[type=submit]').click()");
  await wait(800);
  await js("document.querySelector('#verifyBox button').click()");
  await shot('profile');
  await js("document.querySelector('#profileDialog [data-close]').click()");
  await shot('board');
  await js("document.querySelector('.card').click()");
  await shot('detail');
  await js("document.querySelector('#detailDialog [data-close]').click(); document.querySelector('#newPostBtn').click()");
  await shot('form');
  await js("document.querySelector('#postDialog [data-close]').click(); document.querySelector('[data-tab=mine]').click()");
  await shot('mine');
  // Admin page (start the server with ADMIN_DISCORD_IDS=dev-reacher to see it)
  if ((await js("!document.querySelector('#adminTab').classList.contains('hidden')"))?.result?.value) {
    await js("document.querySelector('[data-tab=admin]').click()");
    await shot('admin-players');
    await js("document.querySelector('[data-atab=posts]').click()");
    await shot('admin-posts');
  }
  await size(420, 860, true);
  await js("document.querySelector('[data-tab=board]').click()");
  await shot('mobile');
} catch (e) {
  console.error('Tour failed:', e.message);
  process.exitCode = 1;
} finally {
  ws?.close();
  browser.kill();
}
