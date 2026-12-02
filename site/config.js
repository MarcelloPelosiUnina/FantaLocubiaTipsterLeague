// Impostazioni di Tipster League, lette dal sito e dallo script che aggiorna le quote.
// Cambia solo i valori a destra dei due punti: il testo va fra apici 'così',
// i numeri senza apici e con il punto per i decimali.

export default {
  // Nome della lega, in alto in ogni pagina.
  leagueName: 'Tipster League',

  // Il repository GitHub dei dati, scritto come 'utente/repository'.
  // Lasciandolo vuoto ('') i dati restano sul singolo telefono: va bene solo per provare.
  repo: 'MarcelloPelosiUnina/FantaLocubiaTipsterLeague',

  // Il ramo del repository dove stanno i dati. Di solito non va cambiato.
  branch: 'main',

  // Chi può inserire a mano il risultato di una partita rimasta senza.
  // Si scrive il nome in minuscolo, senza accenti, con trattini al posto degli spazi:
  // 'Mario Rossi' diventa 'mario-rossi', quindi admins: ['mario-rossi'].
  // Lasciando [] può farlo chiunque sia entrato con nome e PIN.
  admins: [],

  // Puntata minima e massima di ogni giocata, in unità (soldi finti).
  minStake: 1,
  maxStake: 10,

  // Da qui in giù le impostazioni servono solo allo script che scarica quote e risultati.

  // Campionato e bookmaker europei su The Odds API. Non vanno cambiati.
  sport: 'soccer_italy_serie_a',
  regions: 'eu',

  // Soglia dei gol per Under/Over: 2.5 vuol dire Under = al massimo 2 gol, Over = almeno 3.
  totalsLine: 2.5,

  // Bookmaker preferito, per esempio ['pinnacle']: se ha la quota si usa la sua.
  // Lasciando [] si usa la media di tutti i bookmaker.
  preferredBookmakers: [],

  // Ogni quante ore riscaricare le quote. Ogni aggiornamento costa 2 crediti
  // e il piano gratuito ne ha 500 al mese: un numero più basso li finisce prima.
  oddsEveryHours: 6,

  // Ogni quanti minuti cercare i risultati delle partite appena finite.
  scoresEveryMinutes: 60,

  // Quanti giorni in avanti guardare per mettere in gioco le partite.
  lookaheadDays: 8,

  // Minuti dopo il calcio d'inizio oltre i quali una partita si considera finita
  // (90 minuti più intervallo e recupero).
  matchDurationMinutes: 110,
};
