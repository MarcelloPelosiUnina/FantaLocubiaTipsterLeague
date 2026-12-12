# Tipster League

Gioco di pronostici sulla Serie A fra amici, con unità finte (niente soldi veri).

- Su ogni partita ognuno fa una giocata, puntando da 1 a 10 unità alla quota del momento: 1, X, 2, Under/Over 2.5, oppure una delle «Altre scommesse» (doppia chance, pareggio rimborsato, Gol / No gol, multigol casa e ospite, Under/Over su altre linee, handicap). Vince chi ha il profitto più alto.
- Il sito è una pagina pubblicata da GitHub Pages; i dati stanno nello stesso repository, in due file: `data/matches.json` (partite, quote, risultati) e `data/league.json` (giocatori e giocate).
- Quote e risultati li scarica da The Odds API un'automazione di GitHub (una "Action") ogni mezz'ora, quando serve.
- Le giocate le salvano i telefoni degli amici direttamente nel repository, grazie a un **link d'invito** che contiene una chiave (il "token").
- Ognuno entra con il proprio nome e un PIN di 4 cifre che il sito assegna alla registrazione.

## Provarlo sul computer

Serve Python (o un qualsiasi server di file). Dalla cartella del progetto:

```
python -m http.server --directory site
```

Apri http://localhost:8000, tocca **«Carica dati di esempio»** ed entra come Marco, Giulia, Luca o Sara con PIN `0000`.
Finché in `site/config.js` la voce `repo` è vuota, i dati restano solo in quel browser.

## Pubblicarlo su GitHub

1. **Repository.** Su github.com crea un repository **pubblico** (GitHub Pages gratuito richiede che lo sia) e caricaci tutto il progetto, comprese le cartelle `.github`, `data`, `scripts` e `site`.
   Con git: `git init`, `git add .`, `git commit -m "Prima versione"`, poi i comandi che GitHub mostra per il push.
   **Non caricare il file `api`** (contiene la chiave di The Odds API): git lo ignora da solo, ma il caricamento dal sito («Add file → Upload files») no.
2. **Chiave di The Odds API.** Nel repository: Settings → Secrets and variables → Actions → New repository secret.
   Name: `ODDS_API_KEY`; Secret: la chiave che hai ricevuto da the-odds-api.com (è quella scritta nel file `api`).
3. **Pages.** Settings → Pages → Build and deployment → Source: **«GitHub Actions»**.
4. **Indirizzo dei dati.** In `site/config.js` scrivi il tuo repository al posto delle virgolette vuote, per esempio `repo: 'mariorossi/tipster-league',` e salva la modifica nel repository (dal sito di GitHub: matita «Edit», poi «Commit changes»).
5. **Prima esecuzione.** Scheda Actions (se chiede di abilitare i workflow, abilitali): apri **«Aggiorna quote e risultati»** → Run workflow; poi **«Pubblica il sito»** → Run workflow.
   Dopo un paio di minuti il sito è su `https://UTENTE.github.io/REPOSITORY/` e le partite dei prossimi giorni sono in `data/matches.json`.
   Da qui in poi va tutto da solo: le quote ogni 6 ore, i risultati dopo le partite, il sito a ogni modifica di `site/`.
