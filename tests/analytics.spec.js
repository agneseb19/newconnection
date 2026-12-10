// @ts-check
/* Test di Google Analytics 4 + Consent Mode v2 (base) con iubenda.
   Avvio: npx playwright test tests/analytics.spec.js --project=chromium --reporter=list

   - Il sito viene servito da un piccolo server locale avviato qui dentro.
   - Le richieste ad Analytics NON arrivano a Google (i test non sporcano i dati della proprietà):
     fetch e sendBeacon verso Google sono sostituiti nella pagina da un registro che annota ogni
     invio in localStorage, in modo sincrono, quindi anche gli invii fatti mentre si lascia la
     pagina; page.route blocca e annota qualunque altra richiesta (immagini, iframe).
   - Niente attese fisse: GA raggruppa gli invii e li spedisce dopo qualche secondo o quando si
     lascia la pagina. Per dire «non è partito nulla» si guarda il dataLayer (sincrono) e poi si
     forza la spedizione andando su una pagina vuota (flush): quello che non c'è a quel punto non
     sarebbe mai partito. Il test «svuotamento» verifica che il flush faccia davvero partire gli invii.
   - Il banner iubenda è quello vero, con la configurazione pubblicata (nessuna simulazione):
     il consenso si dà e si revoca cliccando il banner e il pannello preferenze. Per sapere quando
     iubenda ha applicato la scelta, il test aggiunge una propria callback accanto a quelle del sito.
   - iubenda e gtag.js sono scaricati davvero, una volta per processo di test, e poi riserviti
     identici dalla memoria: la lentezza dei server esterni non decide l'esito.
   - Analytics si attiva solo su newconnectionstore.it: qui (127.0.0.1) lo sblocca
     window.__ncAnalyticsTest, impostato dai test. */
const { test, expect } = require('@playwright/test');
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const GA_ID = 'G-QJP8MDH4NF';
const GTAG_URL = 'https://www.googletagmanager.com/gtag/js?id=' + GA_ID;
const PAGES = ['index.html', 'servizi.html', 'assistenza.html', 'contatti.html', 'crediti-3d.html'];
const BLANK = '__vuota';                                               // pagina vuota del server di test (flush)
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.glb': 'model/gltf-binary', '.json': 'application/json' };

let server, BASE;
test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (pathname === '/' + BLANK) { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html><title>vuota</title>'); }
    const file = path.join(ROOT, pathname);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port + '/';
});
test.afterAll(() => server && server.close());

