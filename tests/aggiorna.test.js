import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aggiorna } from '../scripts/aggiorna.mjs';
import { MATCHES, LEAGUE } from '../site/js/core/store.js';
import { fakeGithub } from './fakes.js';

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

/** GitHub finto + The Odds API finta. api.odds / api.scores = [status, corpo] oppure una funzione che lancia. */
function world(api = {}, matchesFile = null) {
  const gh = fakeGithub();
  if (matchesFile) {
    gh.set(LEAGUE, { players: [], bets: [] });
    gh.set(MATCHES, matchesFile);
  }
  const calls = [];
  const logs = [];
  const fetch = async (url, init) => {
    if (url.startsWith('https://api.github.com/')) return gh.fetch(url, init);
    const u = new URL(url);
    calls.push(u);
    const answer = api[u.pathname.split('/').pop()] ?? [200, []];
    if (typeof answer === 'function') return answer(url);
    return new Response(JSON.stringify(answer[1]), { status: answer[0], headers: { 'x-requests-remaining': '480', 'x-requests-used': '20' } });
  };
  const run = () => aggiorna({ fetch, now: NOW, env: ENV, log: (s) => logs.push(s) });
  return { gh, calls, logs, run };
}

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
  assert.ok(w.logs.some((l) => l.includes('crediti rimasti 480')));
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
    assert.deepEqual(w.gh.data(MATCHES), { ...old, oddsFetchedAt: iso(NOW) });
    assert.ok(w.logs.some((l) => l.includes(`errore ${status}`)));
    assert.ok(w.logs.every((l) => !l.includes(KEY)));
  }
});

test('GitHub rifiuta la scrittura: errore (Action in rosso)', async () => {
  const w = world({ odds: [200, [EVENT]] });
  const noToken = aggiorna({ fetch: w.gh.fetch, now: NOW, env: { ...ENV, GITHUB_TOKEN: '' }, log: () => {} });
  await assert.rejects(noToken, /auth/);
});
