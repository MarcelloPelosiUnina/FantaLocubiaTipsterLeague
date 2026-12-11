import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { aggiorna } from '../scripts/aggiorna.mjs';
import { MATCHES, LEAGUE } from '../site/js/core/store.js';
import { extractExtraOdds } from '../site/js/core/logic.js';
import config from '../site/config.js';
import { fakeGithub } from './fakes.js';

// Risposta vera di /events/{id}/odds per Como–Bologna, ridotta (ha anche correct_score, h2h…)
const COMO = JSON.parse(readFileSync(new URL('./como-bologna.json', import.meta.url), 'utf8'));

const KEY = 'chiave-segreta-123';
const ENV = { ODDS_API_KEY: KEY, GITHUB_TOKEN: 'gh-token', GITHUB_REPOSITORY: 'u/r' };
const NOW = Date.parse('2026-12-02T12:00:00Z');
const H = 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');

const EVENT = {
  id: 'e1', sport_key: 'soccer_italy_serie_a', commence_time: '2026-12-04T19:45:00Z', home_team: 'Inter', away_team: 'Milan',
  bookmakers: [{ key: 'b1', title: 'B1', markets: [{ key: 'h2h', outcomes: [{ name: 'Inter', price: 2.1 }, { name: 'Draw', price: 3.2 }, { name: 'Milan', price: 3.5 }] }] }],
};
const ENDED = { id: 'e2', home: 'Roma', away: 'Lazio', commence: iso(NOW - 3 * H), status: 'scheduled', score: null, odds: { h2h: null, totals: null } };

/**
 * GitHub finto + The Odds API finta, con 500 crediti contati come fa quella vera: /odds e /scores 2 crediti,
 * /events/{id}/odds 1 credito per mercato restituito (restituisce solo i mercati richiesti), gli errori 0.
 * api.odds / api.scores / api.events[id] = [status, corpo] oppure una funzione che lancia.
 */
function world(api = {}, matchesFile = null) {
  const gh = fakeGithub();
  if (matchesFile) {
    gh.set(LEAGUE, { players: [], bets: [] });
    gh.set(MATCHES, matchesFile);
  }
  const calls = [];
  const logs = [];
  let credits = 500;
  const fetch = async (url, init) => {
    if (url.startsWith('https://api.github.com/')) return gh.fetch(url, init);
    const u = new URL(url);
    calls.push(u);
    const id = u.pathname.match(/\/events\/([^/]+)\/odds$/)?.[1];
    const answer = (id ? api.events[id] : api[u.pathname.split('/').pop()]) ?? [200, []];
    if (typeof answer === 'function') return answer(url);
    let [status, body] = answer;
    if (status === 200 && id) {
      const wanted = u.searchParams.get('markets').split(',');
      const bookmakers = body.bookmakers.map((b) => ({ ...b, markets: b.markets.filter((m) => wanted.includes(m.key)) }));
      body = { ...body, bookmakers: bookmakers.filter((b) => b.markets.length) };
      credits -= new Set(body.bookmakers.flatMap((b) => b.markets.map((m) => m.key))).size;
    } else if (status === 200) credits -= 2;
    return new Response(JSON.stringify(body), { status, headers: { 'x-requests-remaining': String(credits), 'x-requests-used': String(500 - credits) } });
  };
  const run = () => aggiorna({ fetch, now: NOW, env: ENV, log: (s) => logs.push(s) });
  return { gh, calls, logs, run };
}

const upcoming = (id, hours, more = {}) => ({
  id, home: 'Como', away: 'Bologna', commence: iso(NOW + hours * H), status: 'scheduled', score: null,
  odds: { h2h: { home: 1.6, draw: 4, away: 5.7 }, totals: { line: 2.5, over: 1.8, under: 2 } }, ...more,
});
const fresh = (matches, more = {}) => ({ oddsFetchedAt: iso(NOW - H), scoresFetchedAt: null, matches, ...more });
const eventOf = (id) => ({ ...COMO, id });
const NOT_FOUND = [404, { message: 'Event not found' }];

