// Test di logic.js: regole del gioco e casi limite veri (niente input malformato).
// Dalla radice del progetto: node --test tests/

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  slugify, round2, normalizeEvent, extractOdds, normalizeScore, matchPhase, getOdds, canBet,
  validateBet, buildBet, settleBet, potentialProfit, groupRounds, currentRound, computeStandings,
  playerHistory, staleMatches, formatKickoff, formatDay, formatUnits, formatOdds, pickLabel, pickLongLabel,
} from '../site/js/core/logic.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const CFG = { minStake: 1, maxStake: 10, totalsLine: 2.5, preferredBookmakers: [], matchDurationMinutes: 110 };
const T0 = Date.parse('2026-12-05T19:45:00Z'); // sabato 5 dicembre 2026, 20:45 a Roma
const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');

/** Partita giocabile alle T0, con sovrascritture. */
const mk = (over = {}) => ({
  id: 'm1', home: 'Inter Milan', away: 'AC Milan', commence: iso(T0), status: 'scheduled', score: null,
  odds: { h2h: { home: 2.1, draw: 3.4, away: 3.2 }, totals: { line: 2.5, over: 1.85, under: 1.95 } }, ...over,
});
const at = (id, ms, over = {}) => mk({ id, commence: iso(ms), ...over });
const done = (id, ms, home, away) => at(id, ms, { status: 'finished', score: { home, away } });

/** Giocata di Anna su m1, con sovrascritture. */
const bt = ({ playerId = 'anna', matchId = 'm1', ...over } = {}) => ({
  id: `${playerId}__${matchId}`, playerId, playerName: 'Anna', matchId, market: 'h2h', pick: 'home', line: null,
  stake: 1, odds: 2, placedAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', ...over,
});

test('slugify: accenti, spazi, maiuscole', () => {
  assert.equal(slugify('  Mário Rossi '), 'mario-rossi');
  assert.equal(slugify("Àlex D'Angelo!!"), 'alex-d-angelo');
  assert.equal(slugify('MARIO'), slugify('mario'));
  assert.equal(slugify('!!!'), '');
});

test('round2: mezzo centesimo lontano da zero, senza errori binari, mai -0', () => {
  assert.deepEqual([1.005, -1.005, 2.675, 0.1 + 0.2, 3 * (2.1 - 1)].map(round2), [1.01, -1.01, 2.68, 0.3, 3.3]);
  assert.ok(Object.is(round2(-0.001), 0));
});

const tot = (point, over, under) => [{ name: 'Over', price: over, point }, { name: 'Under', price: under, point }];
/** Bookmaker come li manda l'API: esiti 1X2 in ordine qualunque, più linee totals. */
const book = (key, [home, draw, away], totals = []) => ({
  key, title: key, last_update: '2026-12-02T18:35:50Z',
  markets: [
    { key: 'h2h', outcomes: [{ name: 'AS Roma', price: away }, { name: 'Bologna', price: home }, { name: 'Draw', price: draw }] },
    ...(totals.length ? [{ key: 'totals', outcomes: totals }] : []),
  ],
});
const event = (bookmakers) => ({
  id: '7a3763ed676aa657abff78f841bb851c', sport_key: 'soccer_italy_serie_a', sport_title: 'Serie A - Italy',
  commence_time: '2026-12-04T19:45:00Z', home_team: 'Bologna', away_team: 'AS Roma', bookmakers,
});
const PINNACLE = book('pinnacle', [4.94, 4.17, 1.69], tot(2.75, 1.87, 2.02)); // niente linea 2.5
const UNIBET = book('unibet_eu', [4.8, 4.1, 1.7], [...tot(2.5, 1.62, 2.3), ...tot(3, 2.1, 1.75)]);
const HILL = book('williamhill', [5, 4.2, 1.66], tot(2.5, 1.66, 2.2));

