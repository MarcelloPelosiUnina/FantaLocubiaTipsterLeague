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

Sicurezza vera, recupero PIN, notifiche, multi-lega, altri campionati, scommesse multiple, offline. Mercati che non si chiudono dal risultato finale (primo tempo, angoli, cartellini, marcatori).

## Modello dati

```js
Match  = { id, home, away, commence /*ISO UTC*/,
           status: 'scheduled' | 'finished' | 'void',
           score: { home, away } | null,
           odds: { h2h: { home, draw, away } | null, totals: { line, over, under } | null } }

Bet    = { id /* `${playerId}__${matchId}` */, playerId, playerName, matchId,
           market: 'h2h' | 'totals' | … (vedi «Più mercati»), pick, line, stake, odds, placedAt, updatedAt }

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
getOdds(match, market, pick, line?) -> quota | null
canBet(match, sel, now)                 // sel = { market, pick, line }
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

## Più mercati (aggiunta dell'11 dicembre 2026, con la lega in corso)

Obiettivo dell'utente: il maggior numero possibile di tipi di scommessa oltre a 1X2 e Under/Over 2.5.

### Cosa offre l'API (verificato con chiamate vere su Como–Bologna, regione `eu`)

| Mercato API | Bookmaker | Si può chiudere dal risultato finale? | Scelta |
|---|---|---|---|
| `h2h`, `totals` 2.5 | 25, 18 | sì | già presenti |
| `double_chance` | 5 | sì | **sì, ma calcolata da 1X2** (0 crediti; sui dati veri la calcolata è 1,5–3% sotto la media reale) |
| `draw_no_bet` | 2 | sì (pareggio = rimborso) | **sì, calcolata da 1X2** (0 crediti) |
| `btts` | 4 | sì | **sì** |
| `alternate_totals` (0.5 … 7.5) | 6 | sì | **sì**, linee .0 e .5 |
| `alternate_spreads` (handicap) | 4 | sì | **sì**, linee .0 e .5 con \|linea\| ≥ 1 |
| `correct_score` | 2 | sì | supportato, ma **non attivo** (scelta dell'utente, budget) |
| `team_totals`, `alternate_team_totals` | 1 | sì | no: un solo bookmaker, 2 crediti per poche linee |
| primo tempo (`h2h_3_way_h1`, `totals_h1`, `btts_h1`, …), `halftime_fulltime` | 1–2 | **no** | no: `/scores` dà solo il risultato finale |
| calci d'angolo, cartellini, marcatori | 1–2 | **no** | no: l'API non dà quei dati a fine partita |

### Budget crediti (vincolo dell'utente: i mercati devono stare nei 500 crediti al mese, per tutte le partite)

I mercati aggiuntivi si scaricano **una partita alla volta** (`/events/{id}/odds`), **una volta sola per partita**
(a meno di 48 ore dal calcio d'inizio), e costano 1 credito per mercato restituito.

| Voce | Caso peggiore (Action puntuale, mese da 31 giorni e 5 giornate) | Misurato (2–11 dicembre) |
|---|---|---|
| Quote 1X2 + U/O: 2 crediti ogni 6 ore | 248 | ~120 al mese: GitHub esegue l'Action ~2 volte al giorno, non ogni 30 minuti |
| Risultati: 2 crediti a chiamata, ~10 per giornata | 100 | ~50 al mese |
| **Base** | **~350** | **~165** |
| Rimasti per i mercati aggiuntivi | ~150 | ~335 |
| Ogni mercato aggiuntivo: 1 credito × 50 partite | 50 | 40–50 |

Quindi: **3 mercati a pagamento** (150 crediti) stanno nei 500 anche nel caso peggiore; il quarto no.
Scelta dell'utente (11 dicembre): `btts` (Gol / No gol), `alternate_totals`, `alternate_spreads`.
`correct_score` (risultato esatto) resta **supportato dal codice ma fuori dalla configurazione**: costa come gli
altri (1 credito a partita, +40–50 al mese), quindi è uno scambio alla pari con uno dei tre.
Doppia chance e pareggio rimborsato sono calcolati dall'1X2: 0 crediti.
Scartato: calcolare gli altri mercati dal risultato esatto (provato sui dati veri: 1X2 ricostruito 1,65/4,42/4,41
contro 1,57/4,01/5,73 reale; Over 3.5 a 2,36 contro 2,90). Troppo lontano dalle quote vere.

Protezione: se i crediti rimasti scendono sotto `extraReserve` (100) lo script salta i mercati aggiuntivi, così
quote e risultati non restano mai senza crediti.

### Dati (compatibili con quelli già salvati)

```js
match.odds = {
  h2h, totals,                 // invariati
  extra: {                     // assente finché non scaricato
    fetchedAt,                 // ISO
    btts:    { yes, no } | null,
    totals:  [{ line, over, under }],   // linee diverse da cfg.totalsLine, crescenti
    spreads: [{ line, home, away }],    // line = handicap della squadra di CASA (l'ospite ha −line), crescenti
    score:   { '1-0': 8.15, ... },      // 'golCasa-golOspite'
  },
}
data/matches.json: in più `creditsRemaining` (numero, dall'header x-requests-remaining dell'ultima chiamata)
```

Giocata: stessi campi. `market` ∈ `h2h | totals | dc | dnb | btts | spreads | score`.

| market | pick | line | vince se | nulla (rimborso) se |
|---|---|---|---|---|
| `h2h` | `home` `draw` `away` | null | come oggi | |
| `totals` | `over` `under` | linea | come oggi | gol totali = linea |
| `dc` | `1x` `12` `x2` | null | esce uno dei due segni | |
| `dnb` | `home` `away` | null | vince la squadra | pareggio |
| `btts` | `yes` `no` | null | segnano entrambe / non entrambe | |
| `spreads` | `home` `away` | handicap della casa | (gol casa + line) − gol ospite > 0 per `home`, < 0 per `away` | = 0 |
| `score` | `'2-1'` | null | risultato esatto | |

Resta **una giocata per giocatore per partita** (id `giocatore__partita`): con più mercati si sceglie su quale puntare.
Le 69 giocate già salvate (`h2h`, `totals` con `line: 2.5`) devono dare gli stessi esiti di prima.

Quote calcolate da `h2h` (round2, offerte solo se > 1), sempre disponibili se c'è l'1X2:
`dc.1x = 1/(1/home + 1/draw)`, `dc.12 = 1/(1/home + 1/away)`, `dc.x2 = 1/(1/draw + 1/away)`,
`dnb.home = home·(1 − 1/draw)`, `dnb.away = away·(1 − 1/draw)`.

### logic.js

```js
extractExtraOdds(apiEvent, cfg) -> { btts, totals, spreads, score }
  // risposta di /events/{id}/odds. Per ogni esito: bookmaker preferito altrimenti media, come extractOdds.
  // btts: coppia Yes/No dello stesso bookmaker. totals/spreads: coppia completa dello stesso bookmaker sulla
  // stessa linea; solo linee .0 e .5; totals esclude cfg.totalsLine; spreads solo |line| >= 1.
  // Filtro di qualità (revisione dell'11 dicembre, sui dati veri le medie di 1 solo bookmaker erano incoerenti:
  // Over 5 a 10,18 contro Over 5.5 a 8,22): per btts, ogni linea e ogni risultato esatto servono ALMENO 2
  // bookmaker completi, a meno che la quota venga da un bookmaker preferito; e una linea si tiene solo se
  // entrambe le quote sono >= 1,05 (sotto, la vincita è quasi zero). extractOdds (1X2 e U/O 2.5) non cambia.
  // Coerenza fra linee: salendo di linea Over deve salire e Under scendere (handicap: ospite sale, casa scende);
  // la linea che contraddice l'ultima tenuta si scarta (Parma–Fiorentina vera: Over 5 a 9,53, Over 5.5 a 8,86).
  // score: nomi dell'API "Como:1|Bologna:2" -> '1-2' (casa-ospite) usando home_team/away_team; media per risultato.
