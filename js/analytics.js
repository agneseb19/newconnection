/* =========================================================
   Google Analytics 4 — Consent Mode v2 in modalità BASIC con iubenda

   - Va incluso nel <head> PRIMA del widget iubenda: registra le callback
     del banner, che iubenda legge solo all'avvio.
   - Finché il visitatore non dà il consenso alla finalità "Misurazione"
     (finalità 4 di iubenda) Google non riceve nulla: gtag.js non viene
     nemmeno scaricato.
   - Se il consenso viene rifiutato o revocato, l'invio si ferma subito e
     i cookie _ga vengono cancellati.
   - Eventi: contact_click, cta_click, generate_lead, con i parametri
     contact_method, cta_location, cta_text, cta_type. Nessun dato
     personale: niente testi dei moduli, email o numeri dei visitatori.
   ========================================================= */
(function () {
  'use strict';
  if (window.__ncAnalytics) return;          // mai due volte nella stessa pagina
  window.__ncAnalytics = true;
  // Solo sul dominio vero: le anteprime (GitHub Pages, computer) non sporcano i dati.
  // I test automatici lo attivano con window.__ncAnalyticsTest.
  if (!/(^|\.)newconnectionstore\.it$/.test(location.hostname) && !window.__ncAnalyticsTest) return;

  var GA_ID = 'G-QJP8MDH4NF';
  var PURPOSE = '4';                          // iubenda: "Misurazione"
  var w = window, d = document;
  var granted = false, loaded = false;

  w.dataLayer = w.dataLayer || [];
  function gtag() { w.dataLayer.push(arguments); }
  if (typeof w.gtag !== 'function') w.gtag = gtag;

  // Default: tutto negato. iubenda aggiunge poi il proprio default con le preferenze salvate.
  gtag('consent', 'default', {
    ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied'
  });

  /* ----- Indirizzi (pagina e provenienza) senza parametri che possono contenere dati personali:
     si tengono solo quelli delle campagne (utm_*, gclid…). Un indirizzo illeggibile diventa ''. ----- */
  function cleanUrl(href) {
    try {
      var u = new URL(href), keep = /^(utm_[a-z]+|gclid|gbraid|wbraid|fbclid)$/i, out = [];
      u.searchParams.forEach(function (v, k) { if (keep.test(k)) out.push(encodeURIComponent(k) + '=' + encodeURIComponent(v)); });
      return u.origin + u.pathname + (out.length ? '?' + out.join('&') : '');
    } catch (e) { return ''; }
  }

  function grant() {
    if (granted) return;
    granted = true;
    w['ga-disable-' + GA_ID] = false;
    gtag('consent', 'update', { analytics_storage: 'granted' });
    if (loaded) return;
    loaded = true;
    gtag('set', 'url_passthrough', false);
    // dentro "config" gtag.js li ignora: vanno impostati qui
    gtag('set', { page_location: cleanUrl(location.href), page_referrer: d.referrer ? cleanUrl(d.referrer) : '' });
    gtag('js', new Date());
    gtag('config', GA_ID, {
      allow_google_signals: false,
      allow_ad_personalization_signals: false
    });
    var s = d.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + GA_ID;
    (d.head || d.documentElement).appendChild(s);
  }

  // cancella i cookie di Analytics (_ga, _ga_XXXX) su tutti i domini possibili
  function clearCookies() {
    var parts = location.hostname.split('.'), domains = [''];
    for (var i = 0; i < parts.length - 1; i++) domains.push('; domain=.' + parts.slice(i).join('.'));
    d.cookie.split(';').forEach(function (c) {
      var name = c.split('=')[0].trim();
      if (!/^_ga(_|$)/.test(name)) return;
      domains.forEach(function (dom) { d.cookie = name + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/' + dom; });
    });
  }

  function deny() {
    clearCookies();                               // anche se il consenso era scaduto o revocato altrove
    if (!granted) return;
    granted = false;
    w['ga-disable-' + GA_ID] = true;              // blocca subito ogni invio di gtag.js
    gtag('consent', 'update', { analytics_storage: 'denied' });
  }

  function apply(pref) {
    var ok = !!pref && (pref.purposes ? pref.purposes[PURPOSE] === true : pref.consent === true);
    if (ok) grant(); else deny();
  }

  /* ----- Callback del banner iubenda (si aggiungono a quelle eventuali già presenti) ----- */
  w._iub = w._iub || [];
  var conf = w._iub.csConfiguration = w._iub.csConfiguration || {};
  var cb = conf.callback = conf.callback || {};
  function chain(name, fn) {
    var prev = cb[name];
    cb[name] = function () {
      if (typeof prev === 'function') { try { prev.apply(this, arguments); } catch (e) { /* non blocca il resto */ } }
      fn.apply(this, arguments);
    };
  }
  chain('onPreferenceExpressedOrNotNeeded', apply);
  chain('onPreferenceExpressed', apply);
  chain('onConsentRejected', deny);

  /* ----- Eventi ----- */
  function track(name, params) {
    if (granted) gtag('event', name, params);
  }

  // testo del pulsante, senza email o numeri di telefono
  function label(el) {
    var t = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim() || el.getAttribute('aria-label') || '';
    if (/@/.test(t)) return 'Email';
    t = t.replace(/\+?\d[\d\s.\/-]{6,}\d/g, 'Telefono');
    return t.slice(0, 100);
  }

  var SECTIONS = { teardown: 'hero', 'page-hero': 'hero', infobar: 'infobar', 'contact-ways': 'contatti', 'cta-band': 'cta_finale' };
  function where(el) {
    if (el.closest('.callbar')) return 'callbar';
    if (el.closest('.mobile-menu')) return 'menu_mobile';
    if (el.closest('.nav')) return 'header';
    if (el.closest('footer')) return 'footer';
    if (el.closest('.promo')) return 'promozioni';
    if (el.closest('#repairForm')) return 'modulo_assistenza';
    if (el.closest('#explorer .picker, #explorer .viewer')) return 'catalogo_3d';
    var s = el.closest('section');
    if (!s) return 'pagina';
    for (var k in SECTIONS) if (s.classList.contains(k) || s.id === k) return SECTIONS[k];
    return s.id || 'pagina';
  }

  function onClick(e) {
    if (!granted) return;                       // senza consenso non si calcola nulla
    var el = e.target.closest && e.target.closest('a[href], button');
    if (!el || el.closest('[id^="iubenda"], [class*="iubenda"]')) return;
    var loc = where(el), txt = label(el);

    if (el.tagName === 'BUTTON') {
      var send = el.getAttribute('data-send');
      var choice = d.getElementById('sendChoice');
      if (send && choice && !choice.hidden && !el.disabled) {
        track('generate_lead', { contact_method: send, cta_location: loc, cta_text: txt, cta_type: 'repair_request' });
      } else if (el.hasAttribute('data-cat') && el.closest('#explorer')) {
        track('cta_click', { cta_location: loc, cta_text: txt, cta_type: 'catalog_category' });
      } else if (el.hasAttribute('data-model') && el.closest('#explorer')) {
        track('cta_click', { cta_location: loc, cta_text: txt, cta_type: 'catalog_model' });
      } else if (el.getAttribute('role') === 'tab' && el.closest('[data-tabs]')) {
        track('cta_click', { cta_location: loc, cta_text: txt, cta_type: 'repair_category' });
      }
      return;
    }

    var href = el.getAttribute('href') || '', url = el.href || '';
    var promo = el.closest('.promo'), h3 = promo && promo.querySelector('h3');
    var ctx = promo ? 'promo' : 'contact';
    if (h3) txt = (txt + ' · ' + label(h3)).slice(0, 100);
    var method = /^tel:/i.test(href) ? 'phone'
      : /^mailto:/i.test(href) ? 'email'
      : /(^|\/\/)(wa\.me|api\.whatsapp\.com|web\.whatsapp\.com)\//i.test(url) ? 'whatsapp'
      : null;

    if (method) {
      track('contact_click', { contact_method: method, cta_location: loc, cta_text: txt, cta_type: ctx });
    } else if (el.getAttribute('data-nc') === 'recensioniGoogle') {
      track('cta_click', { cta_location: loc, cta_text: txt, cta_type: 'reviews' });
    } else if (/google\.[a-z.]+\/maps|maps\.google\./i.test(url)) {
      track('contact_click', { contact_method: 'directions', cta_location: loc, cta_text: txt, cta_type: ctx });
    } else if (/instagram\.com|facebook\.com/i.test(url)) {
      track('cta_click', { cta_location: loc, cta_text: txt, cta_type: 'social' });
    } else if (el.matches('.btn, .cta-pill, a.link, .way') && el.origin === location.origin) {
      var type = /#richiesta$/.test(href) ? 'repair_request'
        : /servizi\.html|#riparazioni|#vendita/.test(href) ? 'services'
        : 'navigation';
      track('cta_click', { cta_location: loc, cta_text: txt, cta_type: type });
    }
  }
  d.addEventListener('click', onClick, true);
})();