test('repository vuoto: crea i due file e scarica solo le quote', async () => {
  const w = world({ odds: [200, [EVENT]] });
  await w.run();
  assert.deepEqual(w.gh.data(LEAGUE), { players: [], bets: [] });
  const file = w.gh.data(MATCHES);
  assert.deepEqual([file.oddsFetchedAt, file.scoresFetchedAt], ['2026-12-02T12:00:00Z', null]);
  assert.deepEqual(file.matches.map((m) => [m.id, m.status, m.odds.h2h.home]), [['e1', 'scheduled', 2.1]]);
  assert.equal(w.calls.length, 1);
  const [odds] = w.calls;
  assert.equal(odds.origin + odds.pathname, 'https://api.the-odds-api.com/v4/sports/soccer_italy_serie_a/odds');
  assert.deepEqual(Object.fromEntries(odds.searchParams), {
    apiKey: KEY, regions: 'eu', markets: 'h2h,totals', oddsFormat: 'decimal', dateFormat: 'iso', commenceTimeTo: '2026-12-10T12:00:00Z',
  });
  assert.deepEqual(w.gh.puts().map((p) => p.message), ['Creato data/league.json', 'Aggiornamento: quote']);
  assert.ok(w.logs.some((l) => l.includes('crediti rimasti 498')));
  assert.equal(file.creditsRemaining, 498);
  assert.ok(w.logs.every((l) => !l.includes(KEY)));
});

test('quote fresche e nessuna partita da chiudere: nessuna chiamata, nessuna scrittura', async () => {
  const w = world({}, { oddsFetchedAt: iso(NOW - H), scoresFetchedAt: null, matches: [] });
  await w.run();
  assert.deepEqual([w.calls.length, w.gh.puts().length], [0, 0]);
  assert.deepEqual(w.logs, ['Niente da aggiornare.']);
});

test('partita finita senza risultato: scarica solo i risultati', async () => {
  const scores = [{ id: 'e2', completed: true, home_team: 'Roma', away_team: 'Lazio', scores: [{ name: 'Roma', score: '2' }, { name: 'Lazio', score: '0' }] }];
  const w = world({ scores: [200, scores] }, { oddsFetchedAt: iso(NOW - H), scoresFetchedAt: null, matches: [ENDED] });
  await w.run();
  assert.deepEqual(w.calls.map((u) => [u.pathname.split('/').pop(), u.searchParams.get('daysFrom'), u.searchParams.get('dateFormat')]), [['scores', '3', 'iso']]);
  assert.deepEqual(w.gh.data(MATCHES), {
    oddsFetchedAt: iso(NOW - H), scoresFetchedAt: iso(NOW), matches: [{ ...ENDED, status: 'finished', score: { home: 2, away: 0 } }],
    creditsRemaining: 498,
  });
  assert.deepEqual(w.gh.puts().map((p) => p.message), ['Aggiornamento: risultati']);
});

test('errore 500 o rete giù: niente scrittura, si esce normalmente, chiave mai nei log', async () => {
  const stale = { oddsFetchedAt: iso(NOW - 7 * H), scoresFetchedAt: null, matches: [ENDED] };
  const down = (url) => { throw new TypeError(`connessione rifiutata: ${url}`); };
  for (const api of [{ odds: [500, { message: 'boom' }], scores: [500, {}] }, { odds: down, scores: down }]) {
    const w = world(api, stale);
    await w.run();
    assert.equal(w.calls.length, 2);
    assert.deepEqual(w.gh.puts(), []);
    assert.ok(w.logs.every((l) => !l.includes(KEY)));
    assert.ok(w.logs.some((l) => l.includes('500') || l.includes('***')));
  }
});