test.use({ locale: 'it-IT' });
// nessun nuovo tentativo: un test di questo file che fallisce è un errore vero
test.describe.configure({ retries: 0 });
// Facoltativo: PW_CHROMIUM=/percorso/di/Chrome per usare un Chromium già installato
test.use({
  launchOptions: [async ({ browserName }, use) => {
    await use(browserName === 'chromium' && process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  }, { scope: 'worker' }]
});

/* ---------- strumenti ---------- */
const GA_HOSTS = /^https:\/\/([\w-]+\.)*(google-analytics\.com|analytics\.google\.com|doubleclick\.net)\//;
const JOURNAL = '__ncTestGaHits';

function parseHits(url, body) {
  const base = Object.fromEntries(new URL(url).searchParams);
  const lines = (body || '').split('\n').filter(Boolean);
  if (!lines.length) return [base];
  return lines.map((l) => ({ ...base, ...Object.fromEntries(new URLSearchParams(l)) }));
}

/** Script iniettato in ogni pagina prima di quelli del sito. */
function instrument({ testHost, hosts, journal }) {
  if (window !== window.top) return;
  if (testHost) window.__ncAnalyticsTest = true;

  // il clic ha colpito il pulsante voluto? Lo dice subito al test (vale anche se poi il sito lascia la pagina)
  document.addEventListener('click', (e) => {
    const hit = e.target instanceof Element && e.target.closest('[data-nc-test-target]');
    if (hit && window.__ncTestClicked) window.__ncTestClicked(hit.getAttribute('data-nc-test-target'));
  }, true);

  // il sito scorre in modo animato (scroll-behavior: smooth): lo scorrimento con cui Playwright porta
  // in vista un pulsante diventerebbe un'animazione e, su un computer carico, il clic partirebbe
  // mentre la pagina si muove ancora, finendo nel punto sbagliato. Nei test si scorre di colpo.
  document.addEventListener('DOMContentLoaded', () => {
    const st = document.createElement('style');
    st.textContent = 'html{scroll-behavior:auto!important}';
    document.head.appendChild(st);
  });

  // registro degli invii ad Analytics: scritto subito (anche mentre si lascia la pagina), nulla parte davvero
  const isGA = (u) => new RegExp(hosts).test(String(u));
  const log = (url, body) => {
    const list = JSON.parse(localStorage.getItem(journal) || '[]');
    list.push({ url: String(url), body: typeof body === 'string' ? body : body == null ? '' : String(body) });
    localStorage.setItem(journal, JSON.stringify(list));
  };
  const realFetch = window.fetch;
  window.fetch = function (input, init) {
    const url = input && typeof input === 'object' && 'url' in input ? input.url : input;
    if (isGA(url)) { log(url, init && init.body); return Promise.resolve(new Response(null, { status: 204 })); }
    return realFetch.apply(this, arguments);
  };
  if (navigator.sendBeacon) {
    const realBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (url, data) => { if (isGA(url)) { log(url, data); return true; } return realBeacon(url, data); };
  }

  // quando iubenda ha applicato la scelta (le callback del sito restano: analytics.js le aggiunge a queste)
  window.__ncTestIub = [];
  window._iub = window._iub || [];
  const conf = window._iub.csConfiguration = window._iub.csConfiguration || {};
  const cb = conf.callback = conf.callback || {};
  for (const name of ['onPreferenceExpressedOrNotNeeded', 'onPreferenceExpressed', 'onConsentRejected']) {
    cb[name] = () => { window.__ncTestIub.push(name); };
  }
}

const external = new Map();                                            // iubenda e gtag.js: scaricati una volta per processo
async function fromMemory(route) {
  const r = route.request();
  if (r.method() !== 'GET') return route.continue();
  let res = external.get(r.url());
  if (!res) {
    // non compresso: Playwright non decodifica zstd, che il CDN di iubenda usa se il browser lo accetta
    let live;
    try { live = await route.fetch({ headers: { ...r.headers(), 'accept-encoding': 'identity' } }); }
    catch (e) { return route.continue(); }                             // connessione caduta: lo scarica il browser
    const headers = { ...live.headers() };
    delete headers['content-encoding'];
    delete headers['content-length'];
    res = { status: live.status(), headers, body: await live.body() };
    if (res.status === 200) external.set(r.url(), res);
  }
  await route.fulfill(res);
}

/** Prepara la pagina: registro degli invii ad Analytics, contatori di gtag.js, errori JS. */
async function spy(page, { testHost = true } = {}) {
  const s = { page, net: [], journal: [], gtag: [], gtm: [], errors: [], clicked: [] };
  await page.exposeBinding('__ncTestClicked', (src, token) => { s.clicked.push(token); });
  await page.addInitScript(instrument, { testHost, hosts: GA_HOSTS.source, journal: JOURNAL });
  await page.route(/^https:\/\/([\w-]+\.)*(iubenda\.com|googletagmanager\.com)\//, fromMemory);
  await page.route(GA_HOSTS, async (route) => {                          // tutto il resto verso Google: bloccato e annotato
    s.net.push({ url: route.request().url(), body: route.request().postData() || '' });
    await route.fulfill({ status: 204, body: '' });
  });
  page.on('request', (r) => {
    if (r.url() === GTAG_URL && r.resourceType() === 'script') s.gtag.push(r.url());   // non le richieste diagnostiche di Google (…&is_td=1)
    if (/googletagmanager\.com\/gtm\.js/.test(r.url())) s.gtm.push(r.url());
  });
  // ignorati (terze parti, presenti anche senza Analytics): avviso di WebKit sull'iframe di
  // Google Maps, moduli della mappa non caricati quando la rete è lenta, statistica di iubenda
  // (idb.iubenda.com) interrotta da WebKit quando si cambia pagina prima che finisca
  page.on('pageerror', (e) => {
    if (/Permission policy 'Fullscreen'|Could not load "|iubenda\.com\/csdata.*access control checks/.test(e.message + (e.stack || ''))) return;
    s.errors.push(e.message + (/googletagmanager\.com\/gtag\/js/.test(e.stack || '') ? ' [gtag.js]' : ''));
  });
  return s;
}

/** Tutti gli invii annotati finora (registro nella pagina + richieste bloccate da page.route). */
async function hits(s) {
  try { s.journal = JSON.parse(await s.page.evaluate((k) => localStorage.getItem(k), JOURNAL) || '[]'); }
  catch (e) { /* pagina in caricamento: resta l'ultima lettura */ }
  return [...s.journal, ...s.net].flatMap((r) => parseHits(r.url, r.body));
}
const rawHits = (s) => [...s.journal, ...s.net].map((r) => r.url + '\n' + r.body).join('\n');
const named = (list, name) => list.filter((h) => h.en === name);
const events = async (s, name) => named(await hits(s), name);

/** Lascia la pagina per una pagina vuota: GA spedisce subito tutto quello che aveva in coda. */
async function flush(s) {
  await s.page.goto(BASE + BLANK);
  return hits(s);
}

/** Comandi passati a gtag nella pagina (sincroni: ci sono appena il sito chiama gtag()). */
const dataLayer = (page) => page.evaluate(() => (window.dataLayer || []).map((a) => JSON.parse(JSON.stringify(Array.from(a)))));
const dlEvents = async (page) => (await dataLayer(page)).filter((a) => a[0] === 'event').map((a) => a[1]);
const gaCookies = async (ctx) => (await ctx.cookies()).filter((c) => /^_ga/.test(c.name)).map((c) => c.name);

async function open(page, file) {
  await page.goto(BASE + file, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window._iub && window._iub.cs && window._iub.cs.api, null, { timeout: 15000 });
}
/** Attende che iubenda abbia applicato una scelta salvata o appena fatta (callback del sito già eseguite). */
async function decided(page) {
  await page.waitForFunction(() => (window.__ncTestIub || []).some((n) => /^onPreference/.test(n)), null, { timeout: 15000 });
}
async function accept(page) { await page.locator('.iubenda-cs-accept-btn').click(); await decided(page); }
async function reject(page) { await page.locator('.iubenda-cs-reject-btn').click(); await decided(page); }
/** Pannello preferenze iubenda: attiva o disattiva la Misurazione (finalità 4) e salva. */
async function setMeasurement(page, on) {
  await page.evaluate(() => { window.__ncTestIub = []; });
  await page.locator('.iubenda-tp-btn').click();
  if (on) await page.locator('#purpose-4').check({ force: true });
  else await page.locator('#purpose-4').uncheck({ force: true });
  await page.locator('#iubFooterBtn').click();
  await decided(page);
}
/** Blocca la navigazione dei link (WhatsApp, telefono…) dopo che Analytics ha registrato il clic. */
async function stayOnPage(page) {
  await page.addInitScript(() => {
    window.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('a')) e.preventDefault(); });
    window.open = () => null;
  });
}
/** Porta il pulsante in vista e attende che sia fermo: le sezioni con data-reveal entrano salendo
 *  (transizione CSS di 0,9 s che parte appena sono in vista) e un clic durante la salita cadrebbe
 *  nel punto in cui il pulsante era un attimo prima. */
