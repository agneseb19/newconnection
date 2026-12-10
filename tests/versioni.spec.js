/* Versionamento dei file (cache): sulle 5 pagine, servite da un server locale,
   ogni file del sito viene richiesto con ?v= e risponde, il font non viene
   scaricato due volte, i modelli 3D si caricano con la loro versione. */
const { test, expect } = require('@playwright/test');
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PAGES = ['index.html', 'servizi.html', 'assistenza.html', 'contatti.html', 'crediti-3d.html'];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.glb': 'model/gltf-binary', '.wasm': 'application/wasm' };
// caricati per cartella da Three.js/Draco: non possono avere ?v= (si aggiornano cambiando cartella)
const SENZA_VERSIONE = /^\/js\/vendor\/(addons|draco)\//;

let server, BASE;
test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const file = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port + '/';
});
test.afterAll(() => server && server.close());

for (const pg of PAGES) {
  test(`${pg}: tutti i file del sito hanno ?v= e rispondono`, async ({ page }) => {
    const requested = [], failed = [], errors = [];
    page.on('request', (r) => { if (r.url().startsWith(BASE)) requested.push(new URL(r.url())); });
    page.on('response', (r) => { if (r.url().startsWith(BASE) && r.status() >= 400) failed.push(r.status() + ' ' + r.url()); });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(BASE + pg, { waitUntil: 'load' });
    await page.waitForTimeout(1500);

    const assets = requested.filter((u) => !/\.html?$/.test(u.pathname) && u.pathname !== '/');
    const unversioned = assets.filter((u) => !SENZA_VERSIONE.test(u.pathname) && !/^[0-9a-f]{10}$/.test(u.searchParams.get('v') || ''));
    expect(unversioned.map((u) => u.pathname), 'file senza versione').toEqual([]);
    expect(failed, 'file non trovati').toEqual([]);
    expect(errors, 'errori JavaScript').toEqual([]);

    const fonts = requested.filter((u) => /outfit-latin-wght-normal\.woff2$/.test(u.pathname));
    expect(fonts.length, 'font scaricato una volta sola').toBeLessThanOrEqual(1);
  });
}

test('i modelli 3D si caricano con la loro versione', async ({ page }) => {
  const glb = [];
  page.on('response', (r) => { if (/\/assets\/models\//.test(r.url())) glb.push(r.status() + ' ' + new URL(r.url()).pathname + new URL(r.url()).search); });
  await page.goto(BASE + 'servizi.html', { waitUntil: 'load' });
  test.skip(!(await page.evaluate(() => { try { return !!document.createElement('canvas').getContext('webgl2'); } catch (e) { return false; } })), 'browser senza WebGL');
  await page.locator('#explorer').scrollIntoViewIfNeeded();
  await expect.poll(() => glb.length, { timeout: 20000 }).toBeGreaterThan(0);
  for (const g of glb) expect(g).toMatch(/^200 \/assets\/models\/[\w-]+\.glb\?v=[0-9a-f]{10}$/);
});