describe('normalizeEvent', () => {
  test('evento dell\'API -> partita; campi mancanti -> null', () => {
    const ev = event([]);
    assert.deepEqual(normalizeEvent(ev), { id: ev.id, home: 'Bologna', away: 'AS Roma', commence: '2026-12-04T19:45:00Z' });
    const spaced = normalizeEvent({ ...ev, home_team: ' Inter  Milan ', commence_time: '2026-12-04T19:45:00.000Z' });
    assert.deepEqual([spaced.home, spaced.commence], ['Inter Milan', '2026-12-04T19:45:00Z']);
    for (const missing of [{ id: undefined }, { home_team: undefined }, { away_team: '' }, { commence_time: undefined }]) {
      assert.equal(normalizeEvent({ ...ev, ...missing }), null);
    }
  });
});

describe('extractOdds', () => {
  const ALL = event([PINNACLE, UNIBET, HILL]);
  const prefer = (...keys) => ({ ...CFG, preferredBookmakers: keys });

  test('media dei bookmaker con il mercato completo, al centesimo', () => {
    assert.deepEqual(extractOdds(ALL, CFG), { h2h: { home: 4.91, draw: 4.16, away: 1.68 }, totals: { line: 2.5, over: 1.64, under: 2.25 } });
    assert.deepEqual(extractOdds(ALL, prefer('betfair_ex_eu')), extractOdds(ALL, CFG)); // preferito assente
  });

  test('bookmaker preferito: il primo presente; senza quel mercato, per quel mercato vale la media', () => {
    assert.deepEqual(extractOdds(ALL, prefer('pinnacle')), {
      h2h: { home: 4.94, draw: 4.17, away: 1.69 }, totals: { line: 2.5, over: 1.64, under: 2.25 },
    });
    assert.deepEqual(extractOdds(ALL, prefer('betfair_ex_eu', 'williamhill', 'unibet_eu')), {
      h2h: { home: 5, draw: 4.2, away: 1.66 }, totals: { line: 2.5, over: 1.66, under: 2.2 },
    });
  });

  test('evento senza totals alla linea 2.5 -> totals null; la linea viene dalla configurazione', () => {
    assert.deepEqual(extractOdds(event([PINNACLE]), CFG), { h2h: { home: 4.94, draw: 4.17, away: 1.69 }, totals: null });
    assert.deepEqual(extractOdds(ALL, { ...CFG, totalsLine: 3 }).totals, { line: 3, over: 2.1, under: 1.75 });
  });

  test('un bookmaker con il mercato incompleto non entra nella media; nessun bookmaker -> null', () => {
    const partial = book('x', [9, 9, 9]);
    partial.markets[0].outcomes.pop(); // niente pareggio
    assert.deepEqual(extractOdds(event([partial, HILL]), CFG).h2h, { home: 5, draw: 4.2, away: 1.66 });
    assert.deepEqual(extractOdds(event([]), CFG), { h2h: null, totals: null });
  });
});

test('normalizeScore: gol come stringhe abbinati per nome squadra; non conclusa o punteggio incompleto', () => {
  const ev = {
    id: '3876ad367184af2f8fc04a544fc894aa', sport_key: 'soccer_italy_serie_a', commence_time: '2026-11-29T19:45:00Z',
    completed: true, home_team: 'Como', away_team: 'Juventus',
    scores: [{ name: 'Juventus', score: '0' }, { name: 'Como', score: '3' }], last_update: '2026-11-30T00:07:12Z',
  };
  assert.deepEqual(normalizeScore(ev), { id: ev.id, completed: true, score: { home: 3, away: 0 } });
  assert.deepEqual(normalizeScore({ ...ev, completed: false, scores: null }), { id: ev.id, completed: false, score: null });
  assert.equal(normalizeScore({ ...ev, scores: [{ name: 'Como', score: '3' }] }).score, null);
  assert.equal(normalizeScore({ ...ev, id: undefined }), null);
});

