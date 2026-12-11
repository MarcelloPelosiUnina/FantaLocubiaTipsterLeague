import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mergeOdds, mergeScores, mergeExtra, whatToFetch } from '../site/js/core/sync.js';
import { extractExtraOdds } from '../site/js/core/logic.js';

const CFG = {
  totalsLine: 2.5, preferredBookmakers: [], oddsEveryHours: 6, scoresEveryMinutes: 60, matchDurationMinutes: 110,
  extraMarkets: ['btts', 'alternate_totals', 'alternate_spreads'], extraHoursBefore: 48, extraReserve: 100,
};
// Risposta vera di /events/{id}/odds per Como–Bologna, ridotta
const COMO = JSON.parse(readFileSync(new URL('./como-bologna.json', import.meta.url), 'utf8'));
const EMPTY_EXTRA = { btts: null, totals: [], spreads: [], score: {} };
const NOW = Date.parse('2026-12-02T12:00:00Z');
const H = 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');
const LATER = '2026-12-04T19:45:00Z';

/** Evento di /odds come lo manda l'API, con un solo bookmaker. */
function event(id, commence, { h2h = [2.1, 3.2, 3.5], totals = [2.5, 1.9, 1.95] } = {}) {
  const markets = [];
  if (h2h) {
    const [home, draw, away] = h2h;
    markets.push({ key: 'h2h', outcomes: [{ name: 'Inter', price: home }, { name: 'Draw', price: draw }, { name: 'Milan', price: away }] });
  }
  if (totals) {
    const [point, over, under] = totals;
    markets.push({ key: 'totals', outcomes: [{ name: 'Over', price: over, point }, { name: 'Under', price: under, point }] });
  }
  return { id, sport_key: 'soccer_italy_serie_a', commence_time: commence, home_team: 'Inter', away_team: 'Milan', bookmakers: [{ key: 'b1', title: 'B1', markets }] };
}

const match = (id, commence, more = {}) => ({
  id, home: 'Inter', away: 'Milan', commence, status: 'scheduled', score: null,
  odds: { h2h: { home: 2.1, draw: 3.2, away: 3.5 }, totals: { line: 2.5, over: 1.9, under: 1.95 } }, ...more,
});

test('mergeOdds: evento nuovo non iniziato aggiunto come scheduled, quello già iniziato no', () => {
  const res = mergeOdds([], [event('a', LATER), event('b', '2026-12-02T11:00:00Z')], NOW, CFG);
  assert.deepEqual(res, { matches: [match('a', LATER)], changed: true });
});

test('mergeOdds: partita non iniziata aggiorna orario e quote; un mercato incompleto conserva le quote di prima', () => {
  const old = [match('a', LATER), match('b', LATER)];
  const events = [
    event('a', '2026-12-05T17:00:00Z', { h2h: [2.0, 3.3, 3.6], totals: null }),
    event('b', LATER, { h2h: null, totals: [2.25, 1.7, 2.1] }), // solo linee diverse da 2.5
  ];
  const res = mergeOdds(old, events, NOW, CFG);
  assert.equal(res.changed, true);
  assert.deepEqual(res.matches[0], {
    ...match('a', '2026-12-05T17:00:00Z'),
    odds: { h2h: { home: 2.0, draw: 3.3, away: 3.6 }, totals: old[0].odds.totals },
  });
  assert.deepEqual(res.matches[1], old[1]);
  assert.deepEqual(old, [match('a', LATER), match('b', LATER)]); // argomenti intatti
});

test('mergeOdds: evento con orario non futuro, partite finite o annullate non si toccano; niente di nuovo = changed false', () => {
  const old = [
    match('live', iso(NOW - H)),
    match('starting', LATER), // l'API la dà già iniziata: non si anticipa
    match('fin', LATER, { status: 'finished', score: { home: 1, away: 0 } }),
    match('void', LATER, { status: 'void' }),
    match('same', LATER),
  ];
  const events = [
    event('live', iso(NOW - H), { h2h: [9, 9, 9] }),
    event('starting', iso(NOW), { h2h: [9, 9, 9] }),
    event('fin', LATER, { h2h: [9, 9, 9] }),
    event('void', LATER, { h2h: [9, 9, 9] }),
    event('same', LATER),
  ];
  assert.deepEqual(mergeOdds(old, events, NOW, CFG), { matches: old, changed: false });
});

test('mergeOdds: partita rinviata (orario salvato già passato, evento futuro) -> nuovo orario e quote', () => {
  const old = [match('rinviata', iso(NOW - 2 * H))];
  const res = mergeOdds(old, [event('rinviata', LATER, { h2h: [2.0, 3.3, 3.6] })], NOW, CFG);
  assert.equal(res.changed, true);
  assert.deepEqual(res.matches, [{ ...match('rinviata', LATER), odds: { ...old[0].odds, h2h: { home: 2.0, draw: 3.3, away: 3.6 } } }]);
});

