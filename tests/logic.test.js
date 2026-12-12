// Test di logic.js: regole del gioco e casi limite veri (niente input malformato).
// Dalla radice del progetto: node --test "tests/*.test.js"

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  slugify, round2, normalizeEvent, extractOdds, extractExtraOdds, normalizeScore, matchPhase, getOdds, canBet,
  moreMarkets, validateBet, buildBet, settleBet, potentialProfit, groupRounds, currentRound, computeStandings,
  playerHistory, staleMatches, formatKickoff, formatDay, formatUnits, formatOdds, pickLabel, pickLongLabel, multigol,
} from '../site/js/core/logic.js';

// Risposta vera di /events/{id}/odds per Como–Bologna (11 dicembre 2026), ridotta ai mercati che servono.
const COMO = JSON.parse(readFileSync(new URL('./como-bologna.json', import.meta.url), 'utf8'));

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
/** m1 con gli altri mercati di Como–Bologna (media dei bookmaker). */
const EXTRA = { fetchedAt: '2026-12-04T10:00:00Z', ...extractExtraOdds(COMO, CFG) };
const withExtra = (over = {}) => mk({ odds: { ...mk().odds, extra: EXTRA }, ...over });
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

describe('extractExtraOdds (risposta vera di Como–Bologna)', () => {
  const x = extractExtraOdds(COMO, CFG);
  const line = (list, l) => list.find((t) => t.line === l);

  test('Gol / No gol: media dei 4 bookmaker; preferito se c\'è', () => {
    assert.deepEqual(x.btts, { yes: 1.82, no: 2 }); // (1.88+1.7+1.8+1.9)/4, (1.97+2.05+1.92+2.04)/4
    assert.deepEqual(extractExtraOdds(COMO, { ...CFG, preferredBookmakers: ['pinnacle'] }).btts, { yes: 1.88, no: 1.97 });
  });

  test('Under/Over: solo linee .0 e .5, senza la 2.5 principale, crescenti; coppie complete dello stesso bookmaker', () => {
    assert.deepEqual(x.totals.map((t) => t.line), [1.5, 2, 3, 3.5, 4, 4.5, 5.5]);
    assert.deepEqual(line(x.totals, 3.5), { line: 3.5, over: 2.9, under: 1.4 }); // 5 bookmaker
    assert.deepEqual(line(x.totals, 4), { line: 4, over: 4.83, under: 1.18 }); // 1xbet e coolbet: 2 bastano
  });

  test('Handicap: casa con point p e ospite con point −p dello stesso bookmaker; |linea| ≥ 1', () => {
    assert.deepEqual(x.spreads.map((s) => s.line), [-3, -2.5, -2, -1.5, -1]);
    // −1: Como −1 / Bologna +1 da pinnacle, 1xbet, coolbet
    assert.deepEqual(line(x.spreads, -1), { line: -1, home: 2.01, away: 1.85 });
    assert.deepEqual(line(extractExtraOdds(COMO, { ...CFG, preferredBookmakers: ['pinnacle'] }).spreads, -2), { line: -2, home: 4.38, away: 1.24 });
  });

  test('filtro di qualità: una linea di un solo bookmaker non c\'è, a meno che sia il preferito', () => {
    // +1: Como +1 / Bologna −1. 1xbet ha Como +1 a 1 (coppia scartata): resta solo coolbet. 6.5: solo 1xbet
    assert.deepEqual([line(x.spreads, 1), line(x.totals, 6.5)], [undefined, undefined]);
    const cool = extractExtraOdds(COMO, { ...CFG, preferredBookmakers: ['coolbet'] });
    assert.deepEqual(line(cool.spreads, 1), { line: 1, home: 1.05, away: 13.5 }); // 1,05 basta
    assert.equal(line(cool.totals, 6.5), undefined); // coolbet non ce l'ha: 1xbet da solo no
  });

  test('filtro di qualità: una linea con una quota sotto 1,05 non c\'è, nemmeno dal preferito', () => {
    // 0.5: Over di williamhill 1.04 e codere 1.03 -> 1,04. 5: Under 1.04 da 1xbet e coolbet. 5.5: Under 1,0467 -> 1,05
    assert.deepEqual([line(x.totals, 0.5), line(x.totals, 5)], [undefined, undefined]);
    assert.deepEqual(line(x.totals, 5.5), { line: 5.5, over: 8.22, under: 1.05 });
    assert.equal(line(extractExtraOdds(COMO, { ...CFG, preferredBookmakers: ['williamhill'] }).totals, 0.5), undefined);
  });

  test('filtro di qualità: una linea che contraddice la precedente non c\'è (Over 5 più alto di Over 5.5)', () => {
    const outcomes = (rows) => rows.flatMap(([name, point, price]) => [{ name, point, price }]);
    const bk = (key, totals, spreads) => ({ key, markets: [
      { key: 'alternate_totals', outcomes: outcomes(totals) }, { key: 'alternate_spreads', outcomes: outcomes(spreads) }] });
    // come Parma–Fiorentina dell'11 dicembre: linea 5 da due bookmaker generosi, 5.5 da altri due
    const ev = { home_team: 'Parma', away_team: 'Fiorentina', bookmakers: [
      bk('a', [['Over', 4.5, 4.8], ['Under', 4.5, 1.16], ['Over', 5, 9.5], ['Under', 5, 1.06]],
        [['Parma', 1, 1.9], ['Fiorentina', -1, 2], ['Parma', 1.5, 1.5], ['Fiorentina', -1.5, 2.6]]),
      bk('b', [['Over', 4.5, 4.9], ['Under', 4.5, 1.16], ['Over', 5, 9.6], ['Under', 5, 1.06]],
        [['Parma', 1, 1.9], ['Fiorentina', -1, 2], ['Parma', 1.5, 1.5], ['Fiorentina', -1.5, 2.6]]),
      bk('c', [['Over', 5.5, 8.8], ['Under', 5.5, 1.05], ['Over', 6.5, 15], ['Under', 6.5, 1.06]],
        [['Parma', 2, 1.6], ['Fiorentina', -2, 4], ['Parma', 2.5, 1.2], ['Fiorentina', -2.5, 4.8]]),
      bk('d', [['Over', 5.5, 8.9], ['Under', 5.5, 1.05], ['Over', 6.5, 15], ['Under', 6.5, 1.06]],
        [['Parma', 2, 1.6], ['Fiorentina', -2, 4], ['Parma', 2.5, 1.2], ['Fiorentina', -2.5, 4.8]]),
    ] };
    const y = extractExtraOdds(ev, CFG);
    // 5.5: Over 8,85 < 9,55 della linea 5. 6.5: Over sale ma Under resta 1,06 come alla linea 5, non scende
    assert.deepEqual(y.totals.map((t) => t.line), [4.5, 5]);
    // handicap casa +2: Parma +2 a 1,60 è più alto di Parma +1.5 a 1,50; +2.5 torna coerente con +1.5
    assert.deepEqual(y.spreads.map((t) => t.line), [1, 1.5, 2.5]);
  });

  test('Risultato esatto: "Como:1|Bologna:0" e "Bologna:1|Como:0" (ordine invertito) -> golCasa-golOspite', () => {
    assert.equal(Object.keys(x.score).length, 28); // quelli di pinnacle: williamhill (45) li ha tutti
    assert.equal(x.score['1-0'], 7.58); // pinnacle 8.15, williamhill 7 (Como:1|Bologna:0)
    assert.equal(x.score['0-1'], 14.65); // pinnacle 16.29 (Como:0|Bologna:1), williamhill 13 (Bologna:1|Como:0)
    const pin = extractExtraOdds(COMO, { ...CFG, preferredBookmakers: ['pinnacle'] }).score;
    assert.deepEqual([pin['1-0'], pin['0-1']], [8.15, 16.29]);
    // 10-0: solo williamhill, che non è il preferito
    assert.deepEqual([x.score['10-0'], pin['10-0']], [undefined, undefined]);
  });

  test('linee a quarti, linee piccole e coppie spaiate fra bookmaker diversi non entrano', () => {
    const ev = {
      home_team: 'Inter', away_team: 'Milan',
      bookmakers: [
        { key: 'a', markets: [
          { key: 'alternate_totals', outcomes: [{ name: 'Over', price: 2, point: 2.75 }, { name: 'Under', price: 1.8, point: 2.75 },
            { name: 'Over', price: 1.9, point: 2.5 }, { name: 'Under', price: 1.9, point: 2.5 }, { name: 'Over', price: 2.4, point: 3 }] },
          { key: 'alternate_spreads', outcomes: [{ name: 'Inter', price: 2.1, point: -1 }, { name: 'Inter', price: 1.6, point: -0.5 },
            { name: 'Milan', price: 2.4, point: 0.5 }, { name: 'Inter', price: 2.2, point: -1.25 }, { name: 'Milan', price: 1.7, point: 1.25 }] },
        ] },
        { key: 'b', markets: [
          { key: 'alternate_totals', outcomes: [{ name: 'Under', price: 1.6, point: 3 }] },
          { key: 'alternate_spreads', outcomes: [{ name: 'Milan', price: 1.8, point: 1 }] },
          { key: 'correct_score', outcomes: [{ name: 'Inter:1|Milan:0', price: 7 }, { name: 'Roma:1|Milan:0', price: 9 }] },
        ] },
      ],
    };
    // tutti e due preferiti: qui non conta il filtro dei 2 bookmaker
    const both = { ...CFG, preferredBookmakers: ['a', 'b'] };
    assert.deepEqual(extractExtraOdds(ev, both), { btts: null, totals: [], spreads: [], score: { '1-0': 7 } });
    assert.deepEqual(extractExtraOdds({ ...ev, bookmakers: [] }, both), { btts: null, totals: [], spreads: [], score: {} });
  });
});