describe('matchPhase e canBet', () => {
  const m = mk();
  const noTotals = { ...m, odds: { h2h: m.odds.h2h, totals: null } };

  test('upcoming / live / awaiting attorno al calcio d\'inizio; finished e void contano più dell\'orario', () => {
    assert.deepEqual([T0 - 1, T0, T0 + 110 * MIN - 1, T0 + 110 * MIN].map((t) => matchPhase(m, t)),
      ['upcoming', 'live', 'live', 'awaiting']);
    assert.equal(matchPhase(m, T0 + 95 * MIN, 90), 'awaiting');
    assert.equal(matchPhase({ ...m, status: 'finished', score: { home: 1, away: 0 } }, T0 - DAY), 'finished');
    assert.equal(matchPhase({ ...m, status: 'void' }, T0 - DAY), 'void');
  });

  test('si gioca solo prima del calcio d\'inizio e con il mercato quotato', () => {
    assert.deepEqual([canBet(m, 'h2h', T0 - MIN), canBet(m, 'totals', T0 - MIN), canBet(m, 'h2h', T0)], [true, true, false]);
    assert.equal(canBet(noTotals, 'totals', T0 - MIN), false);
    assert.deepEqual([getOdds(m, 'totals', 'under'), getOdds(noTotals, 'totals', 'over')], [1.95, null]);
  });
});

describe('validateBet', () => {
  const m = mk();
  const now = T0 - HOUR;
  const ok = { playerName: 'Anna', market: 'h2h', pick: 'home', stake: 5 };
  const check = (input, match = m, t = now, cfg = CFG) => validateBet(input, match, t, cfg);
  const no = (error) => ({ ok: false, error });

  test('giocate valide (puntata numero o stringa)', () => {
    for (const input of [ok, { ...ok, market: 'totals', pick: 'over', stake: '10' }, { ...ok, stake: ' 1 ' }]) {
      assert.deepEqual(check(input), { ok: true });
    }
  });

  test('nome', () => {
    assert.deepEqual(check({ ...ok, playerName: '   ' }), no('Scrivi il tuo nome prima di giocare.'));
    assert.deepEqual(check({ ...ok, playerName: 'a'.repeat(24) }), { ok: true });
    assert.deepEqual(check({ ...ok, playerName: 'a'.repeat(25) }), no('Il nome può avere al massimo 24 caratteri.'));
    assert.deepEqual(check({ ...ok, playerName: 'Anna' + '\u{1F600}'.repeat(20) }), { ok: true }); // caratteri, non UTF-16
    assert.deepEqual(check({ ...ok, playerName: '!?' }), no('Il nome deve contenere almeno una lettera o un numero.'));
  });

  test('partita sparita, annullata, finita o iniziata', () => {
    assert.deepEqual(validateBet(ok, undefined, now, CFG), no('Partita non trovata: forse è stata eliminata.'));
    assert.deepEqual(check(ok, { ...m, status: 'void' }), no('La partita è stata annullata: non si accettano pronostici.'));
    assert.deepEqual(check(ok, { ...m, status: 'finished', score: { home: 0, away: 0 } }),
      no('La partita è già terminata: non si accettano pronostici.'));
    assert.deepEqual(check(ok, m, T0), no('La partita è già iniziata: i pronostici sono chiusi.'));
    assert.deepEqual(check(ok, m, T0 + DAY), no('La partita è già iniziata: i pronostici sono chiusi.'));
  });

  test('mercato, scelta, quota', () => {
    assert.deepEqual(check({ ...ok, market: 'btts' }), no('Tipo di scommessa non valido: scegli 1 X 2 oppure Under/Over.'));
    assert.deepEqual(check({ ...ok, pick: 'over' }), no('Scelta non valida per questo tipo di scommessa.'));
    assert.deepEqual(check({ ...ok, market: 'totals', pick: 'under' }, { ...m, odds: { h2h: m.odds.h2h, totals: null } }),
      no('Quota non disponibile per questa scelta: riprova più tardi.'));
  });

  test('puntata', () => {
    for (const stake of ['', 'tanti']) assert.deepEqual(check({ ...ok, stake }), no('Indica una puntata fra 1 e 10 unità.'));
    assert.deepEqual(check({ ...ok, stake: '2.5' }), no('La puntata deve essere un numero intero fra 1 e 10 unità.'));
    for (const stake of [0, 11]) assert.deepEqual(check({ ...ok, stake }), no('La puntata deve essere fra 1 e 10 unità.'));
    const cfg = { ...CFG, minStake: 2, maxStake: 20 };
    assert.deepEqual(check({ ...ok, stake: 20 }, m, now, cfg), { ok: true });
    assert.deepEqual(check({ ...ok, stake: 1 }, m, now, cfg), no('La puntata deve essere fra 2 e 20 unità.'));
  });
});

