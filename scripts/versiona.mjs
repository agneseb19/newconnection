#!/usr/bin/env node
/* =========================================================
   Versionamento automatico dei file del sito (cache busting)

   Ogni file locale richiamato dalle pagine riceve ?v=<impronta del contenuto>:
   se il file cambia, cambia l'impronta, cambia l'indirizzo e il browser
   scarica la versione nuova anche se aveva in cache quella vecchia.

   Cosa aggiorna:
   - pagine .html: src, href, srcset, poster, importmap, url() negli stili,
     stringhe negli script interni;
   - CSS: url(...) (font, immagini);
   - JS: stringhe che sono il percorso di un file esistente (es. import './nc3d.js');
   - modelli 3D: l'elenco MODEL_V in js/nc3d.js (i nomi dei .glb si compongono
     a runtime e non si possono riscrivere come testo).

   Le dipendenze si propagano: se cambia js/nc3d.js cambia l'import in home.js,
   quindi cambia l'impronta di home.js, quindi cambia ?v= nelle pagine.
   I file mai richiamati dalle pagine (es. js/models3d.js) non vengono toccati.

   Non si versionano (non si può con ?v=): addon di Three.js e decoder Draco,
   caricati per cartella. Per aggiornarli: nuova cartella (vedi CLAUDE.md).

   Uso:
     node scripts/versiona.mjs            aggiorna i file
     node scripts/versiona.mjs --check    verifica soltanto (esce con 1 se qualcosa è da aggiornare)
     opzione --root=<cartella>            lavora su un'altra cartella (hook e test)
   Su stdout stampa i file modificati (o da modificare), uno per riga.
   ========================================================= */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const CHECK = args.includes('--check');
const rootArg = args.find((a) => a.startsWith('--root='));
const ROOT = path.resolve(rootArg ? rootArg.slice(7) : path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));

const EXT = 'css|m?js|webp|avif|jpe?g|png|gif|svg|ico|woff2?|ttf|otf|glb|gltf|bin|wasm|mp4|webm|pdf';
const PATH = `[\\w./-]*[\\w-]\\.(?:${EXT})`;         // niente ':' né spazi: esclude https://… e testi
const VQ = '\\?v=[\\w.-]+';
const REF = new RegExp(`^(${PATH})(?:${VQ})?$`, 'i');
const TEXT = /\.(html?|css|m?js)$/i;
const MODELS_DIR = 'assets/models';

const memo = new Map();        // file assoluto → impronta
const busy = new Set();        // per riconoscere eventuali cicli
const changed = [];            // file modificati (o da modificare con --check)

const rel = (abs) => path.relative(ROOT, abs).split(path.sep).join('/');
const hash = (data) => crypto.createHash('sha256').update(data).digest('hex').slice(0, 10);

function resolveRef(ref, fromAbs) {
  const tries = ref.startsWith('/') ? [path.join(ROOT, ref)] : [path.resolve(path.dirname(fromAbs), ref), path.resolve(ROOT, ref)];
  for (const t of tries) {
    if (t !== fromAbs && t.startsWith(ROOT + path.sep) && fs.existsSync(t) && fs.statSync(t).isFile()) return t;
  }
  return null;
}

// "assets/x.webp" o "assets/x.webp?v=vecchia" → "assets/x.webp?v=<impronta>"; il resto resta com'è
function versionRef(raw, fromAbs) {
  const m = raw.match(REF);
  if (!m) return raw;
  const target = resolveRef(m[1], fromAbs);
  return target ? m[1] + '?v=' + version(target) : raw;
}

// applica fn solo fuori dai commenti (i commenti restano intatti)
function outside(text, commentRe, fn) {
  return text.split(commentRe).map((part, i) => (i % 2 ? part : fn(part))).join('');
}

