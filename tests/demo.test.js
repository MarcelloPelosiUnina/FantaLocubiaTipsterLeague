import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildDemo, loadDemo, DEMO_PIN } from '../site/js/core/demo.js';
import { createLocalFiles, createStore } from '../site/js/core/store.js';
import { getOdds, moreMarkets, settleBet } from '../site/js/core/logic.js';
import { fakeStorage } from './fakes.js';

const NOW = Date.parse('2026-12-02T23:30:00Z');
const sha = (s) => createHash('sha256').update(s).digest('hex');

test('buildDemo: deterministico, una giornata conclusa e una in arrivo', async () => {
  const demo = await buildDemo(NOW);
  assert.deepEqual(await buildDemo(NOW), demo);
  const { matches } = demo.matches;
  const past = matches.slice(0, 10);
  const next = matches.slice(10);
  assert.equal(matches.length, 20);
  assert.ok(past.every((m) => m.status === 'finished' && m.score && Date.parse(m.commence) + 110 * 60000 < NOW));
  assert.ok(next.every((m) => m.status === 'scheduled' && !m.score && Date.parse(m.commence) > NOW && m.odds.h2h && m.odds.totals));
  for (const round of [past, next]) assert.equal(new Set(round.flatMap((m) => [m.home, m.away])).size, 20);
});

test('buildDemo: 4 giocatori con PIN 0000 e giocate valide', async () => {
  const { matches, league } = await buildDemo(NOW);
  const byId = new Map(matches.matches.map((m) => [m.id, m]));
  assert.equal(league.players.length, 4);
  for (const p of league.players) assert.equal(p.pinHash, sha(`${p.id}:${DEMO_PIN}`));
  assert.equal(new Set(league.bets.map((b) => b.id)).size, league.bets.length);
  for (const b of league.bets) {
    const m = byId.get(b.matchId);
    assert.equal(b.id, `${b.playerId}__${b.matchId}`);
    assert.ok(Date.parse(b.updatedAt) < Math.min(Date.parse(m.commence), NOW));
    assert.ok(b.odds > 1);
    assert.equal(b.odds, getOdds(m, b.market, b.pick, b.line));
    assert.equal(typeof b.line, b.market === 'totals' || b.market === 'spreads' ? 'number' : 'object');
  }
  assert.ok(league.bets.some((b) => byId.get(b.matchId).status === 'scheduled'));
});

test('buildDemo: altri mercati su tutte le partite in arrivo, risultato esatto su una; giocate su tutti i mercati', async () => {
  const { matches, league } = await buildDemo(NOW);
  const next = matches.matches.slice(10);
  for (const m of next) {
    assert.deepEqual(moreMarkets(m).map((g) => g.market).slice(0, 7), ['dc', 'dnb', 'btts', 'mgh', 'mga', 'totals', 'spreads'], m.id);
  }
  assert.deepEqual(next.filter((m) => Object.keys(m.odds.extra.score).length).map((m) => m.id), ['demo-19']);
  assert.deepEqual([...new Set(league.bets.map((b) => b.market))].sort(),
    ['btts', 'dc', 'dnb', 'h2h', 'mga', 'mgh', 'score', 'spreads', 'totals']);
  // fra le concluse: un pareggio rimborsato e un Over su linea intera finiti nulli; un multigol già chiuso
  const byId = new Map(matches.matches.map((m) => [m.id, m]));
  const mg = league.bets.filter((b) => b.market.startsWith('mg')).map((b) => [b.market, b.pick, b.line, settleBet(b, byId.get(b.matchId)).outcome]);
  assert.deepEqual(mg, [['mgh', '1-2', null, 'pending'], ['mga', '2-3', null, 'won']]);
  const voids = league.bets.filter((b) => settleBet(b, byId.get(b.matchId)).outcome === 'void').map((b) => [b.market, b.line]);
  assert.deepEqual(voids, [['dnb', null], ['totals', 2]]);
});

test('loadDemo: sostituisce i dati locali; si entra con PIN 0000', async () => {
  const files = createLocalFiles({ storage: fakeStorage() });
  const store = createStore({ files });
  await store.register('Zoe');
  assert.deepEqual(await loadDemo(files, NOW), { ok: true });
  const res = await store.load();
  assert.deepEqual(res.players.map((p) => p.name), ['Marco', 'Giulia', 'Luca', 'Sara']);
  assert.equal(res.matches.length, 20);
  assert.equal(res.bets.length, (await buildDemo(NOW)).league.bets.length);
  assert.equal((await store.login('Giulia', DEMO_PIN)).ok, true);
});
