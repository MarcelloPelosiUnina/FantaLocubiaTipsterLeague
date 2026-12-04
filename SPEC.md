# Tipster League — SPEC (versione 2: tutto su GitHub)

Gioco di pronostici sulla Serie A fra pochi amici. Ognuno gioca "unità" finte sulle partite
(1 X 2 oppure Under/Over 2.5), le quote arrivano da The Odds API, la classifica è il profitto
in unità. Nessun denaro vero.

## Intento

Deve **sembrare** un meccanismo serio (registrazione, login, quote bloccate alla giocata,
giocate chiuse al calcio d'inizio, storico, classifica) ma **essere banale dentro**: pochi amici,
non deve scalare, non deve resistere a un attaccante.

Questa versione sostituisce la precedente (Google Sheet + Apps Script) con due obiettivi:

1. **Tutto su GitHub**: sito su GitHub Pages, dati in file JSON dentro lo stesso repository.
2. **Semplificare**: il codice attuale è ~9.800 righe e iper-difensivo. Stesse funzioni per chi gioca,
   molto meno codice. Obiettivo indicativo: metà delle righe o meno.

## Come funziona

```
repository (pubblico)
├─ site/                      il sito statico, pubblicato su GitHub Pages
├─ data/matches.json          partite, quote, risultati  ← scritto dall'Action (e dagli admin a mano)
├─ data/league.json           giocatori e giocate        ← scritto dai browser degli amici
├─ scripts/aggiorna.mjs       scarica quote e risultati da The Odds API
└─ .github/workflows/
   ├─ aggiorna.yml            esegue lo script ogni 30 minuti
   └─ pages.yml               pubblica site/ quando cambia site/**
```

- **Lettura**: il browser legge i due JSON con l'API di GitHub (`GET /repos/{repo}/contents/{path}`).
  Funziona anche senza token (limite 60 richieste/ora per indirizzo IP).
- **Scrittura**: un sito statico non può scrivere nel repository da solo. Serve un token GitHub
  (fine-grained, solo questo repository, permesso *Contents: read and write*). Il proprietario lo distribuisce
  come **link d'invito**: `https://…github.io/…/#invito=TOKEN`. Aprendo il link il sito salva il token in
  `localStorage` e lo toglie dall'indirizzo. Senza token il sito è in **sola lettura**.
  Il token **non va mai scritto nel repository** (GitHub lo revocherebbe).
- **Quote e risultati**: li scarica l'Action, non il browser. La chiave di The Odds API sta nel secret
  `ODDS_API_KEY` del repository e non è più visibile a nessuno.
- **Storico**: ogni scrittura è un commit, quindi la cronologia di GitHub è il registro di tutto.
- **Modalità locale**: se `config.repo` è vuoto, gli stessi due "file" stanno in `localStorage`
  (prova, sviluppo, dati di esempio).

## Regole di semplificazione (valgono per tutto il codice)

- I dati li scrive solo il nostro codice. Si valida **ai confini** (risposte di The Odds API, input dei form)
  e basta: niente `isObj`/`toNum`/try-catch a tappeto, niente gestione di tipi sbagliati dentro la logica.
- Una funzione che non serve a una schermata o allo script si toglie. Niente opzioni "per il futuro".
- Niente astrazioni con un solo uso. Niente codice duplicato fra moduli.
- I test coprono le **regole del gioco** e i casi limite veri (pareggio, void, parità in classifica,
  ora legale, conflitto di scrittura), non l'input malformato.
- Commenti in italiano, brevi, solo dove spiegano un perché.

## Vincoli

- `site/` è statico: ES modules nativi, nessun build, nessuna dipendenza, nessuna risorsa esterna.
- Node 22+ per script e test, nessuna dipendenza npm (`fetch` globale, `node --test`).
- Interfaccia in italiano, fuso Europe/Rome, uso principale da telefono.
- Il file `api` nella radice contiene la chiave: è in `.gitignore` e non va mai letto, copiato o stampato.

## Non-obiettivi

Sicurezza vera, recupero PIN, notifiche, multi-lega, altri campionati, scommesse multiple, altri mercati, offline.

## Modello dati

```js
Match  = { id, home, away, commence /*ISO UTC*/,
           status: 'scheduled' | 'finished' | 'void',
           score: { home, away } | null,
           odds: { h2h: { home, draw, away } | null, totals: { line, over, under } | null } }

Bet    = { id /* `${playerId}__${matchId}` */, playerId, playerName, matchId,
           market: 'h2h' | 'totals', pick, line, stake, odds, placedAt, updatedAt }

Player = { id /*slugify(name)*/, name, pinHash, createdAt }
```

`data/matches.json` = `{ oddsFetchedAt, scoresFetchedAt, matches: [Match] }`
`data/league.json`  = `{ players: [Player], bets: [Bet] }`

JSON compatto con una partita/giocatore/giocata per riga, così i diff dei commit sono leggibili.
`commenceMs` non esiste più: si usa `Date.parse(match.commence)`.

Una giocata per giocatore per partita, modificabile fino al calcio d'inizio (stesso `id`, `placedAt` conservato).
Una giocata con `updatedAt >= commence` della partita non conta (filtro in lettura, in `store.load`).

## Configurazione — `site/config.js` (letto dal sito e dallo script)

```js
export default {
  leagueName: 'Tipster League',
  repo: '',                // 'utente/repository'. Vuoto = modalità locale
  branch: 'main',
  admins: [],              // playerId che possono inserire risultati a mano; [] = chiunque sia entrato
  minStake: 1, maxStake: 10,
  // usati solo dallo script
  sport: 'soccer_italy_serie_a', regions: 'eu',
  totalsLine: 2.5,
  preferredBookmakers: [], // [] = media dei bookmaker
  oddsEveryHours: 6,       // ogni aggiornamento quote costa 2 crediti (500 gratis al mese)
  scoresEveryMinutes: 60,
  lookaheadDays: 8,
  matchDurationMinutes: 110,
};
```

## Moduli

### `site/js/core/logic.js` — regole pure (semplificare, obiettivo ≤ ~400 righe)

Esportazioni da mantenere, con queste firme:

```js
slugify(name)
normalizeEvent(apiEvent) -> { id, home, away, commence } | null
extractOdds(apiEvent, cfg) -> { h2h, totals }          // bookmaker preferito, altrimenti media
normalizeScore(apiEvent) -> { id, completed, score } | null
matchPhase(match, now, durationMin = 110) -> 'upcoming'|'live'|'awaiting'|'finished'|'void'
getOdds(match, market, pick) -> quota | null
canBet(match, market, now)
validateBet(input, match, now, cfg) -> { ok } | { ok:false, error /*italiano*/ }
buildBet(input, match, now, existingBet) -> Bet
settleBet(bet, match) -> { outcome: 'pending'|'won'|'lost'|'void', profit }
potentialProfit(stake, odds)
groupRounds(matches) -> [{ id, label, start, end, matchIds }]
currentRound(rounds, matches, now)
computeStandings(bets, matches, { matchIds }?) -> righe con rank, profit, staked, yield, won, lost, void, pending, form
playerHistory(playerId, bets, matches) -> [{ bet, match, outcome, profit, cumulative }]
staleMatches(matches, now)                              // scheduled iniziate da più di 3 giorni
formatKickoff, formatDay, formatUnits, formatOdds, pickLabel, pickLongLabel, round2
```

`now` è sempre un numero (epoch ms). Somme di denaro in centesimi interi.
Si tolgono `oddsTtlMs`, `needsOddsRefresh`, `needsScores` (ora decide lo script) e tutta la difesa da input malformati.
Le regole di gioco non cambiano: `groupRounds` (max 10 partite, squadra ripetuta o buco ≥ 3 giorni aprono
una nuova giornata), over/under con gol == linea → void, rank condiviso a parità di profitto e yield.

### `site/js/core/sync.js` — puro (≤ ~120 righe)

```js
mergeOdds(matches, apiEvents, now, cfg) -> { matches, changed /*boolean*/ }
mergeScores(matches, apiScores)         -> { matches, changed }
whatToFetch(file, now, cfg)             -> { odds: boolean, scores: boolean }
```

- `mergeOdds`: evento nuovo non iniziato → aggiunto `scheduled`. Partita esistente `scheduled` che l'API dà con
  orario **futuro** → aggiorna orario e quote (un mercato non più completo conserva le quote precedenti);
  vale anche se l'orario salvato è già passato: è una **partita rinviata**. Evento con orario non futuro,
  o partita finita/annullata → non si tocca.
- `mergeScores`: solo partite `scheduled` con evento `completed` e punteggio completo → `finished`.
- `whatToFetch`: quote se `oddsFetchedAt` manca o è più vecchio di `oddsEveryHours`. Risultati se esiste una
  partita `scheduled` finita sul campo (inizio + durata ≤ adesso) e iniziata da meno di 3 giorni, e
  `scoresFetchedAt` manca o è più vecchio dell'intervallo: `scoresEveryMinutes` se una di quelle partite è
  iniziata da meno di 12 ore, altrimenti 12 ore (una partita rimasta senza risultato non deve bruciare crediti).

In `logic.js`, `settleBet` tratta come `pending` una partita `finished` senza `score` (file corretto a mano male):
il sito non deve andare in errore.

### `site/js/core/store.js` (≤ ~220 righe)

Un'astrazione sola, il "file JSON con versione", in due implementazioni:

```js
createGithubFiles({ repo, branch, token, fetch }) 
createLocalFiles({ storage })
// entrambe:
files.read(path)                      -> { ok, data, sha } | { ok:false, error }   // file mancante: data null, sha null
files.write(path, data, sha, message) -> { ok, time } | { ok:false, error }        // error: 'conflict'|'auth'|'network'
```

`time` è l'orario ISO della scrittura secondo il backend: per GitHub è `commit.committer.date` nella risposta
del `PUT` (orologio di GitHub), per il backend locale è `now()`.

GitHub: `GET`/`PUT https://api.github.com/repos/{repo}/contents/{path}?ref={branch}`, contenuto in base64
(UTF-8 corretto per i nomi accentati), header `Authorization: Bearer` solo se c'è il token.
`PUT` 409/422 → `'conflict'`; 401/403/404 in scrittura → `'auth'`. File oltre 1 MB (contenuto vuoto nella
risposta): rileggere con `Accept: application/vnd.github.raw+json`.

```js
createStore({ files })
store.load()                         -> { ok, players /*senza pinHash*/, matches, bets /*valide*/ } | { ok:false, error }
store.register(name)                 -> { ok, session, pin } | { ok:false, error }
store.login(name, pin)               -> { ok, session }      | { ok:false, error }
store.placeBet(bet, session, match)  -> { ok }               | { ok:false, error }
store.saveResult(matchId, result)    -> { ok }               | { ok:false, error }   // result: { home, away } | 'void'
```

Ogni scrittura è leggi → modifica → scrivi, e su `'conflict'` si riprova (max 3 volte) rileggendo.
Gli `error` verso l'app sono messaggi in italiano pronti da mostrare
(es. `'auth'` → «Per giocare serve il link d'invito della lega.»).
`placeBet` verifica che il giocatore esista e che `session.pinHash` coincida.

**Chiusura al calcio d'inizio (regola ferma: non si gioca una partita già iniziata).** Tre livelli:

1. l'interfaccia toglie le caselle quota e `validateBet` rifiuta, con l'orologio del telefono;
2. `placeBet`, dopo aver scritto, confronta il `time` della scrittura (orologio di GitHub) con `match.commence`:
   se `time >= commence` la giocata è tardiva, quindi la annulla subito con una seconda scrittura (ripristina la
   giocata precedente su quella partita, o la toglie se non c'era) e ritorna
   «La partita è già iniziata: i pronostici sono chiusi.» Così spostare indietro l'orologio del telefono non serve;
3. `store.load` scarta comunque le giocate con `updatedAt >= commence`.

### `site/js/core/auth.js` (≤ ~70 righe)

- Nome: 1–24 caratteri con slug non vuoto. L'id è lo slug.
- **Il PIN lo genera il sito** alla registrazione (4 cifre casuali, `crypto.getRandomValues`) e lo mostra una volta:
  «Il tuo PIN è 4821: ti serve per entrare da un altro dispositivo.» Nessuno sceglie un PIN, quindi nessuno
  riusa quello del bancomat in un file pubblico.
- `pinHash = hex(SHA-256(`${id}:${pin}`))` con `crypto.subtle` (niente implementazione di riserva).
- Sessione `{ playerId, playerName, pinHash }` in `localStorage['tl.session']`; token d'invito in `localStorage['tl.token']`.
- PIN perso: il proprietario svuota `pinHash` di quel giocatore in `data/league.json` e il giocatore si
  **ri-registra** con lo stesso nome. Registrare un nome esistente con `pinHash` vuoto assegna un nuovo PIN
  e conserva le giocate; con `pinHash` presente dà «nome già preso».

### `site/js/core/demo.js` (≤ ~120 righe)

`buildDemo(now)` → i due file (`matches`, `league`) con una giornata conclusa, una in arrivo, 4 giocatori
(PIN `0000`) con giocate. `loadDemo(files, now)` li scrive. Solo modalità locale. Deterministico.

### `scripts/aggiorna.mjs` (≤ ~80 righe)

Variabili d'ambiente: `ODDS_API_KEY`, `GITHUB_TOKEN`, `GITHUB_REPOSITORY`. Importa `site/config.js`,
`sync.js` e `createGithubFiles`. Legge `data/matches.json` → `whatToFetch` → scarica → fonde → scrive
(con riprova su conflitto) solo se serve. Le chiamate a The Odds API stanno qui:

- `GET https://api.the-odds-api.com/v4/sports/{sport}/odds?apiKey=&regions=&markets=h2h,totals&oddsFormat=decimal&dateFormat=iso&commenceTimeTo={adesso + lookaheadDays, YYYY-MM-DDTHH:MM:SSZ}`
- `GET …/scores?apiKey=&daysFrom=3&dateFormat=iso`

Stampa cosa ha fatto e i crediti rimasti (header `x-requests-remaining`), mai la chiave.
Errore dell'API: messaggio e uscita 0 senza scrivere `…FetchedAt`, tranne 401/429 che aggiornano
`…FetchedAt` per non riprovare ogni mezz'ora. Crea `data/matches.json` e `data/league.json` se mancano.

### Workflow

- `aggiorna.yml`: `schedule: '*/30 * * * *'` + `workflow_dispatch`; `permissions: contents: write`;
  `concurrency` per non sovrapporsi; Node 22; `node scripts/aggiorna.mjs`.
- `pages.yml`: su push a `main` con `paths: ['site/**']` + `workflow_dispatch`; pubblica `site/` con
  `actions/upload-pages-artifact` e `actions/deploy-pages`.

### Interfaccia — `site/index.html`, `css/style.css`, `js/app.js`, `js/ui/views.js`, `js/ui/dom.js`

Esiste già una prima versione (non rivista) scritta per l'architettura precedente: va adattata e snellita,
non rifatta da zero. Schermate e aspetto restano quelli sotto.

Ciclo: al caricamento, ogni 2 minuti se la pagina è visibile, e al ritorno in primo piano → `store.load()` → render con `morph`.
Il browser non chiama più The Odds API. "Adesso" è `Date.now()`.
Navigazione: `#/giornata`, `#/giornata/{roundId}`, `#/classifica`, `#/storico`, `#/storico/{playerId}`, `#/regole`.

Intestazione: nome della lega, giocatore collegato con «Esci», oppure «Entra». Avvisi discreti:
modalità locale («i dati restano su questo dispositivo») e sola lettura («per giocare apri il link d'invito»).

1. **Giornata** (predefinita `currentRound`), frecce precedente/successiva, partite raggruppate per giorno.
   Ogni partita: squadre, orario, stato (da giocare / in corso / in attesa del risultato / finale con punteggio / annullata).
   - Da giocare: cinque caselle quota (1, X, 2, Under 2.5, Over 2.5). Toccandone una si apre la schedina sotto
     la partita: scelta, quota, puntata 1–10 con − / +, vincita potenziale, «Gioca» o «Cambia giocata».
     Senza login il pulsante porta al login.
   - La propria giocata è evidenziata, con esito e profitto quando chiusa.
   - Giocate altrui: prima del calcio d'inizio solo «N hanno giocato»; dopo, chi ha giocato cosa e a che quota, con esito.
   - Partita in `staleMatches`: gli admin vedono «Inserisci risultato» (gol casa, gol ospite, oppure «Annulla partita»).
2. **Classifica**: «Generale» o singola giornata. Posizione, nome, profitto, yield %, vinte-perse-nulle, forma (ultime 5).
   Riga propria evidenziata; toccando un nome si apre il suo storico.
3. **Storico**: riepilogo, grafico SVG del profitto cumulato, elenco giocate dalla più recente.
   Nello storico di un altro, le sue giocate su partite non iniziate sono nascoste.
4. **Regole**: testo breve.
5. **Entra / Registrati**: Entra = nome + PIN; Registrati = solo nome, poi il sito mostra il PIN assegnato.

Stati vuoti con testo utile (in modalità locale: «Carica dati di esempio»; `?demo=1` li carica se il database è vuoto).
Errori di rete con messaggio e «Riprova»; messaggi con `aria-live`. I nomi reali dell'API sono lunghi
("Inter Milan", "Atalanta BC"): a 390 px niente overflow orizzontale.

**Aspetto: la schedina del bar.** Carta avorio, inchiostro scuro, numeri in monospace tabulare, caselle quota
che si "riempiono" come un segno a penna, verde campo unico accento, rosso solo per le perdite. Tema scuro
automatico. Solo font di sistema. Prima il telefono (390 px), massimo ~720 px, barra di navigazione in basso
su telefono. Bersagli ≥ 44 px, focus visibile, contrasto AA, `prefers-reduced-motion`.

## Annullare una giocata (aggiunta del 4 dicembre 2026, con la lega già in corso)

Chi ha giocato può **annullare la propria giocata fino al calcio d'inizio**, con la stessa regola ferma delle
giocate: dopo l'inizio non si annulla più, nemmeno spostando l'orologio del telefono.

- **Store**: `store.cancelBet(betId, session, match) -> { ok } | { ok:false, error }`. Toglie la giocata da
  `data/league.json` (commit «Giocata annullata: Mario, Inter–Milan»). Controlli come `placeBet`: giocatore
  esistente e `pinHash` della sessione coincidente; giocata inesistente → «Non c'è nessuna giocata da annullare:
  ricarica la pagina.». Poi l'orario del commit (orologio di GitHub): se `time >= commence` l'annullamento è
  tardivo, quindi la giocata si **rimette** subito com'era (commit «Annullamento tardivo respinto: …») e si
  risponde «La partita è già iniziata: la giocata non si può più annullare.».
  `placeBet` e `cancelBet` condividono la stessa funzione interna (scrivi, controlla l'orario, ripristina).
- **Interfaccia**: nel riquadro «La tua giocata» di una partita ancora da giocare, un pulsante discreto
  «Annulla giocata». Toccandolo compare la conferma nello stesso riquadro («Annullare la giocata?» con
  «Sì, annulla» e «No»), come per l'annullamento di una partita. Riuscito: avviso «Giocata annullata: Casa–Ospite.»
  e ricarica. Il pulsante non c'è dopo il calcio d'inizio (il ridisegno ogni 30 s lo toglie), in sola lettura e
  per le giocate altrui. Dopo l'annullamento si può giocare di nuovo la stessa partita.
- **Regole**: una riga che dice che la giocata si può cambiare o annullare fino al calcio d'inizio.
- **Dati**: nessun campo nuovo; i file `data/*.json` già in uso restano validi.

## Da eliminare

`apps-script/`, `tests/appsscript.test.js`, `site/js/core/oddsapi.js`, `tests/oddsapi.test.js`,
il backend foglio, il registro giocate append-only, `clockOffsetMs`, i TTL lato browser, `oddsApiKey` e `sheetUrl` in config.

## Verifica

- `node --test "tests/*.test.js"` verde (dalla radice).
- `node scripts/aggiorna.mjs` provato con `fetch` finto nei test (funzione principale esportata e iniettabile).
- Sito servito in locale e percorso in modalità locale con i dati di esempio, a 390 px, tema scuro e 1280 px, console senza errori.
- Verificabile solo dopo la pubblicazione: scritture vere nel repository con il token, Action e Pages.