getOdds(match, market, pick, line?) -> quota | null      // totals senza line = linea principale, come oggi
moreMarkets(match) -> [{ market, title, options: [{ market, pick, line, odds }] }]
  // gruppi oltre le cinque caselle principali, in quest'ordine, solo se hanno opzioni:
  // dc «Doppia chance», dnb «Pareggio rimborsato», btts «Gol / No gol», totals «Under/Over, altre linee»,
  // spreads «Handicap», score «Risultato esatto» (ordinato: vittorie casa, pareggi, vittorie ospite; poi per gol)
validateBet(input, …)   // input.line facoltativo; scelta e linea devono esistere nella partita (getOdds != null)
buildBet(input, …)      // line: input.line ?? linea principale per totals; obbligatoria per spreads; null per gli altri
settleBet(bet, match)   // tabella sopra
pickLabel(sel, match), pickLongLabel(sel, match)   // sel = { market, pick, line }: una giocata o un'opzione
```

Etichette (corta → lunga): `1X` → «Doppia chance 1X (Como o pareggio)»; `1 rimb.` → «Como, pareggio rimborsato»;
`Gol` / `No gol` → «Gol: segnano entrambe» / «No gol: almeno una non segna»; `Over 3.5` → «Over 3.5 gol»;
`Como −1` / `Bologna +1` → «Handicap Como −1» (segno meno vero, + esplicito; l'ospite mostra −line);
`2-1` → «Risultato esatto Como 2–1 Bologna». Quelle di h2h e totals restano come oggi.

### sync.js e script

- `mergeOdds` deve **conservare `odds.extra`** quando aggiorna 1X2 e Under/Over (oggi lo perderebbe).
- `mergeExtra(matches, matchId, apiEvent, now, cfg) -> { matches, changed }`: scrive `odds.extra` con `fetchedAt`.
- `whatToFetch(file, now, cfg)` restituisce anche `extras: [matchId]`: partite `scheduled` non iniziate, a meno di
  `cfg.extraHoursBefore` ore dal calcio d'inizio, con `odds.extra` assente, oppure vuoto (nessun mercato) e
  `fetchedAt` più vecchio di 12 ore. Lista vuota se `cfg.extraMarkets` è vuoto o se `file.creditsRemaining`
  è un numero minore di `cfg.extraReserve`. Al massimo 10 per giro, le più vicine al calcio d'inizio prima.
- Script: dopo quote e risultati, per ogni partita in `extras` chiama
  `GET …/sports/{sport}/events/{id}/odds?apiKey=&regions=&markets={extraMarkets}&oddsFormat=decimal&dateFormat=iso`.
  Errore di rete o 5xx: quella partita si riprova al giro dopo. 401/429: basta mercati aggiuntivi per questo giro.
  404/422 (evento sparito): `extra` vuoto con `fetchedAt`. Aggiorna `creditsRemaining` a ogni risposta dell'API.
  Una sola scrittura del file a fine giro, come oggi. Commit: «Aggiornamento: quote, risultati e altri mercati»
  (solo le parti fatte).
- `config.js`: `extraMarkets: ['btts', 'alternate_totals', 'alternate_spreads']` (vedi budget; `correct_score` è ammesso),
  `extraHoursBefore: 48`, `extraReserve: 100`, con commento per non tecnici (crediti).

### Interfaccia

- Le cinque caselle restano. Sotto, per le partite da giocare, un pulsante «Altre scommesse (N)» apre un pannello
  (uno alla volta) con i gruppi di `moreMarkets`: caselle per dc, dnb, btts; righe «linea | Under | Over» per le
  altre linee; righe «casa (handicap) | ospite (handicap)» per l'handicap; griglia per il risultato esatto.
  Toccando una casella si apre la stessa schedina di oggi (scelta lunga, quota, puntata, vincita).
- Se la propria giocata è su un mercato del pannello, la casella è segnata e il riquadro «La tua giocata» usa
  l'etichetta lunga. Elenchi delle giocate altrui e storico usano `pickLabel`.
- Senza `odds.extra`: nel pannello ci sono doppia chance e pareggio rimborsato, più la nota
  «Altre quote arrivano a meno di 48 ore dalla partita».
- Stato: `state.more` = id della partita col pannello aperto (o null); `state.slip` = `{ matchId, market, pick, line }`.
  `line` è un NUMERO (da `data-line` con `Number`) e va passata a `validateBet`/`buildBet`; il tocca-e-richiudi e la
  casella «selezionata» confrontano mercato, scelta e linea.
- Storico: etichetta corta in grassetto («**1** a 1,62, 5 unità») anche per le giocate vecchie.
- Sotto «Under/Over, altre linee» una riga spiega il rimborso sulle linee intere.
- Regole: un paragrafo sui nuovi mercati e sui rimborsi (pareggio rimborsato, handicap e Under/Over a linea intera),
  e una riga che dice che le quote delle altre scommesse si scaricano una volta sola, circa due giorni prima.
- Dati di esempio (`demo.js`): le partite in arrivo hanno `odds.extra`, e qualche giocata sui mercati nuovi.

## Multigol casa e ospite (aggiunta del 12 dicembre 2026)

Richiesta dell'utente: multigol casa e multigol ospite, con tutte le fasce tipiche. Nessuna API gratuita li dà
(The Odds API ha i gol per squadra da un solo bookmaker, due linee a squadra), quindi le quote si **stimano** da
1X2 e Under/Over principale già scaricati: **0 crediti**, il budget non cambia.

### Modello (puro, deterministico, in `logic.js`)

```
S      = 1/home + 1/draw + 1/away                      // margine dell'1X2
p1, p2 = (1/home)/S, (1/away)/S                        // probabilità senza margine
pOver  = (1/over) / (1/over + 1/under)                 // sulla linea principale (.5)
T      : bisezione, P(Poisson(T) > linea) = pOver                          // gol attesi totali
s      : bisezione, P(casa vince) − P(ospite vince) = p1 − p2              // quota di T della casa
         con gol indipendenti Poisson(T·s) e Poisson(T·(1−s)), risultati 0..10