test('mergeOdds: gli altri mercati già scaricati restano quando cambiano 1X2 e Under/Over', () => {
  const extra = { fetchedAt: iso(NOW - H), ...extractExtraOdds(COMO, CFG) };
  const withExtra = (id, more = {}) => match(id, LATER, { odds: { ...match(id, LATER).odds, extra }, ...more });
  const old = [withExtra('a'), withExtra('same')];
  const res = mergeOdds(old, [event('a', LATER, { h2h: [2.0, 3.3, 3.6], totals: null }), event('same', LATER)], NOW, CFG);
  assert.equal(res.changed, true);
  assert.deepEqual(res.matches[0].odds, { h2h: { home: 2.0, draw: 3.3, away: 3.6 }, totals: old[0].odds.totals, extra });
  assert.equal(res.matches[1], old[1]); // invariata: stesso oggetto
  // nessun cambiamento -> changed false anche con extra
  assert.deepEqual(mergeOdds([withExtra('same')], [event('same', LATER)], NOW, CFG), { matches: [withExtra('same')], changed: false });
});

test('mergeExtra: scrive odds.extra con fetchedAt; evento sparito -> extra vuoto; le altre partite non cambiano', () => {
  const old = [match('a', LATER), match('b', LATER)];
  const res = mergeExtra(old, 'a', COMO, NOW, CFG);
  assert.equal(res.changed, true);
  assert.deepEqual(res.matches[0], { ...old[0], odds: { ...old[0].odds, extra: { fetchedAt: '2026-12-02T12:00:00Z', ...extractExtraOdds(COMO, CFG) } } });
  assert.equal(res.matches[1], old[1]);
  assert.equal(res.matches[0].odds.extra.totals.length, 7);
  assert.deepEqual(old, [match('a', LATER), match('b', LATER)]); // argomenti intatti
  assert.deepEqual(mergeExtra(old, 'b', null, NOW, CFG).matches[1].odds.extra, { fetchedAt: '2026-12-02T12:00:00Z', ...EMPTY_EXTRA });
  assert.deepEqual(mergeExtra(old, 'sparita', COMO, NOW, CFG), { matches: old, changed: false });
  // senza i mercati richiesti (es. correct_score fuori configurazione) il campo resta vuoto, senza errori
  const noScore = { ...COMO, bookmakers: COMO.bookmakers.map((b) => ({ ...b, markets: b.markets.filter((m) => m.key !== 'correct_score') })) };
  assert.deepEqual(mergeExtra(old, 'a', noScore, NOW, CFG).matches[0].odds.extra.score, {});
});

test('mergeScores: solo scheduled con evento completato e punteggio completo', () => {
  const score = (id, completed, scores) => ({ id, completed, home_team: 'Inter', away_team: 'Milan', scores });
  const goals = (h, a) => [{ name: 'Inter', score: String(h) }, { name: 'Milan', score: String(a) }];
  const old = [
    match('done', iso(NOW - 3 * H)),
    match('live', iso(NOW - H)),
    match('noscore', iso(NOW - 3 * H)),
    match('fixed', iso(NOW - 3 * H), { status: 'finished', score: { home: 2, away: 2 } }),
    match('void', iso(NOW - 3 * H), { status: 'void' }),
  ];
  const api = [
    score('done', true, goals(3, 1)),
    score('live', false, goals(1, 0)),
    score('noscore', true, null),
    score('fixed', true, goals(2, 1)),
    score('void', true, goals(0, 0)),
    score('unknown', true, goals(1, 1)),
  ];
  const res = mergeScores(old, api);
  assert.equal(res.changed, true);
  assert.deepEqual(res.matches, [{ ...old[0], status: 'finished', score: { home: 3, away: 1 } }, ...old.slice(1)]);
  assert.deepEqual(mergeScores(old.slice(1), api), { matches: old.slice(1), changed: false });
});

test('whatToFetch: quote ogni oddsEveryHours', () => {
  const file = (oddsFetchedAt) => ({ oddsFetchedAt, scoresFetchedAt: null, matches: [] });
  assert.equal(whatToFetch(file(null), NOW, CFG).odds, true);
  assert.equal(whatToFetch(file(iso(NOW - 6 * H + 60000)), NOW, CFG).odds, false);
  assert.equal(whatToFetch(file(iso(NOW - 6 * H)), NOW, CFG).odds, true);
});

