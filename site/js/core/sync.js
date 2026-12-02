// Tipster League — fusione delle risposte di The Odds API in data/matches.json, e quando scaricarle.
// Puro: niente rete né storage. Gli argomenti non vengono modificati.

import { normalizeEvent, extractOdds, normalizeScore } from './logic.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Risposta di /odds -> { matches, changed }. Contano solo gli eventi con orario futuro.
 * Evento nuovo: aggiunto 'scheduled'. Partita esistente 'scheduled': aggiorna orario e quote
 * (un mercato che l'API non dà più completo conserva le quote di prima), anche se l'orario
 * salvato è già passato: è una partita rinviata. Partita finita o annullata: non si tocca.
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
      odds: { h2h: odds.h2h ?? old.odds?.h2h ?? null, totals: odds.totals ?? old.odds?.totals ?? null },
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
 * Cosa scaricare adesso, dato il contenuto di data/matches.json -> { odds, scores }.
 * Quote ogni cfg.oddsEveryHours. Risultati solo se c'è una partita 'scheduled' già finita sul campo
 * e iniziata da meno di 3 giorni (oltre, /scores non la restituisce più): ogni cfg.scoresEveryMinutes
 * se una di queste è iniziata da meno di 12 ore, altrimenti ogni 12 ore (un risultato che non arriva
 * non deve bruciare crediti).
 */
export function whatToFetch(file, now, cfg) {
  const olderThan = (iso, ms) => !iso || now - Date.parse(iso) >= ms;
  const waiting = file.matches
    .filter((m) => m.status === 'scheduled')
    .map((m) => now - Date.parse(m.commence)) // da quanto è iniziata
    .filter((ago) => ago >= cfg.matchDurationMinutes * MINUTE && ago < 3 * DAY);
  const every = waiting.some((ago) => ago < 12 * HOUR) ? cfg.scoresEveryMinutes * MINUTE : 12 * HOUR;
  return {
    odds: olderThan(file.oddsFetchedAt, cfg.oddsEveryHours * HOUR),
    scores: waiting.length > 0 && olderThan(file.scoresFetchedAt, every),
  };
}
