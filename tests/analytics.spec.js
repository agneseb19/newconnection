// @ts-check
/* Test di Google Analytics 4 + Consent Mode v2 (base) con iubenda.
   Avvio: npx playwright test tests/analytics.spec.js --project=chromium --reporter=list

   - Il sito viene servito da un piccolo server locale avviato qui dentro.
   - Le richieste verso google-analytics.com sono intercettate e NON arrivano a Google:
     i test non sporcano i dati della proprietà.
   - Il banner iubenda è quello vero, con la configurazione pubblicata (nessuna simulazione):
     il consenso si dà e si revoca cliccando il banner e il pannello preferenze.
   - Analytics si attiva solo su newconnectionstore.it: qui (127.0.0.1) lo sblocca
     window.__ncAnalyticsTest, impostato dai test. */
const { test, expect } = require('@playwright/test');
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const GA_ID = 'G-QJP8MDH4NF';
const PAGES = ['index.html', 'servizi.html', 'assistenza.html', 'contatti.html', 'crediti-3d.html'];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.glb': 'model/gltf-binary', '.json': 'application/json' };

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

test.use({ locale: 'it-IT' });
// banner e mappa arrivano da server esterni: un solo nuovo tentativo se la rete è lenta (segnalato come "flaky")
test.describe.configure({ retries: 1 });
// Facoltativo: PW_CHROMIUM=/percorso/di/Chrome per usare un Chromium già installato
test.use({
  launchOptions: [async ({ browserName }, use) => {
    await use(browserName === 'chromium' && process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  }, { scope: 'worker' }]
});

/* ---------- strumenti ---------- */
function parseHits(url, body) {
  const base = Object.fromEntries(new URL(url).searchParams);
  const lines = (body || '').split('\n').filter(Boolean);
  if (!lines.length) return [base];
  return lines.map((l) => ({ ...base, ...Object.fromEntries(new URLSearchParams(l)) }));
}

/** Intercetta le richieste ad Analytics (non arrivano a Google). */
async function spy(page, { testHost = true } = {}) {
  const s = { hits: [], raw: [], gtag: [], gtm: [], errors: [] };
  if (testHost) await page.addInitScript(() => { window.__ncAnalyticsTest = true; });
  await page.route(/google-analytics\.com|analytics\.google\.com|doubleclick\.net/, async (route) => {
    const r = route.request();
    s.raw.push(r.url() + '\n' + (r.postData() || ''));
    s.hits.push(...parseHits(r.url(), r.postData()));
    await route.fulfill({ status: 204, body: '' });
  });
  page.on('request', (r) => {
    if (/googletagmanager\.com\/gtag\/js/.test(r.url())) s.gtag.push(r.url());
    if (/googletagmanager\.com\/gtm\.js/.test(r.url())) s.gtm.push(r.url());
  });
  // ignorati (terze parti, presenti anche senza Analytics): avviso di WebKit sull'iframe di
  // Google Maps e moduli della mappa non caricati quando la rete è lenta
  page.on('pageerror', (e) => { if (!/Permission policy 'Fullscreen'|Could not load "/.test(e.message + (e.stack || ''))) s.errors.push(e.message); });
  return s;
}
const events = (s, name) => s.hits.filter((h) => h.en === name);
const gaCookies = async (ctx) => (await ctx.cookies()).filter((c) => /^_ga/.test(c.name)).map((c) => c.name);

async function open(page, file) {
  await page.goto(BASE + file, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window._iub && window._iub.cs && window._iub.cs.api, null, { timeout: 15000 });
}
async function accept(page) { await page.locator('.iubenda-cs-accept-btn').click(); }
async function reject(page) { await page.locator('.iubenda-cs-reject-btn').click(); }
/** Blocca la navigazione dei link (WhatsApp, telefono…) dopo che Analytics ha registrato il clic. */
async function stayOnPage(page) {
  await page.addInitScript(() => {
    window.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('a')) e.preventDefault(); });
    window.open = () => null;
  });
}
async function waitEvent(s, name, match, timeout = 15000) {
  await expect.poll(() => events(s, name).filter(match).length, { timeout }).toBeGreaterThan(0);
  return events(s, name).filter(match);
}

/* ============ 1. Nessun invio prima del consenso / dopo il rifiuto ============ */

test('prima del consenso: nessuna richiesta a Google, consenso di default negato (tutte le pagine)', async ({ page, context }) => {
  const s = await spy(page);
  for (const f of PAGES) {
    await open(page, f);
    await expect(page.locator('#iubenda-cs-banner')).toBeVisible();
    await page.waitForTimeout(1500);
    const dl = await page.evaluate(() => window.dataLayer.map((a) => Array.from(a)));
    expect(dl[0]).toEqual(['consent', 'default', { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' }]);
    expect(await page.locator('script[src*="googletagmanager.com"]').count()).toBe(0);
  }
  expect(s.gtag).toHaveLength(0);
  expect(s.hits).toHaveLength(0);
  expect(await gaCookies(context)).toEqual([]);
  expect(s.errors).toEqual([]);
});

test('rifiuto: nessuna richiesta né cookie, anche cambiando pagina e cliccando i contatti', async ({ page, context }) => {
  await stayOnPage(page);
  const s = await spy(page);
  await open(page, 'index.html');
  await page.locator('.teardown a[href*="wa.me"]').click();          // clic prima della scelta
  await reject(page);
  await page.waitForTimeout(1500);
  await page.locator('.teardown a[href*="wa.me"]').click();
  for (const f of PAGES) { await open(page, f); await page.waitForTimeout(800); }
  await page.waitForTimeout(2000);
  expect(s.gtag).toHaveLength(0);
  expect(s.hits).toHaveLength(0);
  expect(await gaCookies(context)).toEqual([]);
});

test('configurazione reale di iubenda: il banner chiede la Misurazione e Google Analytics è nella finalità 4', async ({ page }) => {
  await spy(page);
  await open(page, 'index.html');
  const conf = await page.evaluate(() => ({ purposes: window._iub.csPurposes, vendors: window.cmp_iub_vendors_purposes, gcm: window._iub.googleConsentModeV2 }));
  expect(conf.purposes).toEqual(expect.arrayContaining([1, 3, 4]));
  expect(conf.vendors['2110']).toMatch(/^4/);                          // 2110 = Google Analytics
  expect(conf.gcm).toBe(true);
  await expect(page.locator('#iubenda-cs-banner')).toContainText(/misurazione/i);
});

test('fuori dal dominio vero (anteprime, GitHub Pages): anche accettando, Analytics resta spento', async ({ page, context }) => {
  const s = await spy(page, { testHost: false });
  await open(page, 'index.html');
  await accept(page);
  await page.waitForTimeout(3000);
  expect(s.gtag).toHaveLength(0);
  expect(s.hits).toHaveLength(0);
  expect(await gaCookies(context)).toEqual([]);
});

/* ============ 2. Consenso: caricamento unico, page_view, nessun duplicato ============ */

test('accetta: gtag.js una sola volta, un page_view per pagina, consenso G101, niente segnali pubblicitari', async ({ page, context }) => {
  test.setTimeout(90000);                                              // apre 5 pagine: sui server lenti serve tempo
  await stayOnPage(page);
  const s = await spy(page);
  await open(page, 'index.html');
  await page.locator('.teardown a[href*="wa.me"]').click();          // prima del consenso: non deve arrivare
  await accept(page);
  await waitEvent(s, 'page_view', () => true);
  expect(s.gtag).toEqual(['https://www.googletagmanager.com/gtag/js?id=' + GA_ID]);
  expect(s.gtm).toHaveLength(0);

  for (const f of PAGES.slice(1)) {                                    // visitatore che ha già accettato
    await open(page, f);
    await waitEvent(s, 'page_view', (h) => h.dl.endsWith('/' + f));
    expect(await page.locator('script[src*="googletagmanager.com/gtag/js"]').count()).toBe(1);
  }
  await page.waitForTimeout(3000);
  for (const f of PAGES) expect(events(s, 'page_view').filter((h) => new URL(h.dl).pathname === '/' + f)).toHaveLength(1);
  expect(s.gtag).toHaveLength(PAGES.length);                           // uno per pagina caricata
  for (const h of s.hits) {
    expect(h.tid).toBe(GA_ID);
    expect(h.gcs).toBe('G101');                                         // analytics sì, pubblicità no
    expect(h.npa).toBe('1');
  }
  expect(events(s, 'contact_click')).toHaveLength(0);
  expect(await gaCookies(context)).toEqual(expect.arrayContaining(['_ga', '_ga_QJP8MDH4NF']));
  expect(s.errors).toEqual([]);
});

/* ============ 3. Eventi personalizzati ============ */

test.describe('eventi (consenso dato)', () => {
  test.beforeEach(async ({ page }) => { test.setTimeout(90000); await stayOnPage(page); });

  async function ready(page, s, file) {
    await open(page, file);
    if (await page.locator('.iubenda-cs-accept-btn').isVisible().catch(() => false)) await accept(page);
    await waitEvent(s, 'page_view', (h) => h.dl.includes(file));
  }
  /** clicca e verifica che arrivi esattamente UN evento con quei parametri */
  async function clickExpect(page, s, selector, name, params, { dispatch = false } = {}) {
    const before = events(s, name).length;
    if (dispatch) await page.locator(selector).first().dispatchEvent('click');
    else {
      await page.locator(selector).first().scrollIntoViewIfNeeded();
      await page.locator(selector).first().click();
    }
    const match = (h) => Object.entries(params).every(([k, v]) => (v instanceof RegExp ? v.test(h['ep.' + k] || '') : h['ep.' + k] === v));
    await expect.poll(() => events(s, name).slice(before).filter(match).length, { timeout: 15000 }).toBe(1);
    return events(s, name).slice(before);
  }

  test('home: WhatsApp, telefono, email, indicazioni, promo, CTA, recensioni, social', async ({ page }) => {
    const s = await spy(page);
    await ready(page, s, 'index.html');
    // prima i pulsanti dell'hero: scorrendo, l'animazione GSAP li nasconde
    await clickExpect(page, s, '.teardown a[href="assistenza.html#richiesta"]', 'cta_click', { cta_type: 'repair_request', cta_location: 'hero' });
    await clickExpect(page, s, 'header .cta-pill >> visible=true', 'cta_click', { cta_type: 'repair_request', cta_location: 'header' });
    await clickExpect(page, s, '.teardown a[href*="wa.me"]', 'contact_click', { contact_method: 'whatsapp', cta_location: 'hero', cta_type: 'contact', cta_text: 'WhatsApp' });
    await clickExpect(page, s, '.infobar a[href^="tel:"]', 'contact_click', { contact_method: 'phone', cta_location: 'infobar', cta_text: 'Telefono' });
    await clickExpect(page, s, '.infobar a[href*="google.com/maps"]', 'contact_click', { contact_method: 'directions', cta_location: 'infobar' });
    await clickExpect(page, s, '#visita a[href*="maps/dir"]', 'contact_click', { contact_method: 'directions', cta_location: 'visita', cta_text: 'Indicazioni' });
    await clickExpect(page, s, '.promo a[href*="wa.me"]', 'contact_click', { contact_method: 'whatsapp', cta_location: 'promozioni', cta_type: 'promo', cta_text: /HP EliteBook 840 G5/ });
    await clickExpect(page, s, '.promo a[href^="tel:"]', 'contact_click', { contact_method: 'phone', cta_type: 'promo' });
    await clickExpect(page, s, 'footer a[href^="mailto:"]', 'contact_click', { contact_method: 'email', cta_location: 'footer', cta_text: 'Email' });
    await clickExpect(page, s, '[data-nc="recensioniGoogle"]', 'cta_click', { cta_type: 'reviews', cta_location: 'recensioni' });
    await clickExpect(page, s, 'footer a[data-nc="instagram"]', 'cta_click', { cta_type: 'social', cta_location: 'footer' });
    // le recensioni Google non devono contare anche come "indicazioni"
    expect(events(s, 'contact_click').filter((h) => h['ep.cta_location'] === 'recensioni')).toHaveLength(0);
    expect(s.errors).toEqual([]);
  });

  test('servizi: schede riparazioni e catalogo 3D (categorie e modelli)', async ({ page }) => {
    const s = await spy(page);
    await ready(page, s, 'servizi.html');
    await clickExpect(page, s, '.page-hero a[href="#riparazioni"]', 'cta_click', { cta_type: 'services', cta_location: 'hero' });
    await clickExpect(page, s, '[data-tabs] #t-computer', 'cta_click', { cta_type: 'repair_category', cta_text: 'Computer', cta_location: 'riparazioni' });
    await clickExpect(page, s, '#explorer [data-cat="console"]', 'cta_click', { cta_type: 'catalog_category', cta_text: 'Console', cta_location: 'catalogo_3d' });
    // i pulsanti dei modelli esistono solo dove c'è WebGL (manca, per esempio, in Firefox sui server di GitHub)
    if (await page.locator('#explorer [data-model]').count()) {
      await clickExpect(page, s, '#explorer [data-model="ps4"]', 'cta_click', { cta_type: 'catalog_model', cta_text: 'PS4', cta_location: 'catalogo_3d' });
    } else {
      test.info().annotations.push({ type: 'nota', description: 'WebGL assente: clic sui modelli 3D non verificabile in questo browser' });
    }
    await clickExpect(page, s, '#riparazioni a[href="assistenza.html#richiesta"] >> visible=true', 'cta_click', { cta_type: 'repair_request', cta_location: 'riparazioni' });
    await clickExpect(page, s, '.cta-band a[href*="wa.me"]', 'contact_click', { contact_method: 'whatsapp', cta_location: 'cta_finale' });
    // i pulsanti zoom/rotazione e il cambio tema non generano eventi
    const n = s.hits.length;
    await page.locator('#explorer [data-act="in"]').click();
    await page.locator('.theme-btn').first().click();
    await page.waitForTimeout(2500);
    expect(s.hits.slice(n).filter((h) => ['cta_click', 'contact_click', 'generate_lead'].includes(h.en))).toHaveLength(0);
  });

  test('contatti: i tre modi di contatto', async ({ page }) => {
    const s = await spy(page);
    await ready(page, s, 'contatti.html');
    await clickExpect(page, s, '.contact-ways a[href^="tel:"]', 'contact_click', { contact_method: 'phone', cta_location: 'contatti' });
    await clickExpect(page, s, '.contact-ways a.wa', 'contact_click', { contact_method: 'whatsapp', cta_location: 'contatti' });
    await clickExpect(page, s, '.contact-ways [data-email-way]', 'contact_click', { contact_method: 'email', cta_location: 'contatti', cta_text: /Email/ });
    await clickExpect(page, s, '#visita a[href*="maps/dir"]', 'contact_click', { contact_method: 'directions', cta_location: 'visita' });
  });

  test('assistenza: modulo → generate_lead solo dopo la compilazione, senza dati personali', async ({ page }) => {
    const s = await spy(page);
    await ready(page, s, 'assistenza.html');
    await page.locator('#repairForm button[type="submit"]').click();       // vuoto: niente lead
    await page.fill('#f-nome', 'Mario Testrossi');
    await page.fill('#f-tel', '3331234567');
    await page.fill('#f-msg', 'messaggio segreto di prova');
    await page.locator('#repairForm button[type="submit"]').click();
    await expect(page.locator('#sendChoice')).toBeVisible();
    await page.waitForTimeout(1500);
    expect(events(s, 'generate_lead')).toHaveLength(0);
    await clickExpect(page, s, '[data-send="whatsapp"]', 'generate_lead', { contact_method: 'whatsapp', cta_location: 'modulo_assistenza', cta_type: 'repair_request' });
    await clickExpect(page, s, '[data-send="email"]', 'generate_lead', { contact_method: 'email', cta_location: 'modulo_assistenza' });
    await page.waitForTimeout(2000);
    expect(events(s, 'generate_lead')).toHaveLength(2);
    const all = s.raw.join('\n');
    for (const secret of ['Testrossi', '3331234567', 'segreto']) expect(all).not.toContain(secret);
  });

  test('telefono (390px): barra Chiama/WhatsApp in basso', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const s = await spy(page);
    await ready(page, s, 'index.html');
    // la barra compare quando si torna un po' su e non ci sono altri pulsanti Chiama/WhatsApp in vista;
    // sui server lenti questa animazione non è prevedibile: se resta nascosta il clic si invia direttamente
    await page.evaluate(() => window.scrollTo(0, document.getElementById('chi-siamo').offsetTop + 400));
    await page.waitForTimeout(400);
    await page.mouse.wheel(0, -150).catch(() => {});
    await page.waitForTimeout(800);
    const hidden = /hide/.test(await page.locator('.callbar').getAttribute('class'));
    await clickExpect(page, s, '.callbar a[href^="tel:"]', 'contact_click', { contact_method: 'phone', cta_location: 'callbar' }, { dispatch: hidden });
    await clickExpect(page, s, '.callbar a[href*="wa.me"]', 'contact_click', { contact_method: 'whatsapp', cta_location: 'callbar' }, { dispatch: hidden });
  });
});

/* ============ 4. Dati personali nell'indirizzo ============ */

test('page_location: i parametri non di campagna vengono tolti', async ({ page }) => {
  const s = await spy(page);
  await page.goto(BASE + 'index.html?nome=Mario+Testrossi&tel=3331234567&utm_source=prova&utm_medium=test', { waitUntil: 'domcontentloaded' });
  await accept(page);
  const [pv] = await waitEvent(s, 'page_view', () => true);
  expect(pv.dl).toBe(BASE + 'index.html?utm_source=prova&utm_medium=test');
  expect(s.raw.join('\n')).not.toMatch(/Testrossi|3331234567/);
});

test('page_referrer: anche la provenienza interna viene ripulita', async ({ page }) => {
  const s = await spy(page);
  await open(page, 'index.html');
  await accept(page);
  await waitEvent(s, 'page_view', () => true);
  await page.goto(BASE + 'assistenza.html?nome=Mario+Testrossi&tel=3331234567', { waitUntil: 'domcontentloaded' });
  await waitEvent(s, 'page_view', (h) => h.dl.includes('assistenza.html'));
  await page.locator('footer a[href="servizi.html"]').click();
  const [pv] = await waitEvent(s, 'page_view', (h) => h.dl.includes('servizi.html'));
  expect(pv.dr).toBe(BASE + 'assistenza.html');
  expect(s.raw.join('\n')).not.toMatch(/Testrossi|3331234567/);
});

test('indirizzo con codifica errata: analytics.js non si blocca e pulisce l\'indirizzo', async ({ page }) => {
  // Nota: su questi indirizzi è gtag.js di Google ad andare in errore (URIError interno):
  // quella sola pagina non viene misurata, ma il nostro script e il sito non si rompono.
  const s = await spy(page);
  await open(page, 'index.html');
  await accept(page);
  await waitEvent(s, 'page_view', () => true);
  await page.goto(BASE + 'servizi.html?%E0%A4%A=1&utm_source=prova', { waitUntil: 'domcontentloaded' });
  await expect.poll(() => page.evaluate(() => window.dataLayer.some((a) => a[0] === 'config'))).toBe(true);
  const set = await page.evaluate(() => window.dataLayer.map((a) => Array.from(a)).find((a) => a[0] === 'set' && a[1] && a[1].page_location));
  expect(set[1].page_location).toBe(BASE + 'servizi.html?utm_source=prova');
  expect(s.errors.filter((m) => !/URI (malformed|error)/i.test(m))).toEqual([]);
  await expect(page.locator('#explorer [data-cat="console"]')).toBeVisible();   // il sito funziona
});

test('vecchi cookie _ga rimasti da una sessione precedente: cancellati al rifiuto', async ({ page, context }) => {
  const s = await spy(page);
  const host = new URL(BASE).hostname;
  await context.addCookies([{ name: '_ga', value: 'GA1.1.1.1', domain: host, path: '/' }, { name: '_ga_QJP8MDH4NF', value: 'GS1.1.1', domain: host, path: '/' }]);
  await open(page, 'index.html');
  await reject(page);
  await expect.poll(() => gaCookies(context), { timeout: 5000 }).toEqual([]);
  expect(s.hits).toHaveLength(0);
});

/* ============ 5. Revoca ============ */

test('revoca dal pannello preferenze: invii fermati, cookie _ga cancellati, nulla al ricaricamento', async ({ page, context }) => {
  await stayOnPage(page);
  const s = await spy(page);
  await open(page, 'index.html');
  await accept(page);
  await waitEvent(s, 'page_view', () => true);
  await page.locator('.teardown a[href*="wa.me"]').click();
  await waitEvent(s, 'contact_click', () => true);
  expect(await gaCookies(context)).not.toEqual([]);

  await page.locator('.iubenda-tp-btn').click();
  await page.locator('#purpose-4').uncheck({ force: true });
  await page.locator('#iubFooterBtn').click();
  await expect.poll(() => gaCookies(context), { timeout: 5000 }).toEqual([]);

  const n = s.hits.length;
  await page.locator('.teardown a[href*="wa.me"]').click();
  await page.locator('.infobar a[href^="tel:"]').click();
  await page.waitForTimeout(6000);                                     // GA raggruppa gli invii: diamo tempo
  expect(s.hits.slice(n)).toEqual([]);
  expect(await page.evaluate((id) => window['ga-disable-' + id], GA_ID)).toBe(true);

  const gtagBefore = s.gtag.length;
  await open(page, 'servizi.html');
  await page.waitForTimeout(3000);
  expect(s.gtag.length).toBe(gtagBefore);
  expect(s.hits.slice(n)).toEqual([]);
  expect(await gaCookies(context)).toEqual([]);
});

test('nuovo consenso nella stessa pagina dopo la revoca: riprende senza ricaricare gtag.js', async ({ page }) => {
  await stayOnPage(page);
  const s = await spy(page);
  await open(page, 'index.html');
  await accept(page);
  await waitEvent(s, 'page_view', () => true);
  await page.locator('.iubenda-tp-btn').click();
  await page.locator('#purpose-4').uncheck({ force: true });
  await page.locator('#iubFooterBtn').click();
  await page.waitForTimeout(1000);
  await page.locator('.iubenda-tp-btn').click();
  await page.locator('#purpose-4').check({ force: true });
  await page.locator('#iubFooterBtn').click();
  await page.locator('.teardown a[href*="wa.me"]').click();
  await waitEvent(s, 'contact_click', () => true);
  expect(s.gtag).toHaveLength(1);
  expect(await page.locator('script[src*="googletagmanager.com/gtag/js"]').count()).toBe(1);
});