describe('buildBet', () => {
  const now = Date.parse('2026-12-04T10:00:00Z');
  const nowIso = '2026-12-04T10:00:00.000Z';

  test('giocata totals: linea e quota bloccate, nome ripulito', () => {
    assert.deepEqual(buildBet({ playerName: '  Mário   Rossi ', market: 'totals', pick: 'over', stake: '3' }, mk(), now), {
      id: 'mario-rossi__m1', playerId: 'mario-rossi', playerName: 'Mário Rossi', matchId: 'm1', market: 'totals',
      pick: 'over', line: 2.5, stake: 3, odds: 1.85, placedAt: nowIso, updatedAt: nowIso,
    });
  });

  test('modifica: stesso id, placedAt conservato, quota attuale; h2h senza linea', () => {
    const bet = buildBet({ playerName: 'Anna', market: 'h2h', pick: 'draw', stake: 1 }, mk(), now, bt());
    assert.deepEqual([bet.id, bet.placedAt, bet.updatedAt, bet.odds, bet.line], ['anna__m1', '2026-12-01T10:00:00.000Z', nowIso, 3.4, null]);
  });
});

describe('settleBet e potentialProfit', () => {
  const fin = (home, away, over = {}) => mk({ status: 'finished', score: { home, away }, ...over });
  const is = (outcome, profit) => ({ outcome, profit });

  test('1 X 2 (pareggio compreso)', () => {
    assert.deepEqual(settleBet(bt({ pick: 'home', stake: 10, odds: 2.1 }), fin(2, 1)), is('won', 11));
    assert.deepEqual(settleBet(bt({ pick: 'away', stake: 10, odds: 2.1 }), fin(2, 1)), is('lost', -10));
    assert.deepEqual(settleBet(bt({ pick: 'draw', stake: 3, odds: 3.3 }), fin(1, 1)), is('won', 6.9));
    assert.deepEqual(settleBet(bt({ pick: 'draw', stake: 3, odds: 3.3 }), fin(0, 1)), is('lost', -3));
    assert.deepEqual(settleBet(bt({ pick: 'draw', stake: 3, odds: 3.3 }), fin(2, 1)), is('lost', -3));
    assert.deepEqual(settleBet(bt({ pick: 'away', stake: 3, odds: 2.1 }), fin(0, 1)), is('won', 3.3));
  });

  test('Under/Over; gol == linea -> void; vale la linea della giocata', () => {
    const over = bt({ market: 'totals', pick: 'over', line: 2.5, stake: 5, odds: 1.9 });
    const under = { ...over, pick: 'under' };
    assert.deepEqual(settleBet(over, fin(2, 1)), is('won', 4.5));
    assert.deepEqual(settleBet(under, fin(2, 1)), is('lost', -5));
    assert.deepEqual(settleBet(under, fin(0, 0)), is('won', 4.5));
    assert.deepEqual(settleBet({ ...over, line: 3 }, fin(2, 1)), is('void', 0));
    assert.deepEqual(settleBet({ ...under, line: 2 }, fin(1, 1)), is('void', 0));
    assert.deepEqual(settleBet(over, fin(2, 1, { odds: { h2h: null, totals: { line: 3.5, over: 2, under: 1.8 } } })), is('won', 4.5));
  });

  test('partita annullata -> void; non finita o sparita -> pending', () => {
    assert.deepEqual(settleBet(bt(), mk({ status: 'void' })), is('void', 0));
    assert.deepEqual(settleBet(bt({ market: 'totals', pick: 'over', line: 2.5 }), mk({ status: 'void' })), is('void', 0));
    assert.deepEqual(settleBet(bt(), mk()), is('pending', 0));
    assert.deepEqual(settleBet(bt(), undefined), is('pending', 0));
  });

  test('finita senza punteggio (file corretto a mano male) -> pending, anche in classifica', () => {
    const broken = mk({ status: 'finished', score: null });
    assert.deepEqual(settleBet(bt(), broken), is('pending', 0));
    assert.equal(computeStandings([bt()], [broken])[0].pending, 1);
  });

  test('potentialProfit al centesimo', () => {
    assert.deepEqual([[3, 2.1], [10, 2.1], [3, 1.85], [7, 1.33]].map(([s, o]) => potentialProfit(s, o)), [3.3, 11, 2.55, 2.31]);
  });
});