6. **Link d'invito.** Dalla tua foto in alto a destra: Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token.
   - Expiration: la scadenza più lunga che GitHub permette.
   - Repository access: **Only select repositories** → solo questo repository.
   - Permissions → Repository permissions → **Contents: Read and write** (il resto lascialo com'è).

   Genera il token e copialo (comincia con `github_pat_`). Il link da mandare agli amici è:

   ```
   https://UTENTE.github.io/REPOSITORY/#invito=TOKEN
   ```

   Ognuno lo apre una volta sul proprio telefono: il sito si ricorda il token e lo toglie dall'indirizzo. Poi tocca «Entra» → «Registrati», scrive il nome e si segna il PIN che compare.
   **Non scrivere mai il token in un file del repository**: chiunque potrebbe usarlo e GitHub lo revocherebbe da solo.
   Gli amici non hanno bisogno di un account GitHub.

Chi apre il sito senza link d'invito lo vede lo stesso, in sola lettura.

## Cosa fare se…

- **Un amico ha perso il PIN.** Su GitHub apri `data/league.json` (matita «Edit»), trova la riga con il suo nome e svuota il PIN cifrato: `"pinHash":""`. Salva («Commit changes»). L'amico si registra di nuovo con lo stesso nome: riceve un PIN nuovo e le sue giocate restano.
- **Manca un risultato.** Se dopo 3 giorni il risultato non è arrivato, sulla partita compare «Inserisci risultato» (a chi è entrato con nome e PIN; con `admins` in `site/config.js` puoi limitarlo a qualcuno): si scrivono i gol oppure si annulla la partita. In alternativa, in `data/matches.json` cambia la riga della partita in `"status":"finished","score":{"home":2,"away":1}` (oppure `"status":"void"` per annullarla).
- **Il token è scaduto** (gli amici vedono «Per giocare serve il link d'invito della lega»). Crea un token nuovo come al punto 6 e rimanda il link.
- **Il link d'invito è finito in mani sbagliate.** Elimina il token (Developer settings → Fine-grained tokens → Delete), creane uno nuovo e rimanda il link solo a chi deve averlo.

## Limiti, detti con onestà

- **Non c'è sicurezza vera.** Il token del link d'invito permette di scrivere in tutto il repository, codice del sito compreso. Va bene fra amici fidati, non oltre.
- **I dati sono pubblici**: chiunque può leggere giocatori e giocate. Il PIN è salvato cifrato, ma con 4 cifre chi si impegna lo ricava in fretta: serve solo a non giocare per sbaglio al posto di un altro.
- **The Odds API, piano gratuito: 500 crediti al mese.** Il conto, nel mese peggiore:
  - quote di 1X2 e Under/Over 2.5 ogni 6 ore: circa 250 crediti;
  - risultati dopo le partite: circa 100 crediti;
  - altre scommesse (Gol / No gol, altre linee, handicap): 3 crediti a partita, scaricate una volta sola a meno di 48 ore dal calcio d'inizio: circa 150 crediti.

  Doppia chance, pareggio rimborsato e multigol sono calcolati dalle quote di 1X2 e Under/Over e non costano nulla. Per spendere meno, togli una voce da `extraMarkets` in `site/config.js` (ognuna vale 40–50 crediti al mese). Se restano meno di 100 crediti le altre scommesse non si scaricano più fino al mese dopo, così quote e risultati continuano; se i crediti finiscono del tutto, quote e risultati si fermano (i risultati si possono sempre inserire a mano).
- **Le quote delle altre scommesse non si aggiornano**: restano quelle scaricate circa due giorni prima della partita. Le linee con quote troppo basse o date da un solo bookmaker non vengono proposte.
- **Le quote del multigol sono stimate**, non di un bookmaker: un modello ricava i gol attesi di ogni squadra da 1X2 e Under/Over 2.5. Sulle partite vere controllate lo scarto dalle quote reali è di pochi punti percentuali per le fasce probabili e cresce su quelle improbabili: per questo le fasce con quota stimata sopra 6 non vengono proposte.
- **Chi guarda senza link d'invito** può leggere i dati da GitHub al massimo 60 volte l'ora per connessione: per questo il sito, senza invito, si aggiorna ogni 5 minuti invece che ogni 2. Se più persone guardano dalla stessa rete, o si ricarica la pagina di continuo, può comparire «GitHub non risponde… riprova fra poco». Chi ha il link d'invito non ha questo limite.
- Gli orari di chiusura li decide l'orologio di GitHub: una giocata arrivata dopo il calcio d'inizio viene annullata subito.

## Test

Con Node 22 o più recente, dalla cartella del progetto:

```
node --test "tests/*.test.js"
```
