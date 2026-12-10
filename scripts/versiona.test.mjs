/* Test dello script di versionamento: npm run test:versioni */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'versiona.mjs');
const run = (root, ...flags) => spawnSync(process.execPath, [SCRIPT, '--root=' + root, ...flags], { encoding: 'utf8' });

function site(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'versiona-'));
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), c);
  }
  return {
    root,
    read: (f) => fs.readFileSync(path.join(root, f), 'utf8'),
    write: (f, c) => fs.writeFileSync(path.join(root, f), c),
  };
}

const BASE = {
  'index.html': `<!DOCTYPE html><html><head>
<!-- commento: js/app.js e css/style.css non si toccano qui -->
<link rel="preload" href="assets/fonts/f.woff2" as="font">
<link rel="stylesheet" href="css/style.css?v=202611211800">
<link rel="canonical" href="https://example.com/">
<meta property="og:image" content="https://example.com/assets/og.jpg">
<script type="importmap">{"imports":{"three":"./js/vendor/three.js","three/addons/":"./js/vendor/addons/"}}</script>
</head><body>
<a href="servizi.html">Servizi</a>
<img src="assets/a.webp" srcset="assets/a.webp 1x, assets/b.webp 2x" alt="">
<div style="background:url(assets/b.webp)"></div>
<img src="assets/manca.webp" alt="">
<script src="js/vendor/lib.js"></script>
<script type="module" src="js/home.js?v=1"></script>
</body></html>`,
  'servizi.html': '<script type="module" src="js/home.js"></script>',
  'css/style.css': '/* url(../assets/fonts/f.woff2) nel commento */\n@font-face{src:url(../assets/fonts/f.woff2) format("woff2")}\n.x{background:url("../assets/b.webp")}\n.y{background:url(data:image/png;base64,AAAA)}',
  'js/home.js': "import { a } from './nc3d.js?v=202611181236';\nimport * as T from 'three';\nimport { G } from 'three/addons/loaders/G.js';\nconst t = 'testo con js/reviews.js dentro';\n",
  'js/nc3d.js': "/* @versioni-modelli: test */\nconst MODEL_V = {};\nexport const a = 1;\n",
  'js/vendor/lib.js': 'lib',
  'js/vendor/three.js': 'three',
  'js/inutile.js': "import './nc3d.js';",
  'assets/fonts/f.woff2': 'font',
  'assets/a.webp': 'A',
  'assets/b.webp': 'B',
  'assets/models/iphone.glb': 'glb1',
  'assets/models/mac.glb': 'glb2',
};