test('401 e 429: si segna l\'orario senza toccare le partite', async () => {
  for (const status of [401, 429]) {
    const old = { oddsFetchedAt: iso(NOW - 7 * H), scoresFetchedAt: null, matches: [{ ...ENDED, commence: '2026-12-05T19:45:00Z' }] };
    const w = world({ odds: [status, { message: `chiave ${KEY} non valida` }] }, old);
    await w.run();
    assert.deepEqual(w.gh.data(MATCHES), { ...old, oddsFetchedAt: iso(NOW), creditsRemaining: 500 });
    assert.ok(w.logs.some((l) => l.includes(`errore ${status}`)));
    assert.ok(w.logs.every((l) => !l.includes(KEY)));
  }
});

test('giro completo: quote, risultati e altri mercati di 2 partite; una sola scrittura; 10 crediti', async () => {
  const done = { fetchedAt: iso(NOW - 20 * H), btts: { yes: 1.9, no: 1.9 }, totals: [], spreads: [], score: {} };
  const old = {
    oddsFetchedAt: iso(NOW - 7 * H), scoresFetchedAt: null, creditsRemaining: 500,
    matches: [ENDED, upcoming('x0', 3, { odds: { ...upcoming('x0', 3).odds, extra: done } }), upcoming('x1', 5), upcoming('x2', 30), upcoming('x3', 60)],
  };
  const x0 = { ...COMO, id: 'x0', commence_time: iso(NOW + 3 * H), bookmakers: [COMO.bookmakers[0]] }; // h2h di pinnacle
  const scores = [{ id: 'e2', completed: true, home_team: 'Roma', away_team: 'Lazio', scores: [{ name: 'Roma', score: '2' }, { name: 'Lazio', score: '0' }] }];
  const w = world({ odds: [200, [x0]], scores: [200, scores], events: { x1: [200, eventOf('x1')], x2: [200, eventOf('x2')] } }, old);
  await w.run();

  // la più vicina prima; x0 ha già i suoi mercati, x3 è a più di 48 ore
  assert.deepEqual(w.calls.map((u) => u.pathname.replace('/v4/sports/soccer_italy_serie_a/', '')),
    ['odds', 'scores', 'events/x1/odds', 'events/x2/odds']);
  // con la configurazione di default si chiedono esattamente tre mercati, niente risultato esatto
  assert.deepEqual(config.extraMarkets, ['btts', 'alternate_totals', 'alternate_spreads']);
  assert.equal(w.calls[2].origin + w.calls[2].pathname, 'https://api.the-odds-api.com/v4/sports/soccer_italy_serie_a/events/x1/odds');
  assert.deepEqual(Object.fromEntries(w.calls[2].searchParams), {
    apiKey: KEY, regions: 'eu', markets: 'btts,alternate_totals,alternate_spreads', oddsFormat: 'decimal', dateFormat: 'iso',
  });

  const file = w.gh.data(MATCHES);
  const byId = new Map(file.matches.map((m) => [m.id, m]));
  const extra = { fetchedAt: iso(NOW), ...extractExtraOdds(COMO, config), score: {} };
  assert.deepEqual([byId.get('x1').odds.extra, byId.get('x2').odds.extra], [extra, extra]);
  assert.equal(extra.totals.length + extra.spreads.length, 12);
  assert.deepEqual(byId.get('x0').odds, { h2h: { home: 1.62, draw: 4.04, away: 5.9 }, totals: upcoming('x0', 3).odds.totals, extra: done });
  assert.equal(byId.get('x3').odds.extra, undefined);
  assert.deepEqual(byId.get('e2').score, { home: 2, away: 0 });
  assert.deepEqual([file.oddsFetchedAt, file.scoresFetchedAt], [iso(NOW), iso(NOW)]);
  // 2 (quote) + 2 (risultati) + 3 + 3 (tre mercati per partita)
  assert.equal(file.creditsRemaining, 490);
  assert.deepEqual(w.gh.puts().map((p) => p.message), ['Aggiornamento: quote, risultati e altri mercati']);
  assert.ok(w.logs.some((l) => l.includes('/events/x2/odds: ok, crediti rimasti 490')));
  assert.ok(w.logs.every((l) => !l.includes(KEY)));
});

