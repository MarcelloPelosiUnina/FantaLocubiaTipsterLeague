// Tipster League — dati di esempio per la modalità locale. Deterministici: dipendono solo da `now`.
// Una giornata conclusa 4–5 giorni fa, una in arrivo fra 1–2 giorni, 4 giocatori con PIN 0000.
// Tutte le partite hanno gli altri mercati (il risultato esatto una sola), con giocate su ogni mercato.

import { slugify, buildBet, round2 } from './logic.js';
import { hashPin } from './auth.js';
import { MATCHES, LEAGUE } from './store.js';

export const DEMO_PIN = '0000';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// Calci d'inizio in UTC, 5 al giorno (d'inverno a Roma 12:30, 15:00, 15:00, 18:00, 20:45).
const SLOTS = [11.5, 14, 14, 17, 19.75].map((h) => h * HOUR);

// [casa, ospite, 1, X, 2, Over 2.5, Under 2.5, gol casa, gol ospite]
const PAST = [
  ['Cagliari', 'Lecce', 2.3, 3.1, 3.4, 2.3, 1.6, 1, 0],
  ['Como', 'Sassuolo', 1.75, 3.7, 4.6, 1.8, 2.0, 2, 2],
  ['Genoa', 'Udinese', 2.4, 3.2, 3.1, 2.2, 1.66, 0, 1],
  ['Juventus', 'Torino', 1.62, 3.8, 5.75, 2.05, 1.77, 2, 0],
  ['Parma', 'Pisa', 2.2, 3.1, 3.6, 2.4, 1.57, 1, 1],
  ['Atalanta', 'Fiorentina', 1.85, 3.6, 4.2, 1.7, 2.15, 3, 2],
  ['Lazio', 'Bologna', 2.45, 3.25, 2.95, 2.1, 1.73, 0, 0],
  ['Verona', 'Napoli', 5.5, 3.9, 1.65, 1.95, 1.85, 1, 3],
  ['Milan', 'Cremonese', 1.33, 5.25, 9.0, 1.62, 2.3, 1, 1],
  ['Roma', 'Inter', 3.2, 3.3, 2.25, 1.9, 1.9, 0, 2],
];

const NEXT = [
  ['Lecce', 'Genoa', 2.6, 3.0, 2.95, 2.45, 1.55],
  ['Udinese', 'Parma', 2.15, 3.2, 3.6, 2.25, 1.63],
  ['Sassuolo', 'Verona', 2.05, 3.4, 3.7, 1.95, 1.85],
  ['Torino', 'Cagliari', 2.0, 3.3, 4.0, 2.15, 1.7],
  ['Pisa', 'Como', 3.9, 3.5, 1.95, 2.0, 1.8],
  ['Fiorentina', 'Lazio', 2.4, 3.25, 3.0, 2.0, 1.8],
  ['Bologna', 'Juventus', 2.9, 3.2, 2.55, 2.15, 1.7],
  ['Cremonese', 'Roma', 5.0, 3.7, 1.72, 2.1, 1.73],
  ['Napoli', 'Milan', 2.35, 3.25, 3.1, 2.05, 1.77],
  ['Inter', 'Atalanta', 1.7, 4.0, 4.75, 1.65, 2.2],
];

// Giocate: [partita, scelta, puntata]. Partite 0–9 concluse, 10–19 in arrivo.
// Scelta: uno dei codici di PICKS, oppure 'mercato:scelta:linea'.
const BETS = {
  Marco: [[0, '1', 3], [1, 'dnb:home', 3], [3, '1', 5], [5, 'O', 4], [8, '1', 6], [9, '2', 3], [13, 'spreads:home:-1', 2]],
  Giulia: [[1, 'O', 5], [2, 'X', 2], [4, 'X', 3], [6, 'U', 4], [7, '2', 6], [8, 'btts:yes', 2], [9, 'O', 2], [10, 'btts:no', 2], [15, 'mgh:1-2', 2], [19, '1', 3]],
  Luca: [[0, 'O', 2], [2, '2', 4], [3, 'O', 3], [4, 'dc:x2', 3], [5, '2', 2], [6, '1', 5], [7, 'mga:2-3', 2], [8, '2', 1], [18, 'score:1-1', 1]],
  Sara: [[1, '1', 4], [3, 'totals:over:2', 2], [4, 'U', 5], [7, 'O', 3], [8, 'O', 4], [9, '1', 2], [14, 'dc:x2', 3], [19, 'O', 2]],
};

