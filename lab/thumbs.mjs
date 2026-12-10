// Thumbnails for the rule picker (src/picker.ts): every rule and scene in the Rules menu, run in the real app (headless,
// on the GPU) for a few seconds and its field saved as public/thumbs/<id>.webp, as the view shows it.
//   node lab/thumbs.mjs ['{"warm":13,"size":176,"only":"","force":false}']
// warm: seconds each runs before its still (13 lets auto-brightness make its last check, at 12 s); only: just the ids containing this; force: redo ones already there.
// Starts its own vite server, like record-app.mjs. My rules and saved scenes live in a browser, so they're skipped,
// as is Collection… (its presets have their own thumbnails, public/vti/thumbs).
import puppeteer from 'puppeteer-core';
import fs from 'fs';
import path from 'path';
import { createServer } from 'vite';

const cfg = { warm: 13, size: 176, only: '', force: false, ...JSON.parse(process.argv[2] ?? '{}') };
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const outDir = path.join(root, 'public', 'thumbs');
fs.mkdirSync(outDir, { recursive: true });
// (as picker.ts names them)
const thumbName = (id) => `${id.replace(/[^\w.-]+/g, '_')}.webp`;

const server = await createServer({ root, logLevel: 'error', server: { port: 0, hmr: false, watch: null } });
await server.listen();
const base = server.resolvedUrls.local[0];
const launch = () => puppeteer.launch({
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome-stable',
  headless: 'new',
  protocolTimeout: 0,
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--disable-vulkan-surface'],
});
let browser = await launch();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  let page;
  // a new tab (a lost GPU device can leave the last one waiting on the GPU for ever); after a failure, a new browser too
  // (once its GPU process is gone, every tab after fails)
  async function newPage(fresh = false) {
    await page?.close().catch(() => {});
    if (fresh) { await browser.close().catch(() => {}); browser = await launch(); }
    page = await browser.newPage();
    // (a viewport, or the headless canvas loses its device at startup)
    await page.setViewport({ width: 1300, height: 950 });
    page.on('pageerror', (e) => console.log('  pageerror:', e.message));
  }
  await newPage();
  const within = (p, s, what) => Promise.race([p, sleep(s * 1000).then(() => { throw new Error(`${what}: no answer in ${s} s`); })]);
  const ready = () => page.waitForFunction(() => typeof window.__rduiStill === 'function', { timeout: 60000 });
  await page.goto(base, { waitUntil: 'load' });
  await ready();
  const ids = (await page.evaluate(() => window.__rduiChoices()))
    .filter((id) => !/^(user|saved):/.test(id) && id !== 'collection' && id.includes(cfg.only));
  console.log(`${ids.length} choices`);
  let done = 0, skipped = 0, failed = 0;
  for (const [i, id] of ids.entries()) {
    const file = path.join(outDir, thumbName(id));
    if (!cfg.force && fs.existsSync(file)) { skipped++; continue; }
    const t0 = Date.now();
    // (twice: the page before going away now and then takes the GPU device of the next with it)
    for (let tries = 1; ; tries++) {
      try {
        // (a fresh page load each: a lost device or a heavy scene doesn't carry over)
        await within(page.goto(`${base}?t=${i}.${tries}#rule=${encodeURIComponent(id)}`, { waitUntil: 'load' }), 60, 'load');
        await ready();
        await sleep(cfg.warm * 1000);
        const url = await within(page.evaluate((size) => window.__rduiStill(size), cfg.size), 30, 'still');
        fs.writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'));
        done++;
        console.log(`${i + 1}/${ids.length} ${id}  ${((Date.now() - t0) / 1000).toFixed(1)} s`);
        break;
      } catch (e) {
        await newPage(true);
        if (tries < 2) continue;
        failed++;
        console.log(`${i + 1}/${ids.length} ${id}  FAILED: ${e.message}`);
        break;
      }
    }
  }
  console.log(`done ${done}, already there ${skipped}, failed ${failed}`);
} finally {
  await browser.close();
  await server.close();
}