async function settle(locator) {
  await locator.scrollIntoViewIfNeeded();
  await locator.evaluate(async (el) => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
    for (let round = 0; round < 5; round++) {
      await frame(); await frame();                                    // le animazioni avviate dallo scorrimento partono qui
      const moving = document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.target instanceof Element
        && a.effect.target.contains(el) && a.effect.getComputedTiming().endTime !== Infinity);
      if (!moving.length) return;
      await Promise.all(moving.map((a) => a.finished.catch(() => {})));
    }
  });
}
/** Clic su un pulsante del sito, verificando che il clic sia arrivato proprio lì. */
let clickToken = 0;
async function press(page, selector, s) {
  const target = page.locator(selector).first();
  const token = String(++clickToken);
  await settle(target);
  await target.evaluate((el, t) => el.setAttribute('data-nc-test-target', t), token);
  await target.click();
  await expect.poll(() => s.clicked.includes(token), { message: 'clic arrivato su ' + selector, timeout: 5000 }).toBe(true);
  await target.evaluate((el) => el.removeAttribute('data-nc-test-target')).catch(() => {});   // la pagina può essere già cambiata
}
async function waitEvent(s, name, match, timeout = 15000) {
  await expect.poll(async () => (await events(s, name)).filter(match).length, { timeout }).toBeGreaterThan(0);
  return (await events(s, name)).filter(match);
}