test('aggiunge ?v= a tutti i riferimenti locali e lascia stare il resto', () => {
  const s = site(BASE);
  const r = run(s.root);
  assert.equal(r.status, 0, r.stderr);
  const html = s.read('index.html');
  for (const f of ['assets/fonts/f.woff2', 'css/style.css', 'js/vendor/lib.js', 'js/home.js', 'assets/a.webp', 'assets/b.webp']) {
    assert.match(html, new RegExp(f.replace(/[./]/g, '\\$&') + '\\?v=[0-9a-f]{10}'), f);
  }
  assert.match(html, /"three":"\.\/js\/vendor\/three\.js\?v=[0-9a-f]{10}"/, 'importmap');
  assert.match(html, /"three\/addons\/":"\.\/js\/vendor\/addons\/"/, 'il prefisso degli addon resta com\'è');
  assert.match(html, /srcset="assets\/a\.webp\?v=\w{10} 1x, assets\/b\.webp\?v=\w{10} 2x"/);
  assert.match(html, /style="background:url\(assets\/b\.webp\?v=\w{10}\)"/);
  assert.match(html, /<!-- commento: js\/app\.js e css\/style\.css non si toccano qui -->/);
  assert.match(html, /href="https:\/\/example\.com\/"/);
  assert.match(html, /content="https:\/\/example\.com\/assets\/og\.jpg"/);
  assert.match(html, /href="servizi\.html"/);
  assert.match(html, /src="assets\/manca\.webp"/, 'file inesistente: invariato');
  const css = s.read('css/style.css');
  assert.match(css, /^\/\* url\(\.\.\/assets\/fonts\/f\.woff2\) nel commento \*\//);
  assert.match(css, /url\(\.\.\/assets\/fonts\/f\.woff2\?v=\w{10}\) format/);
  assert.match(css, /url\("\.\.\/assets\/b\.webp\?v=\w{10}"\)/);
  assert.match(css, /url\(data:image\/png;base64,AAAA\)/);
  const js = s.read('js/home.js');
  assert.match(js, /from '\.\/nc3d\.js\?v=[0-9a-f]{10}'/);
  assert.match(js, /from 'three'/);
  assert.match(js, /from 'three\/addons\/loaders\/G\.js'/);
  assert.match(js, /'testo con js\/reviews\.js dentro'/);
  assert.equal(s.read('js/inutile.js'), "import './nc3d.js';", 'file non richiamato dalle pagine: invariato');
});

test('preload del font e url() nel CSS hanno la stessa versione (nessun doppio download)', () => {
  const s = site(BASE);
  run(s.root);
  const pre = s.read('index.html').match(/fonts\/f\.woff2\?v=(\w{10})/)[1];
  const css = s.read('css/style.css').match(/fonts\/f\.woff2\?v=(\w{10})/)[1];
  assert.equal(pre, css);
});

test('elenco MODEL_V dei modelli 3D', () => {
  const s = site(BASE);
  run(s.root);
  const m = s.read('js/nc3d.js').match(/const MODEL_V = (\{[^}]*\});/);
  const obj = JSON.parse(m[1]);
  assert.deepEqual(Object.keys(obj), ['iphone', 'mac']);
  assert.match(obj.iphone, /^[0-9a-f]{10}$/);
});

test('una seconda esecuzione non cambia nulla e --check passa', () => {
  const s = site(BASE);
  run(s.root);
  const snap = s.read('index.html') + s.read('js/home.js') + s.read('css/style.css');
  const r = run(s.root);
  assert.equal(r.stdout, '');
  assert.equal(s.read('index.html') + s.read('js/home.js') + s.read('css/style.css'), snap);
  assert.equal(run(s.root, '--check').status, 0);
});

test('le modifiche si propagano lungo le dipendenze', () => {
  const s = site(BASE);
  run(s.root);
  const v = (f, re) => s.read(f).match(re)[1];
  const before = { nc3d: v('js/home.js', /nc3d\.js\?v=(\w+)/), home: v('index.html', /home\.js\?v=(\w+)/), css: v('index.html', /style\.css\?v=(\w+)/) };
  s.write('js/nc3d.js', s.read('js/nc3d.js') + '// modifica\n');
  const r = run(s.root);
  assert.deepEqual(r.stdout.trim().split('\n').sort(), ['index.html', 'js/home.js', 'servizi.html']);
  assert.notEqual(v('js/home.js', /nc3d\.js\?v=(\w+)/), before.nc3d);
  assert.notEqual(v('index.html', /home\.js\?v=(\w+)/), before.home);
  assert.equal(v('servizi.html', /home\.js\?v=(\w+)/), v('index.html', /home\.js\?v=(\w+)/));
  assert.equal(v('index.html', /style\.css\?v=(\w+)/), before.css, 'il CSS non è cambiato');
});

test('un modello 3D modificato cambia MODEL_V e quindi nc3d.js, home.js e le pagine', () => {
  const s = site(BASE);
  run(s.root);
  s.write('assets/models/mac.glb', 'glb2-nuovo');
  const r = run(s.root);
  assert.deepEqual(r.stdout.trim().split('\n').sort(), ['index.html', 'js/home.js', 'js/nc3d.js', 'servizi.html']);
});

test('--check segnala senza scrivere ed esce con 1', () => {
  const s = site(BASE);
  const before = s.read('index.html');
  const r = run(s.root, '--check');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /index\.html/);
  assert.equal(s.read('index.html'), before);
});
