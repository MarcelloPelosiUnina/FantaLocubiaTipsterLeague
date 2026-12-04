import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { createGithubFiles, createLocalFiles, createStore, MATCHES, LEAGUE } from '../site/js/core/store.js';
import { fakeGithub, fakeStorage } from './fakes.js';

const sha = (s) => createHash('sha256').update(s).digest('hex');
const KICKOFF = '2026-12-05T19:45:00Z';
const MATCH = {
  id: 'm1', home: 'Inter', away: 'Milan', commence: KICKOFF, status: 'scheduled', score: null,
  odds: { h2h: { home: 1.85, draw: 3.6, away: 4.2 }, totals: { line: 2.5, over: 1.9, under: 1.9 } },
};
const MARIO = { id: 'mario', name: 'Mario', pinHash: sha('mario:1234'), createdAt: '2026-12-01T00:00:00Z' };
const LUIGI = { id: 'luigi', name: 'Luigi', pinHash: sha('luigi:5678'), createdAt: '2026-12-01T00:00:00Z' };
const MARIO_S = { playerId: 'mario', playerName: 'Mario', pinHash: MARIO.pinHash };
const LUIGI_S = { playerId: 'luigi', playerName: 'Luigi', pinHash: LUIGI.pinHash };
const AT = '2026-12-05T10:00:00Z';
const bet = (playerId, more = {}) => ({
  id: `${playerId}__m1`, playerId, playerName: playerId, matchId: 'm1', market: 'h2h', pick: 'home',
  line: null, stake: 2, odds: 1.85, placedAt: AT, updatedAt: AT, ...more,
});
const LATE = { ok: false, error: 'La partita è già iniziata: i pronostici sono chiusi.' };

/** Raccoglie i messaggi dei commit che lo store chiede a `files`. */
function commits(files) {
  const messages = [];
  const write = files.write;
  files.write = (path, data, sha, message) => {
    messages.push(message);
    return write(path, data, sha, message);
  };
  return messages;
}