test('whatToFetch: risultati solo se una partita scheduled è finita da poco', () => {
  const scores = (matches, scoresFetchedAt = null) =>
    whatToFetch({ oddsFetchedAt: iso(NOW), scoresFetchedAt, matches }, NOW, CFG).scores;
  const ended = match('a', iso(NOW - 110 * 60000));
  assert.equal(scores([]), false);
  assert.equal(scores([ended]), true);
  assert.equal(scores([match('a', iso(NOW - 109 * 60000))]), false); // ancora in corso
  assert.equal(scores([{ ...ended, status: 'finished' }]), false);
  assert.equal(scores([match('a', iso(NOW - 72 * H))]), false); // oltre 3 giorni
  assert.equal(scores([ended], iso(NOW - 59 * 60000)), false);
  assert.equal(scores([ended], iso(NOW - 60 * 60000)), true);
});

test('whatToFetch: risultato che non arriva da oltre 12 ore -> si riprova ogni 12 ore', () => {
  const scores = (matches, scoresFetchedAt) =>
    whatToFetch({ oddsFetchedAt: iso(NOW), scoresFetchedAt, matches }, NOW, CFG).scores;
  const old = match('a', iso(NOW - 12 * H));
  assert.equal(scores([old], null), true);
  assert.equal(scores([old], iso(NOW - 2 * H)), false);
  assert.equal(scores([old], iso(NOW - 12 * H + 60000)), false);
  assert.equal(scores([old], iso(NOW - 12 * H)), true);
  // basta una partita iniziata da meno di 12 ore per tornare all'intervallo breve
  assert.equal(scores([old, match('b', iso(NOW - 11 * H))], iso(NOW - 2 * H)), true);
});

test('whatToFetch: altri mercati per le partite da giocare entro 48 ore, una volta sola', () => {
  const extras = (matches, more = {}) => whatToFetch({ oddsFetchedAt: iso(NOW), scoresFetchedAt: null, matches, ...more }, NOW, CFG).extras;
  const inH = (id, hours, more) => match(id, iso(NOW + hours * H), more);
  const fetched = (extra) => ({ odds: { ...match('x', LATER).odds, extra } });
  assert.deepEqual(extras([inH('a', 47.9), inH('b', 48), inH('c', 0.1), inH('iniziata', 0), inH('ieri', -24)]), ['c', 'a']);
  assert.deepEqual(extras([inH('fin', 2, { status: 'finished', score: { home: 1, away: 0 } }), inH('void', 2, { status: 'void' })]), []);
  // già scaricata: con almeno un mercato mai più; vuota (l'API non aveva quote) di nuovo dopo 12 ore
  const full = { fetchedAt: iso(NOW - 30 * H), ...extractExtraOdds(COMO, CFG) };
  assert.deepEqual(extras([inH('ok', 2, fetched(full))]), []);
  assert.deepEqual(extras([inH('btts', 2, fetched({ ...EMPTY_EXTRA, fetchedAt: iso(NOW - 30 * H), btts: { yes: 1.8, no: 2 } }))]), []);
  assert.deepEqual(extras([inH('vuota', 2, fetched({ fetchedAt: iso(NOW - 12 * H + 60000), ...EMPTY_EXTRA }))]), []);
  assert.deepEqual(extras([inH('vuota', 2, fetched({ fetchedAt: iso(NOW - 12 * H), ...EMPTY_EXTRA }))]), ['vuota']);
});

test('whatToFetch: altri mercati mai sotto la riserva di crediti, mai senza mercati configurati, al massimo 10', () => {
  const soon = [match('a', iso(NOW + 5 * H))];
  const extras = (more, cfg = CFG, matches = soon) => whatToFetch({ oddsFetchedAt: iso(NOW), scoresFetchedAt: null, matches, ...more }, NOW, cfg).extras;
  assert.deepEqual(extras({}), ['a']); // crediti mai letti
  assert.deepEqual(extras({ creditsRemaining: 100 }), ['a']);
  assert.deepEqual(extras({ creditsRemaining: 99 }), []);
  assert.deepEqual(extras({ creditsRemaining: 0 }), []);
  assert.deepEqual(extras({}, { ...CFG, extraMarkets: [] }), []);
  // 12 partite: le 10 più vicine al calcio d'inizio
  const many = Array.from({ length: 12 }, (_, i) => match(`m${i}`, iso(NOW + (12 - i) * H)));
  assert.deepEqual(extras({}, CFG, many), ['m11', 'm10', 'm9', 'm8', 'm7', 'm6', 'm5', 'm4', 'm3', 'm2']);
  // quote e risultati non dipendono dai crediti
  const all = whatToFetch({ oddsFetchedAt: null, scoresFetchedAt: null, matches: soon, creditsRemaining: 3 }, NOW, CFG);
  assert.deepEqual(all, { odds: true, scores: false, extras: [] });
});