const cssUrls = (text, from) => text.replace(/url\(\s*(['"]?)([^'")\s]+)\1\s*\)/g, (all, q, u) => `url(${q}${versionRef(u, from)}${q})`);
const jsStrings = (text, from) => text.replace(new RegExp(`(['"])(${PATH}(?:${VQ})?)\\1`, 'gi'), (all, q, u) => q + versionRef(u, from) + q);

function rewriteHtml(text, from) {
  return outside(text, /(<!--[\s\S]*?-->)/, (part) => {
    // blocchi <script>/<style> interni
    part = part.replace(/(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi, (all, open, body, close) => {
      if (/\bsrc=/i.test(open)) return all.replace(/(\ssrc=)(["'])([^"']+)\2/i, (a, attr, q, v) => attr + q + versionRef(v.trim(), from) + q);
      if (/type=["']?importmap/i.test(open)) {
        return open + body.replace(new RegExp(`"(${PATH}(?:${VQ})?)"`, 'gi'), (a, u) => '"' + versionRef(u, from) + '"') + close;
      }
      return open + outside(body, /(\/\*[\s\S]*?\*\/)/, (b) => jsStrings(b, from)) + close;
    });
    part = part.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (all, open, body, close) => open + cssUrls(body, from) + close);
    // attributi (gli <script src> sono già stati trattati sopra)
    part = part.replace(/(<(?!script\b)[a-z][^>]*>)/gi, (tag) => tag
      .replace(/(\s(?:src|href|poster|data-src)=)(["'])([^"']+)\2/gi, (all, attr, q, v) => attr + q + versionRef(v.trim(), from) + q)
      .replace(/(\ssrcset=)(["'])([^"']+)\2/gi, (all, attr, q, v) =>
        attr + q + v.split(',').map((item) => item.replace(/^(\s*)(\S+)/, (a, sp, u) => sp + versionRef(u, from))).join(',') + q)
      .replace(/(\sstyle=)(["'])([^"']*)\2/gi, (all, attr, q, v) => attr + q + cssUrls(v, from) + q));
    return part;
  });
}

// elenco versioni dei modelli 3D dentro js/nc3d.js (tra il segnaposto e il punto e virgola)
function modelVersions(text) {
  return text.replace(/(\/\* @versioni-modelli[\s\S]*?\*\/\s*const MODEL_V = )\{[^}]*\}(;)/, (all, head, tail) => {
    const dir = path.join(ROOT, MODELS_DIR);
    const list = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.glb$/i.test(f)).sort() : [];
    const obj = {};
    for (const f of list) obj[f.replace(/\.glb$/i, '')] = version(path.join(dir, f));
    return head + JSON.stringify(obj) + tail;
  });
}

function rewrite(abs, text) {
  if (/\.html?$/i.test(abs)) return rewriteHtml(text, abs);
  if (/\.css$/i.test(abs)) return outside(text, /(\/\*[\s\S]*?\*\/)/, (p) => cssUrls(p, abs));
  return outside(modelVersions(text), /(\/\*[\s\S]*?\*\/)/, (p) => jsStrings(p, abs));
}

function version(abs) {
  if (memo.has(abs)) return memo.get(abs);
  if (busy.has(abs)) throw new Error('Riferimento circolare: ' + rel(abs));
  busy.add(abs);
  const buf = fs.readFileSync(abs);
  let data = buf;
  if (TEXT.test(abs)) {
    const before = buf.toString('utf8');
    const after = rewrite(abs, before);
    if (after !== before) {
      changed.push(rel(abs));
      if (!CHECK) fs.writeFileSync(abs, after);
    }
    data = after;
  }
  busy.delete(abs);
  const v = hash(data);
  memo.set(abs, v);
  return v;
}

// punto di partenza: le pagine .html nella cartella principale
const pages = fs.readdirSync(ROOT).filter((f) => /\.html?$/i.test(f)).sort();
for (const p of pages) {
  const abs = path.join(ROOT, p);
  const before = fs.readFileSync(abs, 'utf8');
  const after = rewriteHtml(before, abs);
  if (after !== before) {
    changed.push(p);
    if (!CHECK) fs.writeFileSync(abs, after);
  }
}

if (changed.length) process.stdout.write(changed.join('\n') + '\n');
if (CHECK) {
  if (changed.length) {
    process.stderr.write(`\n✗ Versioni non aggiornate in ${changed.length} file. Esegui: npm run versiona\n`);
    process.exit(1);
  }
  process.stderr.write('✓ Versioni aggiornate\n');
} else {
  process.stderr.write(changed.length ? `✓ Versioni aggiornate in ${changed.length} file\n` : '✓ Versioni già aggiornate\n');
}