describe('formattazione', () => {
  test('calcio d\'inizio e giorno nell\'ora di Roma', () => {
    assert.deepEqual(['2026-12-05T19:45:00Z', '2026-12-05T23:00:00Z', '2026-07-15T18:45:00Z'].map(formatKickoff),
      ['sab 5 dic, 20:45', 'dom 6 dic, 00:00', 'mer 15 lug, 20:45']);
    assert.deepEqual(['2026-12-05T19:45:00Z', '2026-09-01T10:00:00Z'].map(formatDay), ['sabato 5 dicembre', 'martedì 1 settembre']);
  });

  test('cambio dell\'ora: 29 marzo e 25 ottobre 2026', () => {
    assert.deepEqual(['2026-03-29T00:30:00Z', '2026-03-29T01:30:00Z', '2026-10-25T00:30:00Z', '2026-10-25T01:30:00Z'].map(formatKickoff),
      ['dom 29 mar, 01:30', 'dom 29 mar, 03:30', 'dom 25 ott, 02:30', 'dom 25 ott, 02:30']);
    assert.equal(formatDay('2026-10-24T22:30:00Z'), 'domenica 25 ottobre');
  });

  test('unità con segno e vero segno meno; quote', () => {
    assert.deepEqual([12.5, -3, 0, -0.004, 1234.5].map(formatUnits), ['+12,50', '\u22123,00', '0,00', '0,00', '+1234,50']);
    assert.deepEqual([2.1, null].map(formatOdds), ['2,10', '–']);
  });

  test('etichette delle scelte', () => {
    const m = mk();
    assert.deepEqual(['home', 'draw', 'away'].map((p) => pickLabel('h2h', p, m)), ['1', 'X', '2']);
    assert.equal(pickLabel('totals', 'over', m), 'Over 2.5');
    assert.equal(pickLabel('totals', 'under', { line: 3.5 }), 'Under 3.5'); // linea della giocata
    assert.equal(pickLabel('totals', 'under', mk({ odds: { h2h: null, totals: null } })), 'Under 2.5');
    assert.deepEqual(['home', 'draw', 'away'].map((p) => pickLongLabel('h2h', p, m)),
      ['Vittoria Inter Milan', 'Pareggio', 'Vittoria AC Milan']);
    assert.equal(pickLongLabel('totals', 'under', m), 'Under 2.5 gol');
    // partita non più in calendario
    assert.deepEqual(['home', 'away'].map((p) => pickLongLabel('h2h', p, { home: '', away: '' })),
      ['Vittoria squadra di casa', 'Vittoria squadra ospite']);
  });
});

const TEAMS = Array.from({ length: 24 }, (_, i) => `Squadra ${String.fromCharCode(65 + i)}`);
const gm = (id, home, away, when) => at(id, typeof when === 'number' ? when : Date.parse(when), { home, away, odds: { h2h: null, totals: null } });