/* ============ 0. Il metodo di verifica funziona ============ */

test('svuotamento: lasciando la pagina parte tutto ciò che GA aveva in coda (base dei controlli «nessun invio»)', async ({ page }) => {
  await stayOnPage(page);
  const s = await spy(page);
  await open(page, 'index.html');
  await accept(page);
  await waitEvent(s, 'page_view', () => true);
  await press(page, '.teardown a[href*="wa.me"]', s);
  expect(await dlEvents(page)).toContain('contact_click');
  const after = await flush(s);                                        // subito, senza aspettare i 5 secondi di GA
  expect(named(after, 'contact_click')).toHaveLength(1);
  expect(s.net).toEqual([]);                                           // tutto passa dal registro nella pagina
});

/* ============ 1. Nessun invio prima del consenso / dopo il rifiuto ============ */

test('prima del consenso: nessuna richiesta a Google, consenso di default negato (tutte le pagine)', async ({ page, context }) => {
  test.setTimeout(90000);                                              // apre 5 pagine con le scene 3D, come «accetta»
  const s = await spy(page);
  for (const f of PAGES) {
    await open(page, f);
    await expect(page.locator('#iubenda-cs-banner')).toBeVisible();
    const dl = await dataLayer(page);
    expect(dl[0]).toEqual(['consent', 'default', { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' }]);
    expect(dl.filter((a) => a[0] === 'config' || a[0] === 'event')).toEqual([]);
    expect(await page.evaluate(() => window.__ncTestIub)).toEqual([]); // nessuna scelta applicata
    expect(await page.locator('script[src*="googletagmanager.com"]').count()).toBe(0);
  }
  expect(await flush(s)).toHaveLength(0);
  expect(s.gtag).toHaveLength(0);
  expect(await gaCookies(context)).toEqual([]);
  expect(s.errors).toEqual([]);
});

test('rifiuto: nessuna richiesta né cookie, anche cambiando pagina e cliccando i contatti', async ({ page, context }) => {
  test.setTimeout(90000);                                              // apre 5 pagine con le scene 3D, come «accetta»
  await stayOnPage(page);
  const s = await spy(page);
  await open(page, 'index.html');
  await press(page, '.teardown a[href*="wa.me"]', s);          // clic prima della scelta
  await reject(page);
  await press(page, '.teardown a[href*="wa.me"]', s);
  expect(await dlEvents(page)).toEqual([]);
  for (const f of PAGES) {
    await open(page, f);
    await decided(page);                                               // il rifiuto salvato è stato applicato
    expect((await dataLayer(page)).filter((a) => a[0] === 'config' || a[0] === 'event')).toEqual([]);
    expect(await page.locator('script[src*="googletagmanager.com"]').count()).toBe(0);
  }
  expect(await flush(s)).toHaveLength(0);
  expect(s.gtag).toHaveLength(0);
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
  expect((await dataLayer(page)).filter((a) => a[0] === 'config')).toEqual([]);
  expect(await page.locator('script[src*="googletagmanager.com"]').count()).toBe(0);
  expect(await flush(s)).toHaveLength(0);
  expect(s.gtag).toHaveLength(0);
  expect(await gaCookies(context)).toEqual([]);
});

/* ============ 2. Consenso: caricamento unico, page_view, nessun duplicato ============ */

test('accetta: gtag.js una sola volta, un page_view per pagina, consenso G101, niente segnali pubblicitari', async ({ page, context }) => {
  test.setTimeout(90000);                                              // apre 5 pagine con le scene 3D
  await stayOnPage(page);
  const s = await spy(page);
  await open(page, 'index.html');
  await press(page, '.teardown a[href*="wa.me"]', s);          // prima del consenso: non deve arrivare
  await accept(page);
  await waitEvent(s, 'page_view', () => true);
  expect(s.gtag).toEqual([GTAG_URL]);
  expect(s.gtm).toHaveLength(0);

  for (const f of PAGES.slice(1)) {                                    // visitatore che ha già accettato
    await open(page, f);
    await waitEvent(s, 'page_view', (h) => h.dl.endsWith('/' + f));
    expect(await page.locator('script[src*="googletagmanager.com/gtag/js"]').count()).toBe(1);
  }
  const all = await flush(s);                                          // anche gli invii ancora in coda
  for (const f of PAGES) expect(named(all, 'page_view').filter((h) => new URL(h.dl).pathname === '/' + f)).toHaveLength(1);
  expect(s.gtag).toHaveLength(PAGES.length);                           // uno per pagina caricata
  for (const h of all) {
    expect(h.tid).toBe(GA_ID);
    expect(h.gcs).toBe('G101');                                         // analytics sì, pubblicità no
    expect(h.npa).toBe('1');
  }
  expect(named(all, 'contact_click')).toHaveLength(0);
  expect(await gaCookies(context)).toEqual(expect.arrayContaining(['_ga', '_ga_QJP8MDH4NF']));
  expect(s.errors).toEqual([]);
});

/* ============ 3. Eventi personalizzati ============ */

test.describe('eventi (consenso dato)', () => {
  test.beforeEach(async ({ page }) => { test.setTimeout(90000); await stayOnPage(page); });

  async function ready(page, s, file) {
    s.file = file;
    s.expected = [];
    await open(page, file);
    if (await page.locator('.iubenda-cs-accept-btn').isVisible().catch(() => false)) await accept(page);
    else await decided(page);
    expect((await dataLayer(page)).filter((a) => a[0] === 'config')).toHaveLength(1);   // Analytics attivo
    // gtag.js caricato e al lavoro (il page_view parte subito): solo da qui il flush può spedire i clic
    await waitEvent(s, 'page_view', (h) => h.dl.includes(file));
  }
  const matches = (params) => (h) => Object.entries(params).every(([k, v]) => (v instanceof RegExp ? v.test(h['ep.' + k] || '') : h['ep.' + k] === v));
  /** clicca e verifica che il sito passi a gtag esattamente UN evento con quei parametri (subito, è sincrono);
   *  che GA lo spedisca davvero lo controlla sent() alla fine, per tutti i clic insieme */
  async function clickExpect(page, s, selector, name, params, { leavesPage = false } = {}) {
    s.expected.push({ selector, name, params });
    if (leavesPage) return press(page, selector, s);                   // il sito esce dalla pagina: lo verifica sent()
    const dlBefore = (await dataLayer(page)).length;
    await press(page, selector, s);
    const pushed = (await dataLayer(page)).slice(dlBefore).filter((a) => a[0] === 'event').map((a) => ({ en: a[1], ...a[2] }));
    const want = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, v instanceof RegExp ? expect.stringMatching(v) : v]));
    expect(pushed, selector).toEqual([expect.objectContaining({ en: name, ...want })]);
  }
  /** Lascia la pagina (GA spedisce tutto) e controlla gli invii: un page_view e, per ogni clic,
   *  uno e un solo invio con quei parametri; nessun altro evento personalizzato. */
  const CUSTOM = ['cta_click', 'contact_click', 'generate_lead'];
  async function sent(s) {
    const all = await flush(s);
    expect(named(all, 'page_view').filter((h) => h.dl.includes(s.file))).toHaveLength(1);
    const custom = all.filter((h) => CUSTOM.includes(h.en));
    const unused = [...custom];
    for (const { selector, name, params } of s.expected) {
      const i = unused.findIndex((h) => h.en === name && matches(params)(h));
      expect(i, 'invio a Google per ' + selector).toBeGreaterThanOrEqual(0);
      unused.splice(i, 1);
    }
    expect(unused.map((h) => h.en + ' ' + h['ep.cta_location']), 'invii in più').toEqual([]);
    for (const h of all) expect(h.gcs).toBe('G101');
    return all;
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
    expect(s.errors).toEqual([]);
    // un invio per clic: le recensioni Google, per esempio, non contano anche come "indicazioni"
    await sent(s);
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
    const dlMark = (await dlEvents(page)).length;
    await press(page, '#explorer [data-act="in"]', s);
    await press(page, '.theme-btn', s);
    expect((await dlEvents(page)).slice(dlMark)).toEqual([]);
    await sent(s);                                                     // e niente in più arriva a Google
  });

  test('contatti: i tre modi di contatto', async ({ page }) => {
    const s = await spy(page);
    await ready(page, s, 'contatti.html');
    await clickExpect(page, s, '.contact-ways a[href^="tel:"]', 'contact_click', { contact_method: 'phone', cta_location: 'contatti' });
    await clickExpect(page, s, '.contact-ways a.wa', 'contact_click', { contact_method: 'whatsapp', cta_location: 'contatti' });
    await clickExpect(page, s, '.contact-ways [data-email-way]', 'contact_click', { contact_method: 'email', cta_location: 'contatti', cta_text: /Email/ });
    await clickExpect(page, s, '#visita a[href*="maps/dir"]', 'contact_click', { contact_method: 'directions', cta_location: 'visita' });
    await sent(s);
  });

  test('assistenza: modulo → generate_lead solo dopo la compilazione, senza dati personali', async ({ page }) => {
    const s = await spy(page);
    await ready(page, s, 'assistenza.html');
    await press(page, '#repairForm button[type="submit"]', s);       // vuoto: niente lead
    await page.fill('#f-nome', 'Mario Testrossi');
    await page.fill('#f-tel', '3331234567');
    await page.fill('#f-msg', 'messaggio segreto di prova');
    await press(page, '#repairForm button[type="submit"]', s);
    await expect(page.locator('#sendChoice')).toBeVisible();
    expect(await dlEvents(page)).not.toContain('generate_lead');         // compilare e inviare il modulo non basta
    await clickExpect(page, s, '[data-send="whatsapp"]', 'generate_lead', { contact_method: 'whatsapp', cta_location: 'modulo_assistenza', cta_type: 'repair_request' });
    // il pulsante Email apre la posta con location.href = 'mailto:…': alcuni browser (WebKit su Linux)
    // lasciano la pagina, quindi il suo evento si controlla solo tra gli invii, alla fine
    await clickExpect(page, s, '[data-send="email"]', 'generate_lead', { contact_method: 'email', cta_location: 'modulo_assistenza' }, { leavesPage: true });
    await sent(s);                                                     // esattamente i due lead, nient'altro
    for (const secret of ['Testrossi', '3331234567', 'segreto']) expect(rawHits(s)).not.toContain(secret);
  });

  test('telefono (390px): barra Chiama/WhatsApp in basso', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const s = await spy(page);
    await ready(page, s, 'index.html');
    // in fondo alla pagina la barra è sempre visibile (se non ci sono altri pulsanti Chiama/WhatsApp in vista)
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(page.locator('.callbar')).not.toHaveClass(/hide/);
    await clickExpect(page, s, '.callbar a[href^="tel:"]', 'contact_click', { contact_method: 'phone', cta_location: 'callbar' });
    await clickExpect(page, s, '.callbar a[href*="wa.me"]', 'contact_click', { contact_method: 'whatsapp', cta_location: 'callbar' });
    await sent(s);
  });
});