p(fascia lo-hi) = Σ Poisson(λ squadra, k), k = lo..hi
quota  = round2( 1 / (p · S) ), offerta solo se 1,05 ≤ quota ≤ 6
```

40 passi per bisezione (T in [0,05; 10], s in [0,01; 0,99]). Riferimento in Python, già provato:
`scratchpad\c1\model.py` (funzione `fit`).

Perché il tetto a 6: verifica sulle 7 partite vere del 12 dicembre, confrontando il modello con le quote vere di
Gol/No gol e delle altre linee Under/Over. Vicino al centro il modello è buono (Gol +1…+4%, Over 1.5 −1…−2%,
Over 3.5 +1…+8%; gol per squadra di Pinnacle su Como–Bologna ±4%); sulle code regala (Over 4.5 +13…+26%,
Over 5.5 +70…+87%). Le fasce improbabili quindi non si quotano.

### Dati e regole

- `market`: `mgh` (multigol casa), `mga` (multigol ospite). `pick` ∈ `1-2 1-3 1-4 1-5 2-3 2-4 2-5 3-4 3-5 4-5`.
  `line: null`. Vince se i gol di quella squadra sono dentro la fascia, estremi compresi; nessun rimborso.
- Servono sia `odds.h2h` sia `odds.totals`; senza uno dei due il mercato non c'è.
- Le quote seguono l'1X2 e l'Under/Over (ogni 6 ore); nella giocata resta la quota del momento, come sempre.
- Etichette: corta «MG Como 1-3», lunga «Multigol Como: da 1 a 3 gol».
- `moreMarkets`: due gruppi dopo «Gol / No gol», titoli «Multigol {casa}» e «Multigol {ospite}», fasce nell'ordine sopra.
- Interfaccia: griglia compatta di caselle (fascia sopra, quota sotto, come il risultato esatto); sotto il primo
  titolo: «Vinci se la squadra segna un numero di gol dentro la fascia (1-3: uno, due o tre gol). Quote stimate
  dall'1X2 e dall'Under/Over.». Una riga nelle Regole.
- Il calcolo non deve rallentare il ridisegno (ogni 30 secondi e a ogni tocco): se serve, memoria per oggetto `match.odds`.
  Misurato: 16,6 ms per ridisegno senza memoria, 0,04 ms con la WeakMap (adottata).
- Senza `odds.extra` il pannello mostra quindi doppia chance, pareggio rimborsato e i due multigol, più la nota delle 48 ore.
- A 600 px e oltre il pannello è su due colonne di giornale (`columns: 2`), nell'ordine dei gruppi.
- `multigol(odds)` è esportata e restituisce anche i gol attesi (`means`): serve ai test sul modello.

## Da eliminare

`apps-script/`, `tests/appsscript.test.js`, `site/js/core/oddsapi.js`, `tests/oddsapi.test.js`,
il backend foglio, il registro giocate append-only, `clockOffsetMs`, i TTL lato browser, `oddsApiKey` e `sheetUrl` in config.

## Verifica

- `node --test "tests/*.test.js"` verde (dalla radice).
- `node scripts/aggiorna.mjs` provato con `fetch` finto nei test (funzione principale esportata e iniettabile).
- Sito servito in locale e percorso in modalità locale con i dati di esempio, a 390 px, tema scuro e 1280 px, console senza errori.
- Verificabile solo dopo la pubblicazione: scritture vere nel repository con il token, Action e Pages.