describe('groupRounds', () => {
  // [id, etichetta] delle giornate formate da partite di squadre tutte diverse
  const roundsAt = (...when) => groupRounds(when.map((w, i) => gm(`x${i}`, TEAMS[2 * i], TEAMS[2 * i + 1], w))).map((r) => [r.id, r.label]);

  test('una giornata di Serie A da venerdì a lunedì', () => {
    const when = ['2026-12-04T19:45:00Z', '2026-12-05T14:00:00Z', '2026-12-05T17:00:00Z', '2026-12-05T19:45:00Z',
      '2026-12-06T11:30:00Z', '2026-12-06T14:00:00Z', '2026-12-06T17:00:00Z', '2026-12-06T19:45:00Z',
      '2026-12-07T17:30:00Z', '2026-12-07T19:45:00Z'];
    const ms = when.map((w, i) => gm(`m${i}`, TEAMS[2 * i], TEAMS[2 * i + 1], w));
    assert.deepEqual(groupRounds([...ms].reverse()), [{
      id: 'r-2026-12-04', label: 'Giornata 4–7 dic', start: '2026-12-04T19:45:00Z', end: '2026-12-07T19:45:00Z',
      matchIds: ms.map((m) => m.id),
    }]);
  });

  test('una squadra che torna in campo apre una nuova giornata (anche un recupero)', () => {
    const rounds = groupRounds([gm('a', 'Inter Milan', 'AC Milan', T0), gm('b', 'AS Roma', 'Lazio', T0 + HOUR),
      gm('c', 'Napoli', 'Inter Milan', T0 + DAY), gm('d', 'Torino', 'Genoa', T0 + DAY + HOUR)]);
    assert.deepEqual(rounds.map((r) => r.matchIds), [['a', 'b'], ['c', 'd']]);
  });

  test('al massimo 10 partite; id dello stesso giorno -> suffisso -2', () => {
    const start = Date.parse('2026-12-05T10:00:00Z');
    const rounds = groupRounds(Array.from({ length: 11 }, (_, i) =>
      gm(`m${String(i).padStart(2, '0')}`, TEAMS[2 * i], TEAMS[2 * i + 1], start + i * HOUR)));
    assert.deepEqual(rounds.map((r) => [r.id, r.label, r.matchIds.length]),
      [['r-2026-12-05', 'Giornata 5 dic', 10], ['r-2026-12-05-2', 'Giornata 5 dic', 1]]);
  });

  test('buco di 3 giorni dalla partita precedente (non dalla prima della giornata)', () => {
    assert.equal(roundsAt(T0, T0 + 3 * DAY).length, 2);
    assert.equal(roundsAt(T0, T0 + 3 * DAY - MIN).length, 1);
    assert.deepEqual(roundsAt(T0, T0 + 2 * DAY, T0 + 4 * DAY), [['r-2026-12-05', 'Giornata 5–9 dic']]);
  });

  test('etichette a cavallo di mese e di anno; a pari orario ordine per id', () => {
    assert.deepEqual(roundsAt('2026-11-30T19:45:00Z', '2026-12-01T19:45:00Z'), [['r-2026-11-30', 'Giornata 30 nov – 1 dic']]);
    assert.deepEqual(roundsAt('2026-12-31T19:45:00Z', '2027-01-02T14:00:00Z'), [['r-2026-12-31', 'Giornata 31 dic – 2 gen']]);
    assert.deepEqual(groupRounds([gm('z', 'A', 'B', T0), gm('b', 'C', 'D', T0), gm('a', 'E', 'F', T0 - HOUR)])[0].matchIds, ['a', 'b', 'z']);
  });

  test('id ed etichetta usano il giorno di Roma, anche a cavallo del cambio dell\'ora', () => {
    assert.deepEqual(roundsAt('2026-12-05T23:30:00Z'), [['r-2026-12-06', 'Giornata 6 dic']]);
    // 25 ottobre: 22:30Z è mezzanotte e mezza con l'ora legale, 23:30 con quella solare.
    assert.deepEqual(roundsAt('2026-10-24T22:30:00Z', '2026-10-25T22:30:00Z', '2026-10-25T23:30:00Z'),
      [['r-2026-10-25', 'Giornata 25–26 ott']]);
    assert.deepEqual(roundsAt('2026-03-28T23:30:00Z', '2026-03-29T22:30:00Z'), [['r-2026-03-29', 'Giornata 29–30 mar']]);
  });
});

describe('currentRound e staleMatches', () => {
  const now = T0;
  const r1 = { id: 'r1', matchIds: ['a', 'b'] };
  const r2 = { id: 'r2', matchIds: ['c', 'd'] };

  test('la prima giornata con una partita ancora da chiudere', () => {
    const matches = [done('a', now - 5 * DAY, 1, 0), done('b', now - 5 * DAY, 2, 2), at('c', now + DAY), at('d', now + DAY)];
    assert.equal(currentRound([r1, r2], matches, now), r2);
    // partita giocata ma senza risultato: la giornata resta attiva
    const waiting = [done('a', now - DAY, 1, 0), at('b', now - DAY), at('c', now + DAY)];
    assert.equal(currentRound([r1, r2], waiting, now), r1);
  });

  test('le partite stale non tengono attiva una giornata vecchia (3 giorni esatti: non ancora)', () => {
    const stale = [done('a', now - 4 * DAY, 1, 0), at('b', now - 3 * DAY - 1), at('c', now + DAY)];
    assert.equal(currentRound([r1, r2], stale, now), r2);
    const edge = [done('a', now - 4 * DAY, 1, 0), at('b', now - 3 * DAY), at('c', now + DAY)];
    assert.equal(currentRound([r1, r2], edge, now), r1);
  });

  test('tutto chiuso -> l\'ultima; nessuna giornata -> null', () => {
    const closed = [done('a', now - 9 * DAY, 1, 0), at('b', now - 9 * DAY, { status: 'void' }), done('c', now - 2 * DAY, 0, 0),
      at('d', now - 4 * DAY)];
    assert.equal(currentRound([r1, r2], closed, now), r2);
    assert.equal(currentRound([], [], now), null);
  });

  test('staleMatches: scheduled iniziate da più di 3 giorni', () => {
    const old = at('old', now - 3 * DAY - 1);
    const list = [old, at('edge', now - 3 * DAY), done('fin', now - 9 * DAY, 1, 0), at('vd', now - 9 * DAY, { status: 'void' })];
    assert.deepEqual(staleMatches(list, now), [old]);
  });
});