const PICKS = { 1: ['h2h', 'home'], X: ['h2h', 'draw'], 2: ['h2h', 'away'], U: ['totals', 'under'], O: ['totals', 'over'] };
const WITH_SCORE = 'demo-19'; // il risultato esatto su una partita sola, come se fosse configurato a parte

const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');

/**
 * Altri mercati da un modello di Poisson: vantaggio della casa stimato dall'1X2, 2,6 gol attesi.
 * Margine dell'8% sulle coppie di esiti (la parità, rimborsata, non conta), di più sul risultato esatto.
 */
function extraOdds(h, d, a, fetchedAt, withScore) {
  const edge = ((1 / h - 1 / a) / (1 / h + 1 / d + 1 / a)) * 1.6;
  const poisson = (mean) => {
    const p = [Math.exp(-mean)]; // probabilità di 0, 1, … 8 gol
    for (let k = 1; k < 9; k++) p.push((p[k - 1] * mean) / k);
    return p;
  };
  const away = poisson(1.3 - edge / 2);
  const cells = poisson(1.3 + edge / 2).flatMap((ph, i) => away.map((pa, j) => [i, j, ph * pa]));
  // side(gol casa, gol ospite) > 0: vince il primo esito, < 0 il secondo
  const two = (side, first, second) => {
    const [w, l] = [1, -1].map((s) => cells.reduce((t, [i, j, p]) => t + (Math.sign(side(i, j)) === s ? p : 0), 0));
    return { [first]: round2(1 + (0.92 * l) / w), [second]: round2(1 + (0.92 * w) / l) };
  };
  return {
    fetchedAt,
    btts: two((i, j) => (i && j ? 1 : -1), 'yes', 'no'),
    totals: [0.5, 1.5, 2, 3, 3.5, 4.5].map((line) => ({ line, ...two((i, j) => i + j - line, 'over', 'under') })),
    spreads: [-2, -1.5, -1, 1, 1.5].map((line) => ({ line, ...two((i, j) => i + line - j, 'home', 'away') })),
    score: withScore ? Object.fromEntries(cells.filter(([i, j, p]) => i < 5 && j < 5 && p > 0.004)
      .map(([i, j, p]) => [`${i}-${j}`, round2(0.8 / p)])) : {},
  };
}

/** Dieci partite su due giorni a partire dal giorno `day` (mezzanotte UTC, in ms). */
function round(rows, day, prefix) {
  return rows.map(([home, away, h, d, a, over, under, gh, ga], i) => {
    const id = `demo-${String(prefix + i + 1).padStart(2, '0')}`;
    const start = day + Math.floor(i / 5) * DAY + SLOTS[i % 5];
    return {
      id,
      home,
      away,
      commence: iso(start),
      status: gh === undefined ? 'scheduled' : 'finished',
      score: gh === undefined ? null : { home: gh, away: ga },
      odds: { h2h: { home: h, draw: d, away: a }, totals: { line: 2.5, over, under }, extra: extraOdds(h, d, a, iso(start - DAY), id === WITH_SCORE) },
    };
  });
}

/** I due file di esempio, relativi a `now` (ms) -> Promise<{ matches, league }>. */
export async function buildDemo(now) {
  const today = Math.floor(now / DAY) * DAY;
  const matches = [...round(PAST, today - 5 * DAY, 0), ...round(NEXT, today + DAY, 10)];
  const players = [];
  const bets = [];
  for (const [name, list] of Object.entries(BETS)) {
    const id = slugify(name);
    players.push({ id, name, pinHash: await hashPin(id, DEMO_PIN), createdAt: iso(today - 10 * DAY) });
    for (const [n, code, stake] of list) {
      const match = matches[n];
      const [market, pick, line] = PICKS[code] ?? code.split(':');
      // Giocata 2 ore prima del calcio d'inizio, o 2 ore fa se la partita è ancora da giocare
      const at = Math.min(Date.parse(match.commence), now) - 2 * HOUR;
      bets.push(buildBet({ playerName: name, market, pick, line: line && Number(line), stake }, match, at));
    }
  }
  return {
    matches: { oddsFetchedAt: null, scoresFetchedAt: null, matches },
    league: { players, bets },
  };
}

/** Sostituisce i dati della modalità locale con quelli di esempio -> { ok } | { ok:false, error }. */
export async function loadDemo(files, now = Date.now()) {
  const demo = await buildDemo(now);
  for (const [path, data] of [[MATCHES, demo.matches], [LEAGUE, demo.league]]) {
    const cur = await files.read(path);
    const res = cur.ok && (await files.write(path, data, cur.sha, 'Dati di esempio'));
    if (!res?.ok) return { ok: false, error: 'Impossibile caricare i dati di esempio.' };
  }
  return { ok: true };
}