describe('createGithubFiles', () => {
  const make = (fetch, token = 'tok') => createGithubFiles({ repo: 'u/r', branch: 'main', token, fetch });
  const status = (code, body = {}) => async () => new Response(JSON.stringify(body), { status: code });

  test('read: URL, metodo, Authorization solo con il token, UTF-8 dal base64', async () => {
    const gh = fakeGithub();
    gh.set(LEAGUE, { players: [{ name: 'Niccolò Çelik 🙂' }] });
    assert.deepEqual(await make(gh.fetch).read(LEAGUE), { ok: true, data: { players: [{ name: 'Niccolò Çelik 🙂' }] }, sha: 'sha1' });
    assert.equal(gh.calls[0].url, 'https://api.github.com/repos/u/r/contents/data/league.json?ref=main');
    assert.equal(gh.calls[0].method, 'GET');
    assert.equal(gh.calls[0].headers.Authorization, 'Bearer tok');
    await make(gh.fetch, '').read(LEAGUE);
    assert.equal('Authorization' in gh.calls[1].headers, false);
  });

  test('read: 404 = file mancante; 500 o rete assente = network', async () => {
    assert.deepEqual(await make(status(404)).read(MATCHES), { ok: true, data: null, sha: null });
    assert.deepEqual(await make(status(500)).read(MATCHES), { ok: false, error: 'network' });
    const offline = async () => { throw new TypeError('fetch failed'); };
    assert.deepEqual(await make(offline).read(MATCHES), { ok: false, error: 'network' });
  });

  test('read: token scaduto (401) -> si rilegge senza token', async () => {
    const gh = fakeGithub();
    gh.set(LEAGUE, { players: [], bets: [] });
    const fetch = (url, init) => (init.headers.Authorization ? status(401)() : gh.fetch(url, init));
    assert.equal((await make(fetch).read(LEAGUE)).ok, true);
  });

  test('read: file oltre 1 MB (contenuto vuoto) -> riletto in formato raw', async () => {
    const accepts = [];
    const fetch = async (url, init) => {
      accepts.push(init.headers.Accept);
      if (init.headers.Accept === 'application/vnd.github.raw+json') return new Response('{"bets":["è"]}');
      return new Response(JSON.stringify({ content: '', encoding: 'none', sha: 'big' }));
    };
    assert.deepEqual(await make(fetch).read(LEAGUE), { ok: true, data: { bets: ['è'] }, sha: 'big' });
    assert.deepEqual(accepts, ['application/vnd.github+json', 'application/vnd.github.raw+json']);
  });

  test('write: PUT con base64 UTF-8, una riga per elemento, sha solo se il file esiste', async () => {
    const gh = fakeGithub();
    gh.time = '2026-12-05T19:44:00Z';
    const files = make(gh.fetch);
    const data = { oddsFetchedAt: '2026-12-01T12:00:00Z', players: [{ name: 'Niccolò' }, { name: 'Zoë' }], bets: [] };
    assert.deepEqual(await files.write(LEAGUE, data, null, 'Primo'), { ok: true, time: '2026-12-05T19:44:00Z' });
    const put = gh.calls[0];
    assert.equal(put.method, 'PUT');
    assert.equal(put.headers.Authorization, 'Bearer tok');
    const body = JSON.parse(put.body);
    assert.deepEqual([body.message, body.branch, 'sha' in body], ['Primo', 'main', false]);
    const text = Buffer.from(body.content, 'base64').toString('utf8');
    assert.deepEqual(JSON.parse(text), data);
    assert.equal(text, '{\n  "oddsFetchedAt": "2026-12-01T12:00:00Z",\n  "players": [\n    {"name":"Niccolò"},\n    {"name":"Zoë"}\n  ],\n  "bets": []\n}\n');
    const { sha: current } = await files.read(LEAGUE);
    assert.equal((await files.write(LEAGUE, data, current, 'Secondo')).ok, true);
    assert.equal(JSON.parse(gh.calls.at(-1).body).sha, current);
  });

  test('write: 409/422 = conflict, 401/403/404 = auth, altri = network; senza token niente chiamata', async () => {
    const cases = [[409, 'conflict'], [422, 'conflict'], [401, 'auth'], [403, 'auth'], [404, 'auth'], [500, 'network']];
    for (const [code, error] of cases) {
      assert.deepEqual(await make(status(code)).write(LEAGUE, {}, 'x', 'm'), { ok: false, error });
    }
    const never = () => assert.fail('nessuna chiamata senza token');
    assert.deepEqual(await make(never, '').write(LEAGUE, {}, 'x', 'm'), { ok: false, error: 'auth' });
  });

  test('store: senza token il messaggio rimanda al link d\'invito; messaggi di commit', async () => {
    const gh = fakeGithub();
    gh.set(MATCHES, { oddsFetchedAt: null, scoresFetchedAt: null, matches: [MATCH] });
    gh.set(LEAGUE, { players: [MARIO], bets: [] });
    const readOnly = createStore({ files: make(gh.fetch, '') });
    assert.deepEqual(await readOnly.placeBet(bet('mario'), MARIO_S, MATCH), { ok: false, error: "Per giocare serve il link d'invito della lega." });
    const store = createStore({ files: make(gh.fetch) });
    await store.load();
    await store.placeBet(bet('mario'), MARIO_S, MATCH);
    gh.time = KICKOFF;
    await store.placeBet(bet('mario', { pick: 'away' }), MARIO_S, MATCH);
    await store.saveResult('m1', { home: 2, away: 1 });
    assert.deepEqual(gh.puts().map((p) => p.message), [
      'Giocata di Mario: Inter–Milan',
      'Giocata di Mario: Inter–Milan',
      'Giocata tardiva annullata: Mario, Inter–Milan',
      'Risultato Inter–Milan: 2-1',
    ]);
  });
});

test('createLocalFiles: file mancante, versione, conflitto, time da now()', async () => {
  const storage = fakeStorage();
  const files = createLocalFiles({ storage, now: () => Date.parse(KICKOFF) });
  assert.deepEqual(await files.read(LEAGUE), { ok: true, data: null, sha: null });
  assert.deepEqual(await files.write(LEAGUE, { players: [] }, null, 'm'), { ok: true, time: '2026-12-05T19:45:00.000Z' });
  const { sha: v1 } = await files.read(LEAGUE);
  assert.deepEqual(await files.write(LEAGUE, { players: [1] }, null, 'm'), { ok: false, error: 'conflict' });
  assert.equal((await files.write(LEAGUE, { players: [2] }, v1, 'm')).ok, true);
  assert.deepEqual(JSON.parse(storage.map.get('tl.data/league.json')).data, { players: [2] });
});

const backends = {
  GitHub() {
    const gh = fakeGithub();
    const files = createGithubFiles({ repo: 'u/r', token: 't', fetch: gh.fetch });
    return { files, setTime: (t) => (gh.time = t) };
  },
  locale() {
    let time = '2026-12-01T12:00:00Z';
    const files = createLocalFiles({ storage: fakeStorage(), now: () => Date.parse(time) });
    return { files, setTime: (t) => (time = t) };
  },
};