/* ============ 4. Dati personali nell'indirizzo ============ */

test('page_location: i parametri non di campagna vengono tolti', async ({ page }) => {
  const s = await spy(page);
  await page.goto(BASE + 'index.html?nome=Mario+Testrossi&tel=3331234567&utm_source=prova&utm_medium=test', { waitUntil: 'domcontentloaded' });
  await accept(page);
  const [pv] = await waitEvent(s, 'page_view', () => true);
  expect(pv.dl).toBe(BASE + 'index.html?utm_source=prova&utm_medium=test');
  await flush(s);
  expect(rawHits(s)).not.toMatch(/Testrossi|3331234567/);
});

test('page_referrer: anche la provenienza interna viene ripulita', async ({ page }) => {
  test.setTimeout(60000);                                              // tre pagine
  const s = await spy(page);
  await open(page, 'index.html');
  await accept(page);
  await waitEvent(s, 'page_view', () => true);
  await open(page, 'assistenza.html?nome=Mario+Testrossi&tel=3331234567');
  await waitEvent(s, 'page_view', (h) => h.dl.includes('assistenza.html'));
  await Promise.all([page.waitForURL(BASE + 'servizi.html'), page.locator('footer a[href="servizi.html"]').click()]);
  const [pv] = await waitEvent(s, 'page_view', (h) => h.dl.includes('servizi.html'));
  expect(pv.dr).toBe(BASE + 'assistenza.html');
  await flush(s);
  expect(rawHits(s)).not.toMatch(/Testrossi|3331234567/);
});

