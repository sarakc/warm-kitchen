// Renders Warm Kitchen's icons from its favicon SVG, the one drawing of the icon: `node scripts/make-icons.mjs`.
// The SVG is the browser-tab icon itself: a tile (the element with id="tile") with the marks on it.
// Every PNG below is a headless Chrome screenshot of it. "tab" sizes keep the tile's round corners
// (transparent outside them); "home" sizes drop the tile and fill the whole square with its colour,
// because home screens round the corners themselves, and draw the marks at `scale` of the square.
// Maskable icons must keep the marks inside the central 80% circle; the script checks that.
// Chrome is started with a throwaway profile under tmp/ (removed afterwards) and driven over the
// DevTools protocol, so the window's minimum size doesn't matter.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

/* ---- What to make. Paths are relative to the repo. ---- */
const SETS = [
  { svg: 'icons/favicon.svg', icons: [
    { file: 'icons/favicon-32.png', size: 32 },
    { file: 'icons/apple-touch-icon.png', size: 180, home: true, scale: 0.9 },
    { file: 'icons/icon-192.png', size: 192, home: true, scale: 0.9 },
    { file: 'icons/icon-512.png', size: 512, home: true, scale: 0.9 },
    { file: 'icons/icon-maskable-512.png', size: 512, home: true, scale: 0.72, maskable: true },
  ] },
];

/** A DevTools connection: `send(method, params, sessionId)`. */
function devtools(url) {
  const ws = new WebSocket(url);
  let next = 0;
  const pending = new Map();
  ws.addEventListener('message', ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id === undefined) return;
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`)); else p.resolve(msg.result);
  });
  const opened = new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  return {
    opened,
    send: (method, params = {}, sessionId) => new Promise((res, rej) => {
      const id = ++next;
      pending.set(id, { resolve: res, reject: rej, method });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    }),
    close: () => ws.close(),
  };
}

/** The page that draws one icon: the SVG inline, either as the tile or on a full square. */
function pageFor(svg, { home, scale = 1 }) {
  const tile = svg.match(/<rect[^>]*id="tile"[^>]*>/);
  if (!tile) throw new Error('the SVG has no <rect id="tile">');
  const fill = tile[0].match(/fill="([^"]+)"/)[1];
  return `<!doctype html><style>
    html, body { margin: 0; width: 100vw; height: 100vh; overflow: hidden; background: ${home ? fill : 'transparent'}; }
    body { display: grid; place-items: center; }
    svg { display: block; width: ${scale * 100}vw; height: ${scale * 100}vh; overflow: visible; }
    ${home ? '#tile { display: none; }' : ''}
  </style>${svg}`;
}

/** An .ico holding the given PNGs (each entry stores its PNG as is). */
function ico(pngs) {
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let offset = head.length;
  pngs.forEach(({ size, bytes }, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(size >= 256 ? 0 : size, e); head.writeUInt8(size >= 256 ? 0 : size, e + 1);
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(bytes.length, e + 8); head.writeUInt32LE(offset, e + 12);
    offset += bytes.length;
  });
  return Buffer.concat([head, ...pngs.map((p) => p.bytes)]);
}

function write(file, bytes) {
  const target = resolve(repo, file);
  if (!target.startsWith(repo + sep)) throw new Error(`refusing to write ${target}`);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
}

mkdirSync(join(repo, 'tmp'), { recursive: true });
const profile = mkdtempSync(join(repo, 'tmp', 'icon-chrome-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
let cdp;
try {
  const portFile = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100);
  const [port, path] = readFileSync(portFile, 'utf8').trim().split('\n');
  cdp = devtools(`ws://127.0.0.1:${port}${path}`);
  await cdp.opened;
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => cdp.send(method, params, sessionId);
  await send('Page.enable');
  await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
  const { frameTree } = await send('Page.getFrameTree');

  for (const set of SETS) {
    const svg = readFileSync(join(repo, set.svg), 'utf8').replace(/<\?xml[^>]*>/, '');
    const shot = async (size, opts) => {
      await send('Emulation.setDeviceMetricsOverride', { width: size, height: size, deviceScaleFactor: 1, mobile: false });
      await send('Page.setDocumentContent', { frameId: frameTree.frame.id, html: pageFor(svg, opts) });
      await sleep(50);
      if (opts.maskable) {
        // Every corner of the marks' box must sit inside the central 80% circle.
        const { result } = await send('Runtime.evaluate', { returnByValue: true, expression: `(() => {
          const r = [...document.querySelectorAll('svg > :not(#tile):not(defs)')].map((el) => el.getBoundingClientRect());
          return { l: Math.min(...r.map((b) => b.left)), t: Math.min(...r.map((b) => b.top)),
                   r: Math.max(...r.map((b) => b.right)), b: Math.max(...r.map((b) => b.bottom)) }; })()` });
        const b = result.value; const mid = size / 2;
        const ok = [[b.l, b.t], [b.r, b.t], [b.l, b.b], [b.r, b.b]].every(([x, y]) => Math.hypot(x - mid, y - mid) <= size * 0.4 + 0.5);
        if (!ok) throw new Error(`${set.svg} at ${size} (maskable): the marks leave the central 80% circle`);
      }
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      return Buffer.from(data, 'base64');
    };
    for (const icon of set.icons) {
      if (icon.ico) {
        const pngs = [];
        for (const size of icon.ico) pngs.push({ size, bytes: await shot(size, {}) });
        write(icon.file, ico(pngs));
        console.log(`${icon.file}: ${icon.ico.join(' + ')} px`);
      } else {
        write(icon.file, await shot(icon.size, icon));
        console.log(`${icon.file}: ${icon.size} px${icon.home ? `, home (marks at ${Math.round((icon.scale ?? 1) * 100)}%)` : ''}${icon.maskable ? ', maskable' : ''}`);
      }
    }
  }
  await cdp.send('Browser.close').catch(() => {});
} finally {
  cdp?.close();
  if (chrome.exitCode === null) {
    const exited = new Promise((res) => chrome.once('exit', res));
    chrome.kill();
    await Promise.race([exited, sleep(5000)]);
  }
  rmSync(profile, { recursive: true, force: true });
}