for (const [name, make] of Object.entries(backends)) {
  describe(`store sul backend ${name}`, () => {
    async function setup(league = { players: [MARIO, LUIGI], bets: [] }) {
      const b = make();
      b.setTime('2026-12-01T12:00:00Z');
      await b.files.write(MATCHES, { oddsFetchedAt: null, scoresFetchedAt: null, matches: [MATCH] }, null, 'm');
      await b.files.write(LEAGUE, league, null, 'm');
      const read = async (path) => (await b.files.read(path)).data;
      return { ...b, store: createStore({ files: b.files }), bets: async () => (await read(LEAGUE)).bets, read };
    }

    test('load: file mancanti = lega vuota', async () => {
      assert.deepEqual(await createStore({ files: make().files }).load(), { ok: true, players: [], matches: [], bets: [] });
    });

    test('load: giocatori senza pinHash, scartate le giocate dopo il calcio d\'inizio', async () => {
      const late = bet('luigi', { updatedAt: KICKOFF });
      const orphan = bet('mario', { id: 'mario__zz', matchId: 'zz' });
      const { store } = await setup({ players: [MARIO, LUIGI], bets: [bet('mario'), late, orphan] });
      const res = await store.load();
      assert.deepEqual(res.players, [{ id: 'mario', name: 'Mario', createdAt: MARIO.createdAt }, { id: 'luigi', name: 'Luigi', createdAt: LUIGI.createdAt }]);
      assert.deepEqual(res.matches, [MATCH]);
      assert.deepEqual(res.bets, [bet('mario')]);
    });

    test('register: PIN di 4 cifre, sessione, nome già preso', async () => {
      const { store, read } = await setup({ players: [], bets: [] });
      const res = await store.register('  Niccolò   Rossi ');
      assert.match(res.pin, /^\d{4}$/);
      const pinHash = sha(`niccolo-rossi:${res.pin}`);
      assert.deepEqual(res.session, { playerId: 'niccolo-rossi', playerName: 'Niccolò Rossi', pinHash });
      const [player] = (await read(LEAGUE)).players;
      assert.deepEqual([player.id, player.name, player.pinHash], ['niccolo-rossi', 'Niccolò Rossi', pinHash]);
      assert.deepEqual(await store.register('niccolo rossi'), { ok: false, error: 'Questo nome è già preso: se sei tu, entra con il tuo PIN.' });
      assert.equal((await store.register('!!!')).ok, false);
    });

    test('register con pinHash vuoto: nuovo PIN, giocate conservate', async () => {
      const { store, read } = await setup({ players: [{ ...MARIO, pinHash: '' }], bets: [bet('mario')] });
      const res = await store.register('MARIO');
      assert.equal(res.session.playerName, 'Mario');
      const league = await read(LEAGUE);
      assert.deepEqual(league.players, [{ ...MARIO, pinHash: sha(`mario:${res.pin}`) }]);
      assert.deepEqual(league.bets, [bet('mario')]);
    });

    test('login: PIN giusto, sbagliato, malformato, nome sconosciuto, PIN azzerato', async () => {
      const { store } = await setup({ players: [MARIO, { ...LUIGI, pinHash: '' }], bets: [] });
      assert.deepEqual(await store.login(' mario ', '1234'), { ok: true, session: MARIO_S });
      assert.deepEqual(await store.login('Mario', '4321'), { ok: false, error: 'PIN sbagliato: riprova.' });
      assert.match((await store.login('Mario', '12')).error, /4 cifre/);
      assert.match((await store.login('Anna', '1234')).error, /Nessun giocatore/);
      assert.match((await store.login('Luigi', '5678')).error, /azzerato/);
    });

    test('placeBet: PIN non coincidente; stessa giocata sostituita', async () => {
      const { store, bets } = await setup();
      const wrong = await store.placeBet(bet('mario'), { ...MARIO_S, pinHash: sha('mario:0000') }, MATCH);
      assert.match(wrong.error, /non più validi/);
      assert.deepEqual(await bets(), []);
      assert.deepEqual(await store.placeBet(bet('mario'), MARIO_S, MATCH), { ok: true });
      const other = bet('mario', { market: 'totals', pick: 'over', line: 2.5, odds: 1.9, updatedAt: '2026-12-05T11:00:00Z' });
      assert.deepEqual(await store.placeBet(other, MARIO_S, MATCH), { ok: true });
      assert.deepEqual(await bets(), [other]);
    });

    test('placeBet: decide l\'orario della scrittura, non quello del telefono', async () => {
      const { store, bets, setTime } = await setup();
      setTime('2026-12-05T19:44:59Z');
      assert.deepEqual(await store.placeBet(bet('mario'), MARIO_S, MATCH), { ok: true });
      setTime(KICKOFF); // telefono indietro: updatedAt prima del calcio d'inizio, la scrittura dopo
      assert.deepEqual(await store.placeBet(bet('mario', { pick: 'away', odds: 4.2 }), MARIO_S, MATCH), LATE);
      assert.deepEqual(await store.placeBet(bet('luigi'), LUIGI_S, MATCH), LATE);
      assert.deepEqual(await bets(), [bet('mario')]);
    });

    test('cancelBet: in tempo la giocata si toglie, e la partita si può rigiocare', async () => {
      const { files, store, bets, setTime } = await setup({ players: [MARIO, LUIGI], bets: [bet('mario'), bet('luigi')] });
      const messages = commits(files);
      setTime('2026-12-05T19:44:59Z');
      assert.deepEqual(await store.cancelBet('mario__m1', MARIO_S, MATCH), { ok: true });
      assert.deepEqual(await bets(), [bet('luigi')]);
      assert.deepEqual(messages, ['Giocata annullata: Mario, Inter–Milan']);
      const again = bet('mario', { pick: 'away', odds: 4.2, placedAt: '2026-12-05T19:00:00Z', updatedAt: '2026-12-05T19:00:00Z' });
      assert.deepEqual(await store.placeBet(again, MARIO_S, MATCH), { ok: true });
      assert.deepEqual((await store.load()).bets, [bet('luigi'), again]);
    });

    test('cancelBet: decide l\'orario della scrittura; tardivo -> giocata rimessa com\'era', async () => {
      const { files, store, bets, setTime } = await setup({ players: [MARIO, LUIGI], bets: [bet('mario')] });
      const messages = commits(files);
      setTime(KICKOFF);
      const late = { ok: false, error: 'La partita è già iniziata: la giocata non si può più annullare.' };
      assert.deepEqual(await store.cancelBet('mario__m1', MARIO_S, MATCH), late);
      assert.deepEqual(await bets(), [bet('mario')]);
      assert.deepEqual(messages, ['Giocata annullata: Mario, Inter–Milan', 'Annullamento tardivo respinto: Mario, Inter–Milan']);
      assert.deepEqual((await store.load()).bets, [bet('mario')]);
    });

    test('cancelBet: PIN non coincidente, giocata inesistente o altrui -> rifiutato, nulla scritto', async () => {
      const { files, store, bets } = await setup({ players: [MARIO, LUIGI], bets: [bet('mario')] });
      const messages = commits(files);
      const wrong = await store.cancelBet('mario__m1', { ...MARIO_S, pinHash: sha('mario:0000') }, MATCH);
      assert.deepEqual(wrong, { ok: false, error: 'Nome o PIN non più validi: esci e rientra.' });
      const none = { ok: false, error: "Non c'è nessuna giocata da annullare: ricarica la pagina." };
      assert.deepEqual(await store.cancelBet('luigi__m1', LUIGI_S, MATCH), none);
      assert.deepEqual(await store.cancelBet('mario__m1', LUIGI_S, MATCH), none);
      assert.deepEqual(await bets(), [bet('mario')]);
      assert.deepEqual(messages, []);
    });

    test('saveResult: risultato e partita annullata', async () => {
      const { store, read } = await setup();
      const match = async () => (await read(MATCHES)).matches[0];
      assert.equal((await store.saveResult('m1', { home: 2, away: 1 })).ok, true);
      assert.deepEqual(await match(), { ...MATCH, status: 'finished', score: { home: 2, away: 1 } });
      assert.equal((await store.saveResult('m1', 'void')).ok, true);
      assert.deepEqual(await match(), { ...MATCH, status: 'void', score: null });
      assert.match((await store.saveResult('m1', { home: -1, away: 0 })).error, /interi/);
      assert.match((await store.saveResult('zz', 'void')).error, /non trovata/);
    });

    test('conflitto: si rilegge e si riprova, fino a 3 volte', async () => {
      const { files, store, read } = await setup({ players: [MARIO], bets: [] });
      const write = files.write;
      let others = 1; // un altro registra Luigi fra la nostra lettura e la nostra scrittura
      files.write = async (...args) => {
        if (others-- > 0) {
          const cur = await files.read(LEAGUE);
          await write(LEAGUE, { ...cur.data, players: [...cur.data.players, LUIGI] }, cur.sha, 'altro');
        }
        return write(...args);
      };
      assert.deepEqual(await store.placeBet(bet('mario'), MARIO_S, MATCH), { ok: true });
      assert.deepEqual(await read(LEAGUE), { players: [MARIO, LUIGI], bets: [bet('mario')] });
      others = 3;
      assert.match((await store.placeBet(bet('mario'), MARIO_S, MATCH)).error, /riprova/);
    });
  });
}