/** m1 2-1, m2 0-0, m3 annullata, m4 da giocare. */
function scenario() {
  const matches = [done('m1', T0 - 3 * DAY, 2, 1), done('m2', T0 - 2 * DAY, 0, 0), at('m3', T0 - DAY, { status: 'void' }), at('m4', T0 + DAY)];
  const bets = [
    bt({ matchId: 'm1', pick: 'home', stake: 10, odds: 2.1 }),
    bt({ matchId: 'm2', market: 'totals', pick: 'under', line: 2.5, stake: 5, odds: 1.9 }),
    bt({ matchId: 'm3', pick: 'home', stake: 3, odds: 2 }),
    bt({ matchId: 'm4', pick: 'away', stake: 2, odds: 3 }),
    bt({ playerId: 'bruno', playerName: 'Bruno', matchId: 'm1', pick: 'away', stake: 4, odds: 3.5 }),
    bt({ playerId: 'bruno', playerName: 'Bruno', matchId: 'm2', pick: 'draw', stake: 2, odds: 3.2 }),
  ];
  return { matches, bets };
}

describe('computeStandings', () => {
  test('tutti i campi della classifica', () => {
    const { matches, bets } = scenario();
    assert.deepEqual(computeStandings(bets, matches), [
      { playerId: 'anna', playerName: 'Anna', profit: 15.5, staked: 15, bets: 4, settled: 3, won: 2, lost: 0, void: 1,
        pending: 1, yield: 103.3, form: ['W', 'W', 'V'], rank: 1 },
      { playerId: 'bruno', playerName: 'Bruno', profit: 0.4, staked: 6, bets: 2, settled: 2, won: 1, lost: 1, void: 0,
        pending: 0, yield: 6.7, form: ['L', 'W'], rank: 2 },
    ]);
  });

  test('classifica di una giornata (matchIds)', () => {
    const { matches, bets } = scenario();
    const rows = computeStandings(bets, matches, { matchIds: ['m1'] });
    assert.deepEqual(rows.map((r) => [r.playerId, r.profit, r.bets, r.rank]), [['anna', 11, 1, 1], ['bruno', -4, 1, 2]]);
    assert.deepEqual(computeStandings(bets, matches, { matchIds: [] }), []);
  });

  test('stesso profitto e yield -> stesso rank, il successivo salta; poi nome', () => {
    const matches = [done('m1', T0, 2, 0)];
    const rows = computeStandings([
      bt({ playerId: 'zeno', playerName: 'Zeno', stake: 5 }),
      bt({ playerId: 'bea', playerName: 'Bea', pick: 'away', stake: 5 }),
      bt({ playerId: 'ada', playerName: 'Ada', stake: 5 }),
    ], matches);
    assert.deepEqual(rows.map((r) => [r.playerName, r.rank]), [['Ada', 1], ['Zeno', 1], ['Bea', 3]]);
  });

  test('stesso profitto: prima lo yield più alto (rank diversi); a pari yield più vinte (stesso rank)', () => {
    const matches = [done('m1', T0, 2, 0), done('m2', T0 + HOUR, 2, 0)];
    const byYield = computeStandings([
      bt({ playerId: 'ada', playerName: 'Ada', matchId: 'm1', stake: 2, odds: 3 }), // +4
      bt({ playerId: 'ada', playerName: 'Ada', matchId: 'm2', pick: 'away', stake: 2, odds: 3 }), // -2
      bt({ playerId: 'zeno', playerName: 'Zeno', matchId: 'm1', stake: 2, odds: 2 }), // +2
    ], matches);
    assert.deepEqual(byYield.map((r) => [r.playerName, r.profit, r.yield, r.rank]), [['Zeno', 2, 100, 1], ['Ada', 2, 50, 2]]);
    const byWon = computeStandings([
      bt({ playerId: 'ada', playerName: 'Ada', matchId: 'm1', stake: 2, odds: 2 }),
      bt({ playerId: 'zeno', playerName: 'Zeno', matchId: 'm1', stake: 1, odds: 2 }),
      bt({ playerId: 'zeno', playerName: 'Zeno', matchId: 'm2', stake: 1, odds: 2 }),
    ], matches);
    assert.deepEqual(byWon.map((r) => [r.playerName, r.won, r.rank]), [['Zeno', 2, 1], ['Ada', 1, 1]]);
  });

  test('somme esatte al centesimo', () => {
    const matches = ['m1', 'm2', 'm3'].map((id, i) => done(id, T0 + i * HOUR, 1, 0));
    const [row] = computeStandings(matches.map((m) => bt({ matchId: m.id, odds: 1.1 })), matches);
    assert.deepEqual([row.profit, row.yield], [0.3, 10]);
  });

  test('forma: ultime 5 giocate chiuse in ordine di partita', () => {
    const matches = Array.from({ length: 7 }, (_, i) => done(`d${i}`, T0 + i * DAY, 1, 0));
    const picks = ['home', 'away', 'home', 'home', 'away', 'away', 'home']; // W L W W L L W
    const [row] = computeStandings(picks.map((pick, i) => bt({ matchId: `d${i}`, pick })).reverse(), matches);
    assert.deepEqual(row.form, ['W', 'W', 'L', 'L', 'W']);
  });

  test('nome dalla giocata più recente; giocata su partita sparita resta pending', () => {
    const matches = [done('m1', T0, 1, 0), done('m2', T0 + HOUR, 1, 0)];
    const rows = computeStandings([
      bt({ matchId: 'm2', playerName: 'ANNA', updatedAt: '2026-12-02T10:00:00.000Z' }),
      bt({ matchId: 'm1' }),
      bt({ matchId: 'sparita' }),
    ], matches);
    assert.deepEqual(rows.map((r) => [r.playerName, r.bets, r.pending, r.profit]), [['ANNA', 3, 1, 2]]);
  });
});

