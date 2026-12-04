// Tipster League — i dati: due file JSON con versione, su GitHub (API Contents) oppure in
// localStorage (modalità locale), e lo store usato dall'app sopra di essi.

import { validateName, newPin, hashPin } from './auth.js';

export const MATCHES = 'data/matches.json';
export const LEAGUE = 'data/league.json';

/** Contenuto di un file che non esiste ancora. */
export const EMPTY = {
  [MATCHES]: { oddsFetchedAt: null, scoresFetchedAt: null, matches: [] },
  [LEAGUE]: { players: [], bets: [] },
};

const fail = (error) => ({ ok: false, error });

// atob/btoa lavorano su byte: per i nomi accentati si passa dall'UTF-8.
// (atob ignora da sé gli a capo che GitHub mette nel base64.)
function toBase64(text) {
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
}

function fromBase64(b64) {
  return new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
}

/** JSON con un elemento per riga negli elenchi, così i diff dei commit si leggono. */
function serialize(data) {
  const list = (items) => `[\n${items.map((x) => `    ${JSON.stringify(x)}`).join(',\n')}\n  ]`;
  const fields = Object.entries(data).map(
    ([key, value]) => `  ${JSON.stringify(key)}: ${Array.isArray(value) && value.length ? list(value) : JSON.stringify(value)}`,
  );
  return `{\n${fields.join(',\n')}\n}\n`;
}

