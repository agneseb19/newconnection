#!/usr/bin/env node
/* =========================================================
   Quali file caricare su SiteGround dopo una modifica

   npm run da-caricare
     1. aggiorna le versioni ?v= (scripts/versiona.mjs);
     2. confronta i file del sito con l'ultima versione caricata
        (segnata dal tag git "siteground");
     3. crea la cartella da-caricare/ con SOLO i file nuovi o modificati,
        già nelle loro sottocartelle: si trascina il contenuto in public_html;
     4. elenca i file da cancellare a mano dal server, se ce ne sono.

   npm run caricato
     dopo il caricamento: sposta il tag "siteground" sull'ultimo commit
     (e lo invia a GitHub), così il prossimo elenco parte da qui.
   ========================================================= */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TAG = 'siteground';
const OUT = path.join(ROOT, 'da-caricare');
// file che vanno online (tutto il resto — test, script, documenti, .claude… — resta sul computer)
const SITO = /^([^/]+\.html?|\.htaccess|robots\.txt|sitemap\.xml|css\/.+|js\/.+|assets\/.+)$/;
const ESCLUSI = /(^|\/)(\.gitkeep|\.DS_Store)$/;

const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).trim();
const lines = (s) => s.split('\n').filter(Boolean);
const sito = (f) => SITO.test(f) && !ESCLUSI.test(f);

function hasTag() {
  try { git('rev-parse', '--verify', '--quiet', TAG + '^{commit}'); return true; } catch { return false; }
}

if (process.argv.includes('--fatto')) {
  const sporchi = lines(git('status', '--porcelain')).map((l) => l.slice(3)).filter(sito);
  if (sporchi.length) {
    console.error('✗ Ci sono modifiche ai file del sito non ancora salvate in un commit:\n  ' + sporchi.join('\n  '));
    console.error('Fai prima il commit, poi ripeti: npm run caricato');
    process.exit(1);
  }
  git('tag', '-f', TAG, 'HEAD');
  const remoto = spawnSync('git', ['push', '-f', 'origin', 'refs/tags/' + TAG], { cwd: ROOT, encoding: 'utf8' });
  console.log(`✓ Segnato come caricato su SiteGround: ${git('log', '-1', '--format=%h %s')}`);
  console.log(remoto.status === 0 ? '✓ Segno inviato anche a GitHub' : '! Segno non inviato a GitHub (rete?): riprova più tardi con npm run caricato');
  process.exit(0);
}

if (!hasTag()) {
  console.error(`✗ Manca il segno dell'ultimo caricamento (tag git "${TAG}").`);
  console.error(`Se il sito online corrisponde all'ultimo commit, esegui: npm run caricato`);
  process.exit(1);
}

// 1. versioni
const v = spawnSync(process.execPath, [path.join(ROOT, 'scripts/versiona.mjs')], { cwd: ROOT, encoding: 'utf8' });
if (v.status !== 0) { process.stderr.write(v.stderr); process.exit(1); }

// 2. differenze rispetto all'ultimo caricamento (anche modifiche non ancora in un commit)
const diff = lines(git('diff', '--name-status', '--no-renames', TAG, '--'));
const nuovi = lines(git('ls-files', '--others', '--exclude-standard'));
const carica = new Set(), cancella = new Set();
for (const l of diff) {
  const [st, f] = l.split('\t');
  if (!sito(f)) continue;
  (st === 'D' ? cancella : carica).add(f);
}
for (const f of nuovi) if (sito(f)) carica.add(f);

// 3. cartella da-caricare/
fs.rmSync(OUT, { recursive: true, force: true });
const elenco = [...carica].filter((f) => fs.existsSync(path.join(ROOT, f))).sort();
for (const f of elenco) {
  fs.mkdirSync(path.dirname(path.join(OUT, f)), { recursive: true });
  fs.copyFileSync(path.join(ROOT, f), path.join(OUT, f));
}
const del = [...cancella].sort();
const base = git('log', '-1', '--format=%h %ad %s', '--date=format:%d/%m/%Y', TAG);
const testo = [
  `File da caricare su SiteGround (in public_html), rispetto all'ultimo caricamento:`,
  `  ${base}`,
  '',
  ...(elenco.length ? elenco.map((f) => '  ' + f) : ['  (nessuno: il sito online è già aggiornato)']),
  ...(del.length ? ['', 'Da CANCELLARE dal server (non esistono più):', ...del.map((f) => '  ' + f)] : []),
  '',
  'Dopo il caricamento: svuota la cache dinamica di SiteGround, poi esegui  npm run caricato',
].join('\n');
if (elenco.length) fs.writeFileSync(path.join(OUT, 'ELENCO.txt'), testo + '\n');
console.log(testo);
if (elenco.length) console.log(`\n→ I file sono pronti nella cartella da-caricare/ (${elenco.length}). ELENCO.txt non va caricato.`);
if (lines(git('status', '--porcelain')).some((l) => sito(l.slice(3)))) {
  console.log('! Alcune modifiche non sono ancora in un commit: ricordati il commit prima di "npm run caricato".');
}