test('altri mercati: 404 -> extra vuoto; 500 e rete giù -> si riprova al giro dopo; crediti dall\'ultima risposta', async () => {
  const down = (url) => { throw new TypeError(`connessione rifiutata: ${url}`); };
  const events = { a: NOT_FOUND, b: [500, { message: 'boom' }], c: down, d: [200, eventOf('d')] };
  const w = world({ events }, fresh([upcoming('a', 1), upcoming('b', 2), upcoming('c', 3), upcoming('d', 4)]));
  await w.run();
  assert.deepEqual(w.calls.map((u) => u.pathname.split('/').at(-2)), ['a', 'b', 'c', 'd']);
  let file = w.gh.data(MATCHES);
  assert.deepEqual(file.matches.map((m) => m.odds.extra && Object.keys(m.odds.extra.score).length), [0, undefined, undefined, 0]);
  assert.deepEqual(file.matches[0].odds.extra, { fetchedAt: iso(NOW), btts: null, totals: [], spreads: [], score: {} });
  assert.equal(file.matches[3].odds.extra.totals.length, 7);
  assert.equal(file.creditsRemaining, 497);
  assert.deepEqual(w.gh.puts().map((p) => p.message), ['Aggiornamento: altri mercati']);
  assert.ok(['errore 404', 'errore 500', 'chiamata non riuscita'].every((s) => w.logs.some((l) => l.includes(s))));
  assert.ok(w.logs.every((l) => !l.includes(KEY)));

  // giro dopo: solo le due rimaste senza risposta (a è vuota da meno di 12 ore, d è fatta)
  events.b = [200, eventOf('b')];
  events.c = [200, eventOf('c')];
  w.calls.length = 0;
  await w.run();
  assert.deepEqual(w.calls.map((u) => u.pathname.split('/').at(-2)), ['b', 'c']);
  file = w.gh.data(MATCHES);
  assert.ok(file.matches.every((m) => m.odds.extra));
  assert.equal(file.creditsRemaining, 491);
});

test('401 e 429 sugli altri mercati: basta per questo giro, le quote si salvano', async () => {
  for (const status of [401, 429]) {
    const old = { oddsFetchedAt: iso(NOW - 7 * H), scoresFetchedAt: null, matches: [upcoming('a', 1), upcoming('b', 2)] };
    const w = world({ odds: [200, []], events: { a: [status, { message: `chiave ${KEY} non valida` }], b: [200, eventOf('b')] } }, old);
    await w.run();
    assert.deepEqual(w.calls.map((u) => u.pathname.split('/').slice(-2).join('/')), ['soccer_italy_serie_a/odds', 'a/odds']);
    assert.deepEqual(w.gh.data(MATCHES), { ...old, oddsFetchedAt: iso(NOW), creditsRemaining: 498 });
    assert.deepEqual(w.gh.puts().map((p) => p.message), ['Aggiornamento: quote']);
    assert.ok(w.logs.some((l) => l.includes(`errore ${status}`)));
    assert.ok(w.logs.every((l) => !l.includes(KEY)));
  }
});

test('crediti sotto la riserva: niente altri mercati, niente chiamate', async () => {
  const w = world({ events: { a: [200, eventOf('a')] } }, fresh([upcoming('a', 1)], { creditsRemaining: 99 }));
  await w.run();
  assert.deepEqual([w.calls.length, w.gh.puts().length], [0, 0]);
  assert.deepEqual(w.logs, ['Niente da aggiornare.']);
});

test('GitHub rifiuta la scrittura: errore (Action in rosso)', async () => {
  const w = world({ odds: [200, [EVENT]] });
  const noToken = aggiorna({ fetch: w.gh.fetch, now: NOW, env: { ...ENV, GITHUB_TOKEN: '' }, log: () => {} });
  await assert.rejects(noToken, /auth/);
});
