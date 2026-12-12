# New Connection — istruzioni di progetto

Sito statico (HTML, CSS, JS, Three.js, GSAP) pubblicato su **SiteGround** (`public_html`) e in anteprima su GitHub Pages.

## Cache e versionamento: regole obbligatorie

Il server (`.htaccess`) tiene in cache CSS/JS/font per 1 anno, immagini 30 giorni, `.glb`/`.wasm` 7 giorni; le pagine HTML non restano mai in cache. Un file modificato arriva ai visitatori di ritorno **solo se cambia il suo indirizzo**: per questo ogni file del sito è richiamato con `?v=<impronta del contenuto>`.

- **Mai scrivere o modificare a mano i `?v=`** né l'elenco `MODEL_V` in `js/nc3d.js`: li gestisce `scripts/versiona.mjs`.
- Dopo **qualsiasi** modifica a file in `css/`, `js/`, `assets/` o alle pagine `.html`: esegui `npm run versiona` (aggiorna impronte, import tra moduli e pagine), poi `npm run versioni:controlla` deve dire «Versioni aggiornate».
- Il commit lo fa comunque l'hook `pre-commit` (`.githooks/`): aggiorna le versioni e le aggiunge al commit. Il `pre-push` e GitHub Actions (`versioni.yml`) bloccano se qualcosa non è aggiornato. **Non usare mai `--no-verify`.** Se gli hook non sono attivi: `npm install` (o `git config core.hooksPath .githooks`).
- Nuovi riferimenti a file locali: scrivili normalmente (`assets/promo/x.webp`, `import './nc3d.js'`), lo script aggiunge la versione. Funziona per `src`, `href`, `srcset`, `poster`, importmap, `url()` nel CSS e negli stili, e per le stringhe JS che sono il percorso di un file esistente. Un percorso **composto a runtime** (es. `'assets/x/' + nome + '.webp'`) non viene versionato: evitalo, oppure aggiungi una mappa gestita dallo script come `MODEL_V`.
- **Modelli 3D**: basta sostituire o aggiungere il `.glb` in `assets/models/`, `MODEL_V` si aggiorna da solo.
- **Immagini e font**: stesso nome va bene (cambia l'impronta). Eccezione: `og-image.jpg` è richiamata con indirizzo assoluto per i social; se cambia, usare un nome nuovo.
- **Librerie in `js/vendor/`**: non si modificano. Per aggiornare una libreria (GSAP, Three.js, addon, decoder Draco) metterla in una **cartella o un file con nome nuovo** (es. `js/vendor/three-r180/`) e aggiornare i riferimenti: addon di Three.js e Draco si caricano per cartella e `?v=` non basta.
- `js/models3d.js` non è usato da nessuna pagina: non toccarlo e non eliminarlo senza chiedere.

## Pubblicazione su SiteGround

1. `npm run da-caricare` → aggiorna le versioni e crea la cartella `da-caricare/` con **solo** i file nuovi o modificati dall'ultimo caricamento (tag git `siteground`), già nelle loro sottocartelle, più `ELENCO.txt` (da non caricare) con l'elenco e gli eventuali file da cancellare dal server.
2. L'utente carica il contenuto di `da-caricare/` in `public_html` e svuota la cache dinamica di SiteGround.
3. Dopo la conferma dell'utente: `npm run caricato` (sposta il tag `siteground` sull'ultimo commit).

Quando dici all'utente cosa caricare, usa sempre l'elenco prodotto da `npm run da-caricare`, non un elenco a memoria.

Su SiteGround **NGINX Direct Delivery deve restare disattivato**: con Direct Delivery attivo nginx serve i file senza leggere `.htaccess` e le pagine HTML tornano in cache per 180 giorni. Il `robots.txt` online contiene anche `Crawl-delay: 10`, aggiunto sul server: se carichi `robots.txt` dal repository quella riga sparisce (avvisa l'utente).

## Test

- `npm run test:versioni` — test dello script di versionamento.
- `npx playwright test` — test del sito (Analytics, versionamento) su Chromium, Firefox, WebKit.
