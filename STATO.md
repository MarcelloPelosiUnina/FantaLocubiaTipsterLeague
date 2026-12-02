# Tipster League — stato dei lavori

Aggiornato il 2 dicembre 2026 (sera). La specifica è in [SPEC.md](SPEC.md), versione 2.
Questo file dice solo a che punto siamo.

## Cambio di rotta (2 dicembre, sera)

L'utente ha chiesto due cose:

1. **Tutto su GitHub**: sito su GitHub Pages e dati in file JSON nel repository. Niente più Google Sheet.
2. **Semplificare** il codice scritto finora (circa 9.800 righe) mantenendo le funzioni.

La versione Google Sheet + Apps Script è abbandonata. Il foglio che l'utente aveva creato non serve più.

## Decisioni in vigore

- Sito statico in `site/`, pubblicato su GitHub Pages da un workflow.
- Dati in `data/matches.json` (partite, quote, risultati) e `data/league.json` (giocatori, giocate).
- Le giocate si scrivono dal browser con l'API di GitHub. Serve un token, distribuito agli amici come
  **link d'invito** (`…/#invito=TOKEN`). Senza token il sito è in sola lettura. Il token non va mai nel repository.
- Quote e risultati li scarica una GitHub Action ogni 30 minuti. La chiave di The Odds API sta nel secret
  `ODDS_API_KEY`; il file locale `api` è in `.gitignore`.
- Login: nome più PIN di 4 cifre **generato dal sito** (così nessuno mette in un file pubblico un PIN che usa altrove).
- Senza `repo` in `site/config.js` il sito funziona in modalità locale con dati di esempio.
- Modo di lavorare: Claude progetta e rivede, il codice lo scrivono agenti Opus 5.5.

Queste scelte le ha fatte Claude per realizzare la richiesta; l'utente è stato informato del link d'invito
e del secret, ma non le ha ancora confermate una per una.

## Fatto e rivisto (versione 2)

Il codice è completo. Da circa 9.800 righe a circa 3.800 (documenti esclusi), con le stesse funzioni.

| Parte | File | Righe prima → dopo |
|---|---|---|
| Regole del gioco | `site/js/core/logic.js` | 869 → 378 |
| Fusione dati API e quando scaricare | `site/js/core/sync.js` | 206 → 85 |
| Dati su GitHub / locali, store | `site/js/core/store.js` | 590 → 221 |
| Login, PIN, invito | `site/js/core/auth.js` | 191 → 63 |
| Dati di esempio | `site/js/core/demo.js` | 197 → 111 |
| App | `site/js/app.js` | 575 → 322 |
| Schermate | `site/js/ui/views.js`, `dom.js` | 1.271 → 592 |
| Grafica | `site/css/style.css` | 1.540 → 684 |
| Script dell'Action | `scripts/aggiorna.mjs` | nuovo, 79 |
| Workflow | `.github/workflows/aggiorna.yml`, `pages.yml` | nuovi |
| Istruzioni | `README.md` | nuovo |
| Eliminati | `apps-script/`, `oddsapi.js` e i loro test | −1.505 |

Verifiche fatte:

- Test: 93 su 93 verdi (`node --test "tests/*.test.js"`), rilanciati dal revisore dopo ogni consegna.
- Regole riscritte uguali alle vecchie: confronto dell'agente su 1,6 milioni di casi, più prova del revisore
  sulle risposte vere dell'API.
- Script dell'Action eseguito dal revisore con The Odds API vera e GitHub simulato: scarica le 10 partite,
  scrive il file, non stampa la chiave, al secondo giro non richiama l'API. Crediti rimasti: 494 su 500.
- Interfaccia percorsa dall'agente in Edge (48 controlli, nessun errore di console) in modalità locale e con
  GitHub simulato: invito, sola lettura, registrazione con PIN, giocata, giocata tardiva annullata, risultato
  a mano. Il revisore ha letto `app.js`, `logic.js`, `store.js`, `sync.js`, lo script e i workflow, e ha
  guardato 7 schermate. `views.js` e `style.css` non sono stati letti riga per riga.

Decisioni aggiunte in revisione: quote ogni 6 ore; giocata dopo il calcio d'inizio annullata usando l'orario
di GitHub; partite rinviate seguite; controlli dei risultati diradati dopo 12 ore; senza token il sito si
aggiorna ogni 5 minuti (limite di 60 letture l'ora di GitHub).

## Non ancora verificato (possibile solo dopo la pubblicazione)

- Scritture vere nel repository dal browser con il token.
- I due workflow su GitHub. Le versioni delle action (`checkout@v7`, `setup-node@v7`, `configure-pages@v6`,
  `upload-pages-artifact@v5`, `deploy-pages@v5`) le ha controllate l'agente sulle pagine dei rilasci.
- Se l'annullamento di una giocata tardiva fallisce per rete, la giocata resta nel file: si vede dalla
  cronologia dei commit.

## Prossimo passo

Pubblicazione su GitHub, insieme all'utente (vedi sotto e `README.md`). Poi una prova reale: invito,
registrazione, una giocata, controllo dei commit in `data/league.json`.

## Cosa dovrà fare l'utente su GitHub

`gh` non è installato su questo PC; `git` sì.

1. Creare un repository **pubblico** e caricarci il progetto.
2. Settings → Secrets and variables → Actions: secret `ODDS_API_KEY` con il contenuto del file `api`.
3. Settings → Pages: sorgente «GitHub Actions».
4. Scrivere `repo: 'utente/repository'` in `site/config.js`.
5. Creare un token fine-grained limitato a quel repository, permesso *Contents: read and write*, e mandare
   agli amici il link d'invito.

## Cose da ricordare

- Verificato dal vivo il 2 dicembre: la chiave API funziona; usati 4 crediti, ne restavano 496 su 500.
- Under/Over 2.5: su alcune partite solo 3 bookmaker offrono quella linea, quindi la quota è una media di pochi.
- Non verificabile prima della pubblicazione: scritture vere nel repository, Action, Pages.
- Chi ha il token può scrivere in tutto il repository, codice del sito compreso. Accettabile fra amici, da dire nel README.
- `node --test tests/` non funziona con questa versione di Node: usare `node --test "tests/*.test.js"`.
- File temporanei (un riavvio può cancellarli) in
  `D:\Tesisti\TEMP\claude\7803614df9adf41c\0848b2a8-2437-408a-bd6e-88621a484155\scratchpad`:
  risposte vere dell'API (`odds.json`, `scores.json`), script che guida Edge (`ui-check\walk.mjs`) e screenshot
  della prima interfaccia (`ui-check\shots\`).