/** I file nel repository (pubblico): leggere non richiede il token, scrivere sì. */
export function createGithubFiles({ repo, branch = 'main', token = '', fetch = globalThis.fetch }) {
  async function call(path, { method = 'GET', body, auth = token, raw = false } = {}) {
    const headers = { Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json' };
    if (auth) headers.Authorization = `Bearer ${auth}`;
    if (body) headers['Content-Type'] = 'application/json';
    const url = `https://api.github.com/repos/${repo}/contents/${path}?ref=${encodeURIComponent(branch)}`;
    try {
      // no-cache: dato sempre fresco, ma con richieste condizionali (304) che non consumano il limite orario
      return await fetch(url, { method, headers, body, cache: 'no-cache' });
    } catch {
      return null; // rete assente
    }
  }

  return {
    async read(path) {
      let auth = token;
      let res = await call(path, { auth });
      // Invito scaduto o revocato: i file sono pubblici, si legge senza token
      if (res?.status === 401 && auth) res = await call(path, { auth: (auth = '') });
      if (res?.status === 404) return { ok: true, data: null, sha: null };
      if (!res?.ok) return fail('network');
      const { content, sha } = await res.json();
      let text = content && fromBase64(content);
      if (!text) {
        // Oltre 1 MB l'API non manda il contenuto: si chiede il file grezzo
        const rawRes = await call(path, { auth, raw: true });
        if (!rawRes?.ok) return fail('network');
        text = await rawRes.text();
      }
      try {
        return { ok: true, data: JSON.parse(text), sha };
      } catch {
        return fail('invalid'); // modificato a mano su GitHub e rimasto rotto
      }
    },

    async write(path, data, sha, message) {
      if (!token) return fail('auth');
      const body = JSON.stringify({ message, content: toBase64(serialize(data)), branch, ...(sha && { sha }) });
      const res = await call(path, { method: 'PUT', body });
      // time: orario del commit secondo GitHub, non secondo il telefono
      if (res?.ok) return { ok: true, time: (await res.json()).commit.committer.date };
      if (res?.status === 409 || res?.status === 422) return fail('conflict');
      if ([401, 403, 404].includes(res?.status)) return fail('auth');
      return fail('network');
    },
  };
}

/** Gli stessi file in localStorage (chiavi 'tl.data/…'). La versione è un contatore. */
export function createLocalFiles({ storage = globalThis.localStorage, now = Date.now } = {}) {
  const get = (path) => JSON.parse(storage.getItem(`tl.${path}`) ?? '{"sha":null,"data":null}');
  return {
    async read(path) {
      return { ok: true, ...get(path) };
    },
    async write(path, data, sha) {
      const cur = get(path);
      if ((sha ?? null) !== cur.sha) return fail('conflict');
      storage.setItem(`tl.${path}`, JSON.stringify({ sha: String(Number(cur.sha ?? 0) + 1), data }));
      return { ok: true, time: new Date(now()).toISOString() };
    },
  };
}

/** Leggi → modifica → scrivi, riprovando (max 3 volte) se qualcuno ha scritto nel frattempo.
 *  change(data) modifica data sul posto; se restituisce un testo è un errore e non si scrive nulla. */
export async function updateFile(files, path, change, message) {
  for (let i = 0; i < 3; i++) {
    const cur = await files.read(path);
    if (!cur.ok) return cur;
    const data = cur.data ?? structuredClone(EMPTY[path]);
    const error = change(data);
    if (error) return fail(error);
    const res = await files.write(path, data, cur.sha, message);
    if (res.error !== 'conflict') return res;
  }
  return fail('conflict');
}

const MESSAGES = {
  network: 'GitHub non risponde: controlla la connessione e riprova fra poco.',
  auth: "Per giocare serve il link d'invito della lega.",
  conflict: 'Altri stanno salvando nello stesso momento: riprova.',
  invalid: 'Un file dei dati è stato modificato a mano e contiene un errore: va corretto su GitHub.',
};

/** Codici d'errore dei file -> messaggi da mostrare; i messaggi già in italiano passano così come sono. */
const tell = (res) => (res.ok ? res : fail(MESSAGES[res.error] ?? res.error));

/** Lo store dell'app. Tutti i metodi sono async e rispondono { ok, … } | { ok:false, error }. */
export function createStore({ files }) {
  let labels = new Map(); // matchId -> «Casa–Ospite», per i messaggi dei commit

  /** Comune a placeBet e cancelBet: scrive change(league, giocata betId attuale) col commit `message`, poi
   *  decide l'orologio di GitHub: una scrittura arrivata dopo il calcio d'inizio si disfa subito (commit
   *  `undo`), rimettendo la giocata com'era o togliendola se non c'era, e si risponde con l'errore `late`. */
  async function writeBet(playerId, betId, session, match, change, { message, undo, late }) {
    let previous; // la giocata com'era, per poterla ripristinare
    const res = await updateFile(files, LEAGUE, (league) => {
      const player = league.players.find((p) => p.id === playerId);
      if (!player?.pinHash || player.pinHash !== session.pinHash) return 'Nome o PIN non più validi: esci e rientra.';
      previous = league.bets.find((b) => b.id === betId);
      return change(league, previous);
    }, message);
    if (!res.ok) return tell(res);
    if (Date.parse(res.time) < Date.parse(match.commence)) return { ok: true };
    await updateFile(files, LEAGUE, (league) => {
      league.bets = league.bets.filter((b) => b.id !== betId).concat(previous ?? []);
    }, undo);
    return fail(late);
  }

  return {
    /** Giocatori senza pinHash; contano solo le giocate fatte prima del calcio d'inizio. */
    async load() {
      const [m, l] = await Promise.all([files.read(MATCHES), files.read(LEAGUE)]);
      if (!m.ok || !l.ok) return tell(m.ok ? l : m);
      const { matches } = m.data ?? structuredClone(EMPTY[MATCHES]);
      const { players, bets } = l.data ?? structuredClone(EMPTY[LEAGUE]);
      labels = new Map(matches.map((x) => [x.id, `${x.home}–${x.away}`]));
      const starts = new Map(matches.map((x) => [x.id, Date.parse(x.commence)]));
      return {
        ok: true,
        players: players.map(({ pinHash, ...p }) => p),
        matches,
        bets: bets.filter((b) => Date.parse(b.updatedAt) < starts.get(b.matchId)),
      };
    },

    /** Il PIN lo sceglie il sito e va mostrato una volta sola. */
    async register(name) {
      const n = validateName(name);
      if (!n.ok) return n;
      const pin = newPin();
      const pinHash = await hashPin(n.id, pin);
      let playerName = n.name;
      const res = await updateFile(files, LEAGUE, (league) => {
        const old = league.players.find((p) => p.id === n.id);
        if (old?.pinHash) return 'Questo nome è già preso: se sei tu, entra con il tuo PIN.';
        playerName = old?.name ?? n.name;
        // pinHash vuoto = PIN perso, azzerato dal proprietario: nuovo PIN e le giocate restano
        if (old) old.pinHash = pinHash;
        else league.players.push({ id: n.id, name: n.name, pinHash, createdAt: new Date().toISOString() });
      }, `Registrazione di ${n.name}`);
      return res.ok ? { ok: true, pin, session: { playerId: n.id, playerName, pinHash } } : tell(res);
    },

    async login(name, pin) {
      const n = validateName(name);
      if (!n.ok) return n;
      const p = String(pin ?? '').trim();
      if (!/^\d{4}$/.test(p)) return fail('Il PIN è di 4 cifre.');
      const res = await files.read(LEAGUE);
      if (!res.ok) return tell(res);
      const player = res.data?.players.find((x) => x.id === n.id);
      if (!player) return fail('Nessun giocatore con questo nome: controlla come l’hai scritto oppure registrati.');
      if (!player.pinHash) return fail('Il tuo PIN è stato azzerato: registrati di nuovo con lo stesso nome.');
      const pinHash = await hashPin(n.id, p);
      if (pinHash !== player.pinHash) return fail('PIN sbagliato: riprova.');
      return { ok: true, session: { playerId: player.id, playerName: player.name, pinHash } };
    },

    /** bet = buildBet(...) su `match`; sostituisce la giocata con lo stesso id. Dopo il calcio d'inizio
     *  (orologio di GitHub) la giocata si annulla subito. */
    async placeBet(bet, session, match) {
      const game = `${match.home}–${match.away}`;
      return writeBet(bet.playerId, bet.id, session, match, (league) => {
        const i = league.bets.findIndex((b) => b.id === bet.id);
        if (i >= 0) league.bets[i] = bet;
        else league.bets.push(bet);
      }, {
        message: `Giocata di ${session.playerName}: ${game}`,
        undo: `Giocata tardiva annullata: ${session.playerName}, ${game}`,
        late: 'La partita è già iniziata: i pronostici sono chiusi.',
      });
    },

    /** Toglie la propria giocata betId su `match`. Dopo il calcio d'inizio (orologio di GitHub)
     *  la giocata si rimette subito com'era. */
    async cancelBet(betId, session, match) {
      const game = `${match.home}–${match.away}`;
      return writeBet(session.playerId, betId, session, match, (league, mine) => {
        // anche quella di un altro: per chi chiede non c'è
        if (mine?.playerId !== session.playerId) return "Non c'è nessuna giocata da annullare: ricarica la pagina.";
        league.bets.splice(league.bets.indexOf(mine), 1);
      }, {
        message: `Giocata annullata: ${session.playerName}, ${game}`,
        undo: `Annullamento tardivo respinto: ${session.playerName}, ${game}`,
        late: 'La partita è già iniziata: la giocata non si può più annullare.',
      });
    },

    /** Risultato inserito a mano: { home, away } (gol interi ≥ 0) oppure 'void' (partita annullata). */
    async saveResult(matchId, result) {
      const isVoid = result === 'void';
      if (!isVoid && ![result.home, result.away].every((g) => Number.isInteger(g) && g >= 0)) {
        return fail('Scrivi i gol con numeri interi, da 0 in su.');
      }
      const game = labels.get(matchId) ?? matchId;
      const message = isVoid ? `Partita annullata: ${game}` : `Risultato ${game}: ${result.home}-${result.away}`;
      return tell(await updateFile(files, MATCHES, (file) => {
        const match = file.matches.find((m) => m.id === matchId);
        if (!match) return 'Partita non trovata: ricarica la pagina.';
        match.status = isVoid ? 'void' : 'finished';
        match.score = isVoid ? null : { home: result.home, away: result.away };
      }, message));
    },
  };
}