test('indirizzo con codifica errata: analytics.js non si blocca e pulisce l\'indirizzo', async ({ page }) => {
  test.setTimeout(60000);                                              // due pagine con le scene 3D
  // Nota: su questi indirizzi è gtag.js di Google ad andare in errore (URIError interno):
  // quella sola pagina non viene misurata, ma il nostro script e il sito non si rompono.
  const s = await spy(page);
  await open(page, 'index.html');
  await accept(page);
  await waitEvent(s, 'page_view', () => true);
  await open(page, 'servizi.html?%E0%A4%A=1&utm_source=prova');
  await decided(page);                                                 // consenso salvato applicato: analytics.js ha configurato gtag
  const dl = await dataLayer(page);
  expect(dl.filter((a) => a[0] === 'config')).toHaveLength(1);
  const set = dl.find((a) => a[0] === 'set' && a[1] && a[1].page_location);
  expect(set[1].page_location).toBe(BASE + 'servizi.html?utm_source=prova');
  expect(s.errors.filter((m) => !/URI.*\[gtag\.js\]$/i.test(m))).toEqual([]);   // solo l'errore interno di gtag.js
  await expect(page.locator('#explorer [data-cat="console"]')).toBeVisible();   // il sito funziona
});

test('vecchi cookie _ga rimasti da una sessione precedente: cancellati al rifiuto', async ({ page, context }) => {
  const s = await spy(page);
  const host = new URL(BASE).hostname;
  await context.addCookies([{ name: '_ga', value: 'GA1.1.1.1', domain: host, path: '/' }, { name: '_ga_QJP8MDH4NF', value: 'GS1.1.1', domain: host, path: '/' }]);
  await open(page, 'index.html');
  await reject(page);
  expect(await gaCookies(context)).toEqual([]);
  expect(await flush(s)).toHaveLength(0);
  expect(s.gtag).toHaveLength(0);
});

