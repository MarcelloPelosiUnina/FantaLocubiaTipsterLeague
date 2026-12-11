// Tipster League — fusione delle risposte di The Odds API in data/matches.json, e quando scaricarle.
// Puro: niente rete né storage. Gli argomenti non vengono modificati.

import { normalizeEvent, extractOdds, extractExtraOdds, normalizeScore } from './logic.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NO_EXTRA = { btts: null, totals: [], spreads: [], score: {} };
const isEmpty = (x) => !x.btts && !x.totals.length && !x.spreads.length && !Object.keys(x.score).length;

/**
 * Risposta di /odds -> { matches, changed }. Contano solo gli eventi con orario futuro.
 * Evento nuovo: aggiunto 'scheduled'. Partita esistente 'scheduled': aggiorna orario e quote
 * (un mercato che l'API non dà più completo conserva le quote di prima; gli altri mercati restano),
 * anche se l'orario salvato è già passato: è una partita rinviata. Partita finita o annullata: non si tocca.
 */
export function mergeOdds(matches, apiEvents, now, cfg) {
  const out = matches.slice();
  const index = new Map(out.map((m, i) => [m.id, i]));
  let changed = false;
  for (const event of apiEvents) {
    const ev = normalizeEvent(event);
    if (!ev || Date.parse(ev.commence) <= now) continue;
    const { id, home, away, commence } = ev;
    const odds = extractOdds(event, cfg);
    const i = index.get(id);
    if (i === undefined) {
      index.set(id, out.length);
      out.push({ id, home, away, commence, status: 'scheduled', score: null, odds });
      changed = true;
      continue;
    }
    const old = out[i];
    if (old.status !== 'scheduled') continue;
    const next = {
      ...old,
      commence,
      odds: { ...old.odds, h2h: odds.h2h ?? old.odds?.h2h ?? null, totals: odds.totals ?? old.odds?.totals ?? null },
    };
    if (JSON.stringify(next) === JSON.stringify(old)) continue;
    out[i] = next;
    changed = true;
  }
  return { matches: out, changed };
}

/**
 * Risposta di /scores -> { matches, changed }.
 * Solo le partite 'scheduled' con evento completato e punteggio completo diventano 'finished':
 * un risultato già presente (magari corretto a mano) o una partita annullata non si toccano.
 */
export function mergeScores(matches, apiScores) {
  const scores = new Map();
  for (const event of apiScores) {
    const s = normalizeScore(event);
    if (s?.completed && s.score) scores.set(s.id, s.score);
  }
  let changed = false;
  const out = matches.map((m) => {
    const score = scores.get(m.id);
    if (m.status !== 'scheduled' || !score) return m;
    changed = true;
    return { ...m, status: 'finished', score: { home: score.home, away: score.away } };
  });
  return { matches: out, changed };
}

/**
 * Risposta di /events/{id}/odds per una partita -> { matches, changed }: scrive odds.extra con fetchedAt.
 * apiEvent null (evento che l'API non trova più): extra vuoto, così non si richiede subito.
 */
export function mergeExtra(matches, matchId, apiEvent, now, cfg) {
  const fetchedAt = new Date(now).toISOString().slice(0, 19) + 'Z';
  const extra = { fetchedAt, ...(apiEvent ? extractExtraOdds(apiEvent, cfg) : NO_EXTRA) };
  let changed = false;
  const out = matches.map((m) => {
    if (m.id !== matchId) return m;
    changed = true;
    return { ...m, odds: { ...m.odds, extra } };
  });
  return { matches: out, changed };
}

/**
 * Cosa scaricare adesso, dato il contenuto di data/matches.json -> { odds, scores, extras: [matchId] }.
 * Quote ogni cfg.oddsEveryHours. Risultati solo se c'è una partita 'scheduled' già finita sul campo
 * e iniziata da meno di 3 giorni (oltre, /scores non la restituisce più): ogni cfg.scoresEveryMinutes
 * se una di queste è iniziata da meno di 12 ore, altrimenti ogni 12 ore (un risultato che non arriva
 * non deve bruciare crediti).
 * Altri mercati (1 credito per mercato e partita): una volta sola per partita, a meno di
 * cfg.extraHoursBefore ore dal calcio d'inizio; di nuovo dopo 12 ore solo se l'API non aveva dato niente.
 * Mai sotto cfg.extraReserve crediti rimasti (servono a quote e risultati); al massimo 10 per giro.
 */
export function whatToFetch(file, now, cfg) {
  const olderThan = (iso, ms) => !iso || now - Date.parse(iso) >= ms;
  const waiting = file.matches
    .filter((m) => m.status === 'scheduled')
    .map((m) => now - Date.parse(m.commence)) // da quanto è iniziata
    .filter((ago) => ago >= cfg.matchDurationMinutes * MINUTE && ago < 3 * DAY);
  const every = waiting.some((ago) => ago < 12 * HOUR) ? cfg.scoresEveryMinutes * MINUTE : 12 * HOUR;
  const credits = file.creditsRemaining;
  const extras = cfg.extraMarkets.length === 0 || (typeof credits === 'number' && credits < cfg.extraReserve) ? [] : file.matches
    .filter((m) => {
      const left = Date.parse(m.commence) - now; // quanto manca al calcio d'inizio
      const x = m.odds.extra;
      return m.status === 'scheduled' && left > 0 && left < cfg.extraHoursBefore * HOUR
        && (!x || (isEmpty(x) && olderThan(x.fetchedAt, 12 * HOUR)));
    })
    .sort((a, b) => Date.parse(a.commence) - Date.parse(b.commence))
    .slice(0, 10)
    .map((m) => m.id);
  return {
    odds: olderThan(file.oddsFetchedAt, cfg.oddsEveryHours * HOUR),
    scores: waiting.length > 0 && olderThan(file.scoresFetchedAt, every),
    extras,
  };
}