describe('doppia chance e pareggio rimborsato calcolati dall\'1X2 (Como–Bologna)', () => {
  // quote vere degli stessi bookmaker nella stessa risposta
  const real = (key, name) => {
    const prices = COMO.bookmakers.flatMap((b) => b.markets.filter((m) => m.key === key)).map((m) => m.outcomes.find((o) => o.name === name).price);
    return prices.reduce((s, p) => s + p, 0) / prices.length;
  };
  const match = (cfg) => mk({ home: 'Como', away: 'Bologna', odds: { ...extractOdds(COMO, cfg), totals: null } });

  test('con la media dei 25 bookmaker: 1-3% sotto le quote vere (il margine dell\'1X2 si somma)', () => {
    const m = match(CFG);
    assert.deepEqual(m.odds.h2h, { home: 1.57, draw: 4.01, away: 5.73 });
    const pairs = [['dc', '1x', 'double_chance', 'Como or Draw'], ['dc', '12', 'double_chance', 'Bologna or Como'],
      ['dc', 'x2', 'double_chance', 'Bologna or Draw'], ['dnb', 'home', 'draw_no_bet', 'Como'], ['dnb', 'away', 'draw_no_bet', 'Bologna']];
    assert.deepEqual(pairs.map(([market, pick]) => getOdds(m, market, pick)), [1.13, 1.23, 2.36, 1.18, 4.3]);
    for (const [market, pick, key, name] of pairs) {
      const gap = getOdds(m, market, pick) / real(key, name) - 1;
      assert.ok(Math.abs(gap) < 0.035, `${market} ${pick}: ${(gap * 100).toFixed(1)}%`);
    }
  });

  test('con l\'1X2 di Pinnacle: le quote di Pinnacle al centesimo o quasi', () => {
    const m = match({ ...CFG, preferredBookmakers: ['pinnacle'] });
    // vere: dc 1.16 / 1.27 / 2.41, dnb 1.23 / 4.46
    assert.deepEqual(['1x', '12', 'x2'].map((p) => getOdds(m, 'dc', p)), [1.16, 1.27, 2.4]);
    assert.deepEqual(['home', 'away'].map((p) => getOdds(m, 'dnb', p)), [1.22, 4.44]);
  });

  test('offerte solo se la quota supera 1; senza 1X2 niente', () => {
    const m = mk({ odds: { h2h: { home: 1.05, draw: 12, away: 30 }, totals: null } });
    // 1/(1/1.05 + 1/12) = 0.97 (niente), 1/(1/1.05 + 1/30) = 1.014, 1/(1/12 + 1/30) = 8.571
    assert.deepEqual(['1x', '12', 'x2'].map((p) => getOdds(m, 'dc', p)), [null, 1.01, 8.57]);
    assert.deepEqual(['home', 'away'].map((p) => getOdds(m, 'dnb', p)), [null, 27.5]);
    assert.equal(getOdds(mk({ odds: { h2h: null, totals: null } }), 'dc', '1x'), null);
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

  test('si gioca solo prima del calcio d\'inizio e con la scelta quotata', () => {
    const home = { market: 'h2h', pick: 'home' };
    const over = { market: 'totals', pick: 'over' };
    assert.deepEqual([canBet(m, home, T0 - MIN), canBet(m, over, T0 - MIN), canBet(m, home, T0)], [true, true, false]);
    assert.equal(canBet(noTotals, over, T0 - MIN), false);
    assert.deepEqual([getOdds(m, 'totals', 'under'), getOdds(noTotals, 'totals', 'over')], [1.95, null]);
    // mercati nuovi: dc calcolata dall'1X2; handicap solo con la linea scaricata
    assert.equal(canBet(m, { market: 'dc', pick: '1x' }, T0 - MIN), true);
    assert.equal(canBet(m, { market: 'spreads', pick: 'home', line: -1 }, T0 - MIN), false);
    assert.equal(canBet(withExtra(), { market: 'spreads', pick: 'home', line: -1 }, T0 - MIN), true);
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
    assert.deepEqual(check({ ...ok, market: 'corner' }), no('Tipo di scommessa non valido.'));
    assert.deepEqual(check({ ...ok, market: 'toString' }), no('Tipo di scommessa non valido.'));
    assert.deepEqual(check({ ...ok, pick: 'over' }), no('Scelta non valida per questo tipo di scommessa.'));
    assert.deepEqual(check({ ...ok, market: 'totals', pick: 'under' }, { ...m, odds: { h2h: m.odds.h2h, totals: null } }),
      no('Quota non disponibile per questa scelta: riprova più tardi.'));
  });

  test('mercati nuovi: la scelta, la linea e il risultato devono esistere nella partita', () => {
    const x = withExtra();
    const valid = [
      { market: 'dc', pick: '12' }, { market: 'dnb', pick: 'away' }, { market: 'btts', pick: 'no' },
      { market: 'totals', pick: 'over', line: 3.5 }, { market: 'totals', pick: 'under', line: 2.5 },
      { market: 'spreads', pick: 'away', line: -1 }, { market: 'score', pick: '2-1' },
    ];
    for (const sel of valid) assert.deepEqual(check({ ...ok, ...sel }, x), { ok: true }, JSON.stringify(sel));
    const unavailable = no('Quota non disponibile per questa scelta: riprova più tardi.');
    for (const sel of [
      { market: 'totals', pick: 'over', line: 9.5 }, // linea che la partita non offre
      { market: 'spreads', pick: 'home', line: -0.5 },
      { market: 'spreads', pick: 'home' }, // handicap senza linea
      { market: 'score', pick: '9-9' }, // risultato non quotato
    ]) assert.deepEqual(check({ ...ok, ...sel }, x), unavailable, JSON.stringify(sel));
    for (const sel of [{ market: 'btts', pick: 'si' }, { market: 'dc', pick: 'x1' }, { market: 'score', pick: '2:1' }, { market: 'score', pick: 'constructor' }]) {
      assert.deepEqual(check({ ...ok, ...sel }, x), no('Scelta non valida per questo tipo di scommessa.'), JSON.stringify(sel));
    }
    // senza odds.extra restano solo i mercati calcolati dall'1X2
    assert.deepEqual(check({ ...ok, market: 'btts', pick: 'yes' }), unavailable);
    assert.deepEqual(check({ ...ok, market: 'dnb', pick: 'home' }), { ok: true });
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

  test('mercati nuovi: quota e linea giuste bloccate; una giocata sola per partita', () => {
    const x = withExtra();
    const lock = (sel) => {
      const bet = buildBet({ playerName: 'Anna', stake: 2, ...sel }, x, now);
      return [bet.id, bet.market, bet.pick, bet.line, bet.odds];
    };
    assert.deepEqual(lock({ market: 'totals', pick: 'over' }), ['anna__m1', 'totals', 'over', 2.5, 1.85]); // linea principale
    assert.deepEqual(lock({ market: 'totals', pick: 'over', line: 2.5 }), ['anna__m1', 'totals', 'over', 2.5, 1.85]);
    assert.deepEqual(lock({ market: 'totals', pick: 'over', line: 3.5 }), ['anna__m1', 'totals', 'over', 3.5, 2.9]);
    assert.deepEqual(lock({ market: 'totals', pick: 'under', line: 3 }), ['anna__m1', 'totals', 'under', 3, 1.62]);
    assert.deepEqual(lock({ market: 'spreads', pick: 'home', line: -1 }), ['anna__m1', 'spreads', 'home', -1, 2.01]);
    assert.deepEqual(lock({ market: 'spreads', pick: 'away', line: -1 }), ['anna__m1', 'spreads', 'away', -1, 1.85]);
    // 1/(1/2.1 + 1/3.4) = 1.298; 2.1 · (1 − 1/3.4) = 1.482
    assert.deepEqual(lock({ market: 'dc', pick: '1x' }), ['anna__m1', 'dc', '1x', null, 1.3]);
    assert.deepEqual(lock({ market: 'dnb', pick: 'home', line: 7 }), ['anna__m1', 'dnb', 'home', null, 1.48]); // linea ignorata
    assert.deepEqual(lock({ market: 'btts', pick: 'yes' }), ['anna__m1', 'btts', 'yes', null, 1.82]);
    assert.deepEqual(lock({ market: 'score', pick: '2-1' }), ['anna__m1', 'score', '2-1', null, 8.06]);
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

  /** Esito di una giocata da 2 unità a quota 2 sul punteggio [casa, ospite]. */
  const out = (market, pick, line, [home, away]) => settleBet(bt({ market, pick, line, stake: 2, odds: 2 }), fin(home, away)).outcome;

  test('doppia chance: vince con uno dei due segni', () => {
    assert.deepEqual([[1, 0], [1, 1], [0, 1]].map((s) => out('dc', '1x', null, s)), ['won', 'won', 'lost']);
    assert.deepEqual([[1, 0], [1, 1], [0, 1]].map((s) => out('dc', '12', null, s)), ['won', 'lost', 'won']);
    assert.deepEqual([[1, 0], [1, 1], [0, 1]].map((s) => out('dc', 'x2', null, s)), ['lost', 'won', 'won']);
    assert.deepEqual(settleBet(bt({ market: 'dc', pick: 'x2', stake: 3, odds: 1.5 }), fin(2, 2)), is('won', 1.5));
  });

  test('pareggio rimborsato: pareggio -> nulla', () => {
    assert.deepEqual([[2, 1], [1, 1], [0, 1]].map((s) => out('dnb', 'home', null, s)), ['won', 'void', 'lost']);
    assert.deepEqual([[2, 1], [0, 0], [0, 1]].map((s) => out('dnb', 'away', null, s)), ['lost', 'void', 'won']);
    assert.deepEqual(settleBet(bt({ market: 'dnb', pick: 'home', stake: 5, odds: 1.2 }), fin(3, 3)), is('void', 0));
  });

  test('gol / no gol', () => {
    assert.deepEqual([[1, 1], [1, 0], [0, 2], [0, 0]].map((s) => out('btts', 'yes', null, s)), ['won', 'lost', 'lost', 'lost']);
    assert.deepEqual([[1, 1], [1, 0], [0, 2], [0, 0]].map((s) => out('btts', 'no', null, s)), ['lost', 'won', 'won', 'won']);
  });

  test('Under/Over su linea alternativa: intera centrata -> nulla', () => {
    assert.deepEqual([[2, 1], [3, 1], [1, 1]].map((s) => out('totals', 'over', 3, s)), ['void', 'won', 'lost']);
    assert.deepEqual([[2, 1], [3, 1], [1, 1]].map((s) => out('totals', 'under', 3, s)), ['void', 'lost', 'won']);
    assert.deepEqual([[2, 2], [2, 1]].map((s) => out('totals', 'over', 3.5, s)), ['won', 'lost']);
    assert.deepEqual([[0, 0], [1, 0]].map((s) => out('totals', 'under', 0.5, s)), ['won', 'lost']);
  });

  test('handicap: line è della casa; pick away con line −1 = ospite +1; parità -> nulla', () => {
    // casa −1: vince con due gol di scarto, nulla con uno
    assert.deepEqual([[3, 1], [2, 1], [1, 1], [0, 1]].map((s) => out('spreads', 'home', -1, s)), ['won', 'void', 'lost', 'lost']);
    // ospite +1 (stessa linea dall'altra parte)
    assert.deepEqual([[3, 1], [2, 1], [1, 1], [0, 1]].map((s) => out('spreads', 'away', -1, s)), ['lost', 'void', 'won', 'won']);
    // linee .5: mai nulla
    assert.deepEqual([[2, 0], [2, 1], [1, 1]].map((s) => out('spreads', 'home', -1.5, s)), ['won', 'lost', 'lost']);
    assert.deepEqual([[0, 2], [0, 1], [1, 1]].map((s) => out('spreads', 'away', 1.5, s)), ['won', 'lost', 'lost']); // ospite −1.5
    // casa +1: nulla se perde di un gol
    assert.deepEqual([[0, 1], [1, 1], [0, 2]].map((s) => out('spreads', 'home', 1, s)), ['void', 'won', 'lost']);
    assert.deepEqual(settleBet(bt({ market: 'spreads', pick: 'home', line: -2, stake: 4, odds: 4.38 }), fin(3, 0)), is('won', 13.52));
  });

  test('risultato esatto', () => {
    assert.deepEqual([[2, 1], [1, 2], [2, 0]].map((s) => out('score', '2-1', null, s)), ['won', 'lost', 'lost']);
    assert.deepEqual(settleBet(bt({ market: 'score', pick: '0-0', stake: 1, odds: 11.44 }), fin(0, 0)), is('won', 10.44));
  });

  test('ogni mercato: partita annullata -> nulla; finita senza punteggio o da giocare -> in attesa', () => {
    const bets = [['h2h', 'home', null], ['totals', 'over', 2.5], ['dc', '1x', null], ['dnb', 'away', null], ['btts', 'yes', null],
      ['spreads', 'home', -1], ['score', '1-0', null]].map(([market, pick, line]) => bt({ market, pick, line }));
    for (const bet of bets) {
      assert.deepEqual(settleBet(bet, mk({ status: 'void' })), is('void', 0), bet.market);
      assert.deepEqual(settleBet(bet, mk({ status: 'finished', score: null })), is('pending', 0), bet.market);
      assert.deepEqual(settleBet(bet, mk()), is('pending', 0), bet.market);
    }
  });

  test('potentialProfit al centesimo', () => {
    assert.deepEqual([[3, 2.1], [10, 2.1], [3, 1.85], [7, 1.33]].map(([s, o]) => potentialProfit(s, o)), [3.3, 11, 2.55, 2.31]);
  });
});

describe('getOdds e moreMarkets', () => {
  test('getOdds: Under/Over senza linea o con la principale -> /odds; altre linee e handicap da odds.extra', () => {
    const x = withExtra();
    assert.deepEqual([getOdds(x, 'totals', 'over'), getOdds(x, 'totals', 'over', 2.5), getOdds(x, 'totals', 'over', null)], [1.85, 1.85, 1.85]);
    assert.deepEqual([getOdds(x, 'totals', 'over', 3.5), getOdds(x, 'totals', 'under', 9.5)], [2.9, null]);
    assert.deepEqual([getOdds(x, 'spreads', 'home', -1), getOdds(x, 'spreads', 'home', -0.5), getOdds(x, 'spreads', 'home')], [2.01, null, null]);
    assert.deepEqual([getOdds(x, 'btts', 'no'), getOdds(x, 'score', '3-2'), getOdds(x, 'score', '9-9')], [2, 23.55, null]);
    // senza odds.extra: niente mercati scaricati
    for (const [market, pick, line] of [['btts', 'yes'], ['totals', 'over', 3.5], ['spreads', 'home', -1], ['score', '1-0']]) {
      assert.equal(getOdds(mk(), market, pick, line), null, market);
    }
  });

  test('gruppi in ordine, solo se hanno opzioni; Under/Over e handicap per linea crescente', () => {
    const groups = moreMarkets(withExtra({ home: 'Como', away: 'Bologna' }));
    assert.deepEqual(groups.map((g) => [g.market, g.title, g.options.length]), [
      ['dc', 'Doppia chance', 3], ['dnb', 'Pareggio rimborsato', 2], ['btts', 'Gol / No gol', 2],
      ['mgh', 'Multigol Como', 9], ['mga', 'Multigol Bologna', 7],
      ['totals', 'Under/Over, altre linee', 14], ['spreads', 'Handicap', 10], ['score', 'Risultato esatto', 28],
    ]);
    const [dc, , btts, , , totals, spreads] = groups;
    assert.deepEqual(dc.options, [
      { market: 'dc', pick: '1x', line: null, odds: 1.3 }, { market: 'dc', pick: '12', line: null, odds: 1.27 },
      { market: 'dc', pick: 'x2', line: null, odds: 1.65 },
    ]);
    assert.deepEqual(btts.options.map((o) => [o.pick, o.odds]), [['yes', 1.82], ['no', 2]]);
    assert.deepEqual(totals.options.slice(0, 4).map((o) => [o.pick, o.line, o.odds]),
      [['under', 1.5, 3.86], ['over', 1.5, 1.24], ['under', 2, 3.12], ['over', 2, 1.38]]);
    assert.deepEqual(spreads.options.slice(8, 10).map((o) => [o.pick, o.line, o.odds]), [['home', -1, 2.01], ['away', -1, 1.85]]);
  });

  test('risultato esatto: vittorie casa, pareggi, vittorie ospite; poi per gol', () => {
    const m = mk({ odds: { ...mk().odds, extra: { ...EXTRA, score: { '0-2': 30, '1-1': 7, '2-0': 8, '0-0': 11, '1-2': 16, '2-1': 9, '1-0': 7.5, '0-1': 14, '3-0': 12 } } } });
    const score = moreMarkets(m).find((g) => g.market === 'score');
    assert.deepEqual(score.options.map((o) => o.pick), ['1-0', '2-0', '2-1', '3-0', '0-0', '1-1', '0-1', '0-2', '1-2']);
  });

  test('senza odds.extra: solo doppia chance, pareggio rimborsato e multigol (stimati da /odds); senza 1X2 niente', () => {
    assert.deepEqual(moreMarkets(mk()).map((g) => g.market), ['dc', 'dnb', 'mgh', 'mga']);
    assert.deepEqual(moreMarkets(mk({ odds: { h2h: null, totals: null } })), []);
    // extra vuoto (l'API non aveva quote): come senza
    const empty = { fetchedAt: '2026-12-04T10:00:00Z', btts: null, totals: [], spreads: [], score: {} };
    assert.deepEqual(moreMarkets(mk({ odds: { ...mk().odds, extra: empty } })).map((g) => g.market), ['dc', 'dnb', 'mgh', 'mga']);
  });

  test('handicap: stessa convenzione in estrazione, quote, etichette e chiusura', () => {
    // «Bologna +1» nell'API è { name: 'Bologna', point: 1 }: per noi pick 'away' sulla linea della casa −1
    const m = withExtra({ home: 'Como', away: 'Bologna' });
    const option = moreMarkets(m).find((g) => g.market === 'spreads').options.find((o) => pickLabel(o, m) === 'Bologna +1');
    assert.deepEqual(option, { market: 'spreads', pick: 'away', line: -1, odds: 1.85 }); // (1.86+1.85+1.83)/3
    const bet = buildBet({ playerName: 'Anna', stake: 2, ...option }, m, T0 - HOUR);
    assert.deepEqual([bet.line, bet.odds, pickLongLabel(bet, m)], [-1, 1.85, 'Handicap Bologna +1']);
    const fin = (home, away) => ({ ...m, status: 'finished', score: { home, away } });
    assert.deepEqual([fin(1, 1), fin(2, 1), fin(3, 1)].map((f) => settleBet(bet, f).outcome), ['won', 'void', 'lost']);
  });
});

describe('multigol (quote stimate da 1X2 e Under/Over)', () => {
  const BANDS = ['1-2', '1-3', '1-4', '1-5', '2-3', '2-4', '2-5', '3-4', '3-5', '4-5'];
  const pois = (l, k) => Array.from({ length: k }, (_, i) => l / (i + 1)).reduce((p, x) => p * x, Math.exp(-l));
  const inBand = (l, lo, hi) => Array.from({ length: hi - lo + 1 }, (_, i) => pois(l, lo + i)).reduce((s, p) => s + p, 0);
  /** Quote esatte di Poisson (gol 0..10) con un margine, come le darebbe un bookmaker coerente. */
  const poissonOdds = (lh, la, margin) => {
    const p = { home: 0, draw: 0, away: 0 };
    for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++) p[i > j ? 'home' : i === j ? 'draw' : 'away'] += pois(lh, i) * pois(la, j);
    const under = inBand(lh + la, 0, 2);
    const m = 1 + margin;
    return {
      odds: { h2h: { home: 1 / (p.home * m), draw: 1 / (p.draw * m), away: 1 / (p.away * m) }, totals: { line: 2.5, over: 1 / ((1 - under) * m), under: 1 / (under * m) } },
      S: (p.home + p.draw + p.away) * m,
    };
  };
  const COMO_BOLOGNA = mk({ home: 'Como', away: 'Bologna',
    odds: { h2h: { home: 1.57, draw: 4.01, away: 5.73 }, totals: { line: 2.5, over: 1.76, under: 2.04 } } });

  test('ritrova i gol attesi da quote di Poisson con margine del 6%; quote delle fasce = 1/(p·S)', () => {
    const { odds, S } = poissonOdds(1.9, 0.9, 0.06);
    const [lh, la] = multigol(odds).means;
    assert.ok(Math.abs(lh - 1.9) < 0.02 && Math.abs(la - 0.9) < 0.02, `${lh} ${la}`);
    const m = mk({ odds });
    for (const [market, l] of [['mgh', 1.9], ['mga', 0.9]]) {
      for (const b of BANDS) {
        const [lo, hi] = b.split('-').map(Number);
        const q = round2(1 / (inBand(l, lo, hi) * S));
        assert.equal(getOdds(m, market, b), q >= 1.05 && q <= 6 ? q : null, `${market} ${b}`);
      }
    }
  });

  test('Como–Bologna vera (1,57 / 4,01 / 5,73; Over 1,76, Under 2,04): quote fissate col riferimento Python', () => {
    const [lh, la] = multigol(COMO_BOLOGNA.odds).means;
    assert.deepEqual([lh, la].map((x) => Math.round(x * 1000) / 1000), [1.916, 0.911]); // Python: 1,9158 e 0,9107
    const q = (market, pick) => getOdds(COMO_BOLOGNA, market, pick);
    // Python: 1,707 1,3006 2,1292 | 1,7682 4,3353
    assert.deepEqual([q('mgh', '1-2'), q('mgh', '1-3'), q('mgh', '2-3'), q('mga', '1-2'), q('mga', '2-3')], [1.71, 1.3, 2.13, 1.77, 4.34]);
  });

  test('tetto 6 e minimo 1,05: la fascia non c\'è, non compare nel pannello, non si gioca', () => {
    // sopra 6: Como 4-5 gol
    const high = COMO_BOLOGNA;
    assert.ok(1 / (inBand(multigol(high.odds).means[0], 4, 5) * (1 / 1.57 + 1 / 4.01 + 1 / 5.73)) > 6);
    // sotto 1,05: 1-5 gol con 2,6 gol attesi e un margine alto (12%)
    const { odds, S } = poissonOdds(2.6, 0.8, 0.12);
    const low = mk({ odds });
    assert.ok(1 / (inBand(2.6, 1, 5) * S) < 1.05);
    for (const [m, pick] of [[high, '4-5'], [low, '1-5']]) {
      assert.equal(getOdds(m, 'mgh', pick), null);
      assert.ok(!moreMarkets(m).find((g) => g.market === 'mgh').options.some((o) => o.pick === pick));
      const res = validateBet({ playerName: 'Anna', market: 'mgh', pick, stake: 2 }, m, T0 - HOUR, CFG);
      assert.deepEqual(res, { ok: false, error: 'Quota non disponibile per questa scelta: riprova più tardi.' });
    }
    assert.equal(getOdds(low, 'mgh', '1-4') > 1.05, true); // le altre restano
  });

  test('senza Under/Over o senza 1X2: nessun multigol, nessun errore', () => {
    for (const odds of [{ h2h: mk().odds.h2h, totals: null }, { h2h: null, totals: mk().odds.totals }]) {
      const m = mk({ odds });
      assert.ok(!moreMarkets(m).some((g) => g.market.startsWith('mg')));
      assert.deepEqual([getOdds(m, 'mgh', '1-3'), getOdds(m, 'mga', '1-3')], [null, null]);
    }
  });

  test('chiusura: estremi compresi, fuori fascia persa, casa e ospite non scambiati, annullata nulla', () => {
    const out = (market, pick, [home, away]) => settleBet(bt({ market, pick, stake: 2, odds: 1.5 }), mk({ status: 'finished', score: { home, away } })).outcome;
    assert.deepEqual([[0, 3], [1, 3], [2, 0], [3, 3], [4, 0]].map((s) => out('mgh', '1-3', s)), ['lost', 'won', 'won', 'won', 'lost']);
    assert.deepEqual([[3, 0], [3, 1], [0, 2], [3, 3], [0, 4]].map((s) => out('mga', '1-3', s)), ['lost', 'won', 'won', 'won', 'lost']);
    assert.deepEqual([[4, 5], [5, 4], [6, 0]].map((s) => out('mgh', '4-5', s)), ['won', 'won', 'lost']);
    assert.deepEqual(settleBet(bt({ market: 'mga', pick: '2-3', stake: 4, odds: 4.34 }), mk({ status: 'finished', score: { home: 0, away: 2 } })),
      { outcome: 'won', profit: 13.36 });
    assert.deepEqual(settleBet(bt({ market: 'mgh', pick: '1-3' }), mk({ status: 'void' })), { outcome: 'void', profit: 0 });
  });

  test('validateBet e buildBet: fasce inesistenti rifiutate; la giocata ha line null e la quota del modello', () => {
    const input = (pick) => ({ playerName: 'Anna', market: 'mga', pick, stake: 3 });
    for (const pick of ['0-1', '2-1', '1-6', '1-1']) {
      assert.deepEqual(validateBet(input(pick), COMO_BOLOGNA, T0 - HOUR, CFG), { ok: false, error: 'Scelta non valida per questo tipo di scommessa.' }, pick);
    }
    assert.deepEqual(validateBet(input('1-2'), COMO_BOLOGNA, T0 - HOUR, CFG), { ok: true });
    const bet = buildBet({ ...input('1-2'), line: null }, COMO_BOLOGNA, T0 - HOUR);
    assert.deepEqual([bet.market, bet.pick, bet.line, bet.odds, bet.stake], ['mga', '1-2', null, 1.77, 3]);
    assert.equal(buildBet(input('2-3'), COMO_BOLOGNA, T0 - HOUR).line, null); // anche senza line nell'input
  });

  test('etichette corte e lunghe', () => {
    const m = mk({ home: 'Como', away: 'Atalanta BC' });
    const both = (market, pick) => [pickLabel({ market, pick, line: null }, m), pickLongLabel({ market, pick, line: null }, m)];
    assert.deepEqual(both('mgh', '1-3'), ['MG Como 1-3', 'Multigol Como: da 1 a 3 gol']);
    assert.deepEqual(both('mga', '4-5'), ['MG Atalanta BC 4-5', 'Multigol Atalanta BC: da 4 a 5 gol']);
    assert.equal(pickLongLabel({ market: 'mga', pick: '2-3', line: null }, {}), 'Multigol squadra ospite: da 2 a 3 gol');
    assert.deepEqual(moreMarkets(m).filter((g) => g.market.startsWith('mg')).map((g) => g.title), ['Multigol Como', 'Multigol Atalanta BC']);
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
    const h2h = (pick) => ({ market: 'h2h', pick });
    assert.deepEqual(['home', 'draw', 'away'].map((p) => pickLabel(h2h(p), m)), ['1', 'X', '2']);
    assert.equal(pickLabel({ market: 'totals', pick: 'over' }, m), 'Over 2.5');
    assert.equal(pickLabel({ market: 'totals', pick: 'under', line: 3.5 }, m), 'Under 3.5'); // linea della giocata
    assert.equal(pickLabel({ market: 'totals', pick: 'under' }, mk({ odds: { h2h: null, totals: null } })), 'Under 2.5');
    assert.deepEqual(['home', 'draw', 'away'].map((p) => pickLongLabel(h2h(p), m)),
      ['Vittoria Inter Milan', 'Pareggio', 'Vittoria AC Milan']);
    assert.equal(pickLongLabel({ market: 'totals', pick: 'under' }, m), 'Under 2.5 gol');
    // partita non più in calendario
    assert.deepEqual(['home', 'away'].map((p) => pickLongLabel(h2h(p), {})), ['Vittoria squadra di casa', 'Vittoria squadra ospite']);
  });

  test('etichette dei mercati nuovi (corta e lunga); handicap con il segno vero e l\'ospite a −line', () => {
    const m = mk({ home: 'Como', away: 'Bologna' });
    const both = (market, pick, line = null) => [pickLabel({ market, pick, line }, m), pickLongLabel({ market, pick, line }, m)];
    assert.deepEqual(both('dc', '1x'), ['1X', 'Doppia chance 1X (Como o pareggio)']);
    assert.deepEqual(both('dc', '12'), ['12', 'Doppia chance 12 (Como o Bologna)']);
    assert.deepEqual(both('dc', 'x2'), ['X2', 'Doppia chance X2 (pareggio o Bologna)']);
    assert.deepEqual(both('dnb', 'home'), ['1 rimb.', 'Como, pareggio rimborsato']);
    assert.deepEqual(both('dnb', 'away'), ['2 rimb.', 'Bologna, pareggio rimborsato']);
    assert.deepEqual(both('btts', 'yes'), ['Gol', 'Gol: segnano entrambe']);
    assert.deepEqual(both('btts', 'no'), ['No gol', 'No gol: almeno una non segna']);
    assert.deepEqual(both('totals', 'over', 3.5), ['Over 3.5', 'Over 3.5 gol']);
    assert.deepEqual(both('totals', 'under', 1), ['Under 1', 'Under 1 gol']);
    assert.deepEqual(both('spreads', 'home', -1), ['Como −1', 'Handicap Como −1']);
    assert.deepEqual(both('spreads', 'away', -1), ['Bologna +1', 'Handicap Bologna +1']);
    assert.deepEqual(both('spreads', 'home', 1.5), ['Como +1.5', 'Handicap Como +1.5']);
    assert.deepEqual(both('spreads', 'away', 1.5), ['Bologna −1.5', 'Handicap Bologna −1.5']);
    assert.deepEqual(both('score', '2-1'), ['2-1', 'Risultato esatto Como 2–1 Bologna']);
    assert.equal(pickLongLabel({ market: 'score', pick: '0-3', line: null }, {}), 'Risultato esatto squadra di casa 0–3 squadra ospite');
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