/* ============ 5. Revoca ============ */

test('revoca dal pannello preferenze: invii fermati, cookie _ga cancellati, nulla al ricaricamento', async ({ page, context }) => {
  test.setTimeout(60000);                                              // due pagine con le scene 3D
  await stayOnPage(page);
  const s = await spy(page);
  await open(page, 'index.html');
  await accept(page);
  await waitEvent(s, 'page_view', () => true);
  await press(page, '.teardown a[href*="wa.me"]', s);
  await waitEvent(s, 'contact_click', () => true);
  expect(await gaCookies(context)).not.toEqual([]);

  await setMeasurement(page, false);
  expect(await page.evaluate((id) => window['ga-disable-' + id], GA_ID)).toBe(true);
  expect(await gaCookies(context)).toEqual([]);

  const dlMark = (await dlEvents(page)).length;
  await press(page, '.teardown a[href*="wa.me"]', s);
  await press(page, '.infobar a[href^="tel:"]', s);
  expect((await dlEvents(page)).slice(dlMark)).toEqual([]);           // nessun evento passato a gtag
  const n = named(await hits(s), 'contact_click').length;
  expect(named(await flush(s), 'contact_click')).toHaveLength(n);     // e niente in coda che parta lasciando la pagina

  const gtagBefore = s.gtag.length, sent = (await hits(s)).length;
  await open(page, 'servizi.html');
  await decided(page);                                                 // revoca salvata applicata
  expect((await dataLayer(page)).filter((a) => a[0] === 'config' || a[0] === 'event')).toEqual([]);
  expect(await flush(s)).toHaveLength(sent);
  expect(s.gtag.length).toBe(gtagBefore);
  expect(await gaCookies(context)).toEqual([]);
});

test('nuovo consenso nella stessa pagina dopo la revoca: riprende senza ricaricare gtag.js', async ({ page }) => {
  test.setTimeout(60000);                                              // due giri nel pannello preferenze e l'attesa di GA
  await stayOnPage(page);
  const s = await spy(page);
  await open(page, 'index.html');
  await accept(page);
  await waitEvent(s, 'page_view', () => true);
  await setMeasurement(page, false);
  expect(await page.evaluate((id) => window['ga-disable-' + id], GA_ID)).toBe(true);
  await setMeasurement(page, true);
  expect(await page.evaluate((id) => window['ga-disable-' + id], GA_ID)).toBe(false);
  await press(page, '.teardown a[href*="wa.me"]', s);
  await waitEvent(s, 'contact_click', () => true);
  expect(s.gtag).toHaveLength(1);
  expect(await page.locator('script[src*="googletagmanager.com/gtag/js"]').count()).toBe(1);
});