describe('playerHistory', () => {
  test('profitto cumulato in ordine di partita', () => {
    const { matches, bets } = scenario();
    const h = playerHistory('anna', [...bets].reverse(), matches);
    assert.deepEqual(h.map((x) => [x.match.id, x.outcome, x.profit, x.cumulative]), [
      ['m1', 'won', 11, 11], ['m2', 'won', 4.5, 15.5], ['m3', 'void', 0, 15.5], ['m4', 'pending', 0, 15.5],
    ]);
    assert.deepEqual(playerHistory('bruno', bets, matches).map((x) => x.cumulative), [-4, 0.4]);
    assert.deepEqual(playerHistory('carla', bets, matches), []);
  });

  test('a pari orario conta la giocata; partita sparita in fondo con match null', () => {
    const matches = [done('a', T0, 1, 0), done('b', T0, 1, 0)];
    const h = playerHistory('anna', [
      bt({ matchId: 'zz', updatedAt: '2026-11-01T00:00:00.000Z' }),
      bt({ matchId: 'a', updatedAt: '2026-12-01T11:00:00.000Z' }),
      bt({ matchId: 'b', updatedAt: '2026-12-01T09:00:00.000Z' }),
    ], matches);
    assert.deepEqual(h.map((x) => [x.bet.matchId, x.match && x.match.id, x.outcome, x.cumulative]), [
      ['b', 'b', 'won', 1], ['a', 'a', 'won', 2], ['zz', null, 'pending', 2],
    ]);
  });
});
