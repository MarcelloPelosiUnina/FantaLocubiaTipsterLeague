// Tipster League — l'app: stato, navigazione con l'hash, caricamento dei dati e azioni.
// Il disegno sta in ui/views.js; qui si reagisce a dati e tocchi e si ridisegna con morph(),
// che non fa perdere focus, testo digitato e scroll. Un solo listener per tipo di evento sulla radice.

import config from '../config.js';
import { morph } from './ui/dom.js';
import { createStore, createGithubFiles, createLocalFiles } from './core/store.js';
import { acceptInvite, getToken, getSession, setSession, clearSession } from './core/auth.js';
import { loadDemo } from './core/demo.js';
import { validateBet, buildBet, canBet, pickLongLabel, formatOdds } from './core/logic.js';
import { renderApp, parseRoute } from './ui/views.js';

// Prima di tutto il link d'invito (#invito=TOKEN): salva il token e lo toglie dall'indirizzo.
const invited = acceptInvite();
const localMode = !config.repo;
const token = getToken();
const files = localMode ? createLocalFiles() : createGithubFiles({ repo: config.repo, branch: config.branch, token });
const store = createStore({ files });
const ctx = { config, localMode, readOnly: !localMode && !token };
// ?demo=1 in modalità locale: dati di esempio se non ce ne sono
let wantDemo = localMode && new URLSearchParams(location.search).get('demo') === '1';

const root = document.getElementById('app');
const state = {
  route: parseRoute(location.hash),
  data: null, // { players, matches, bets } dell'ultimo caricamento riuscito
  loadError: null,
  session: getSession(),
  slip: null, // { matchId, market, pick, line (numero o null), stake, error, busy }
  more: null, // id della partita con «Altre scommesse» aperto
  auth: null, // { tab: 'login' | 'register', forBet, error, busy, pin, name }
  result: null, // risultato a mano: { matchId, confirmVoid, error, busy }
  cancel: null, // conferma per annullare la propria giocata: { matchId, busy }
  flash: null, // { kind: 'ok' | 'error', text }
  filter: 'all', // classifica: 'all' o id della giornata
  demoBusy: false,
};

let focusTarget = null; // selettore da mettere a fuoco dopo il prossimo disegno
let returnFocus = null; // dove tornare chiudendo il pannello di accesso
let lastStake = config.minStake;
let flashTimer = 0;

const findMatch = (id) => state.data.matches.find((m) => m.id === id);
const myBet = (matchId) => state.data.bets.find((b) => b.matchId === matchId && b.playerId === state.session?.playerId);

function render() {
  // La schedina resta aperta solo finché quella scelta si può giocare: il timer la chiude al calcio d'inizio.
  const slip = state.slip;
  const m = slip && findMatch(slip.matchId); // può sparire se matches.json viene corretto a mano
  if (slip && !slip.busy && !(m && canBet(m, slip, Date.now()))) state.slip = null;
  morph(root, renderApp(state, { ...ctx, now: Date.now() }));
  if (focusTarget) root.querySelector(focusTarget)?.focus();
  focusTarget = null;
}

function flash(kind, text) {
  state.flash = { kind, text };
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => update(() => (state.flash = null)), 6000);
  render();
}

/** Cambia lo stato e ridisegna. */
function update(change) {
  change();
  render();
}

/** Segna un'operazione in corso (schedina, accesso, risultato) e ridisegna. */
const start = (op) => update(() => Object.assign(op, { busy: true, error: null }));

// ---------------------------------------------------------------------------
// Caricamento: mai due insieme; chi lo chiede durante un giro ne ottiene un altro subito dopo.
// ---------------------------------------------------------------------------

let running = null;
let again = false;

function refresh() {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        again = false;
        await load();
      } while (again);
    } finally {
      running = null; // subito, non in un passaggio successivo: nessuna richiesta va persa
    }
  })();
  return running;
}

async function load() {
  let res = await store.load();
  if (wantDemo && res.ok && res.matches.length === 0 && res.players.length === 0) {
    await loadDemo(files);
    res = await store.load();
  }
  wantDemo = false;
  if (res.ok) state.data = res;
  state.loadError = res.ok ? null : res.error;
  render();
}

// ---------------------------------------------------------------------------
// Schedina e giocata
// ---------------------------------------------------------------------------

function pick({ match: matchId, market, pick: choice, line: lineText }) {
  const line = lineText ? Number(lineText) : null;
  const cur = state.slip;
  if (cur?.busy) return;
  if (cur?.matchId === matchId && cur.market === market && cur.pick === choice && cur.line === line) {
    state.slip = null; // seconda pressione sulla stessa casella: chiude
    return render();
  }
  const stake = cur?.matchId === matchId ? cur.stake : (myBet(matchId)?.stake ?? lastStake);
  state.slip = { matchId, market, pick: choice, line, stake, error: null, busy: false };
  render();
  const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.getElementById('slip')?.scrollIntoView({ block: 'nearest', behavior: smooth ? 'smooth' : 'auto' });
}

function changeStake({ delta }) {
  const slip = state.slip;
  if (slip.busy) return;
  slip.stake = lastStake = Math.min(config.maxStake, Math.max(config.minStake, slip.stake + Number(delta)));
  slip.error = null;
  render();
}

async function placeBet() {
  const slip = state.slip;
  if (slip.busy) return;
  if (!state.session) return openAuth({ tab: 'login', forBet: true });
  // se nel frattempo la schedina si è chiusa (partita iniziata), l'errore va comunque detto
  const fail = (error) => {
    slip.error = error;
    render();
    if (state.slip !== slip) flash('error', error);
  };
  const match = findMatch(slip.matchId);
  const input = { playerName: state.session.playerName, market: slip.market, pick: slip.pick, line: slip.line, stake: slip.stake };
  const now = Date.now();
  const valid = validateBet(input, match, now, config);
  if (!valid.ok) return fail(valid.error);
  const existing = myBet(match.id);
  const bet = buildBet(input, match, now, existing);
  start(slip);
  const res = await store.placeBet(bet, state.session, match);
  slip.busy = false;
  if (!res.ok) return fail(res.error);
  state.slip = null;
  const what = `${pickLongLabel(bet, match)} a ${formatOdds(bet.odds)}, ${bet.stake} unità`;
  focusTarget = `[data-match="${match.id}"][data-market="${bet.market}"][data-pick="${bet.pick}"]${bet.line === null ? '' : `[data-line="${bet.line}"]`}`;
  flash('ok', existing ? `Giocata cambiata: ${what}.` : `Giocata registrata: ${what}.`);
  await refresh();
}

async function cancelBet(matchId) {
  const op = state.cancel;
  if (op.busy) return;
  const match = findMatch(matchId);
  // già iniziata per l'orologio del telefono: inutile scrivere (e poi ripristinare) su GitHub
  if (Date.now() >= Date.parse(match.commence)) {
    state.cancel = null;
    return flash('error', 'La partita è già iniziata: la giocata non si può più annullare.');
  }
  start(op);
  const res = await store.cancelBet(myBet(matchId).id, state.session, match);
  state.cancel = null;
  // l'errore va nell'avviso: dopo il calcio d'inizio il riquadro della conferma non c'è più
  if (!res.ok) {
    focusTarget = `#cancel-ask-${matchId}`;
    return flash('error', res.error);
  }
  flash('ok', `Giocata annullata: ${match.home}–${match.away}.`);
  await refresh();
}

// ---------------------------------------------------------------------------
// Entra / Registrati / Esci
// ---------------------------------------------------------------------------

function openAuth({ tab, forBet = false }) {
  returnFocus = document.activeElement;
  state.auth = { tab, forBet, error: null, busy: false, pin: null, name: null };
  focusTarget = '#auth-name';
  render();
}

function closeAuth() {
  // mai durante l'invio, né prima che il nuovo giocatore abbia visto il suo PIN
  if (state.auth.busy || state.auth.pin) return;
  state.auth = null;
  render();
  if (returnFocus?.isConnected) returnFocus.focus();
  returnFocus = null;
}

async function submitAuth(form) {
  const auth = state.auth;
  if (auth.busy) return;
  const fd = new FormData(form);
  const reg = auth.tab === 'register';
  start(auth);
  const res = reg ? await store.register(fd.get('name')) : await store.login(fd.get('name'), fd.get('pin'));
  auth.busy = false;
  if (!res.ok) return update(() => (auth.error = res.error));
  setSession(res.session);
  state.session = res.session;
  const name = res.session.playerName;
  if (reg) {
    Object.assign(auth, { pin: res.pin, name }); // il PIN si vede una volta sola
    focusTarget = '#pin-ok';
    render();
    return refresh(); // il nuovo giocatore entra nell'elenco
  }
  closeAuth();
  flash('ok', ctx.readOnly ? `Ciao ${name}. Per giocare serve ancora il link d'invito.` : `Ciao ${name}, ora puoi giocare.`);
}

function pinSeen() {
  const { name } = state.auth;
  state.auth.pin = null;
  closeAuth();
  flash('ok', `Benvenuto, ${name}: ora puoi giocare.`);
}

function logout() {
  clearSession();
  state.session = state.result = state.cancel = null;
  flash('ok', 'Sei uscito. Per giocare di nuovo tocca «Entra».');
}

// ---------------------------------------------------------------------------
// Risultato a mano (admin, solo partite in staleMatches) e dati di esempio
// ---------------------------------------------------------------------------

async function saveResult(matchId, result) {
  const r = state.result;
  if (r.busy) return;
  start(r);
  const res = await store.saveResult(matchId, result);
  r.busy = false;
  if (!res.ok) return update(() => (r.error = res.error));
  state.result = null;
  const m = findMatch(matchId);
  flash('ok', result === 'void'
    ? `Partita annullata: ${m.home} – ${m.away}. Le giocate sono nulle.`
    : `Risultato salvato: ${m.home} ${result.home}–${result.away} ${m.away}.`);
  await refresh();
}

async function demo() {
  if (state.demoBusy) return;
  update(() => (state.demoBusy = true));
  const res = await loadDemo(files);
  state.demoBusy = false;
  if (!res.ok) return flash('error', res.error);
  flash('ok', 'Dati di esempio caricati. Entra come Marco, Giulia, Luca o Sara con PIN 0000.');
  await refresh();
}

// ---------------------------------------------------------------------------
// Eventi (delega sulla radice). Ogni azione riceve il dataset dell'elemento toccato.
// ---------------------------------------------------------------------------

const ACTIONS = {
  pick,
  more: ({ match }) => update(() => (state.more = state.more === match ? null : match)),
  stake: changeStake,
  'slip-close': () => update(() => (state.slip = null)),
  'place-bet': placeBet,
  'open-auth': openAuth,
  'auth-tab': ({ tab }) => update(() => Object.assign(state.auth, { tab, error: null })),
  'auth-close': closeAuth,
  'pin-ok': pinSeen,
  logout,
  retry: () => refresh(),
  'load-demo': demo,
  'result-open': ({ match }) => update(() => {
    const open = state.result?.matchId !== match;
    state.result = open ? { matchId: match, confirmVoid: false, error: null, busy: false } : null;
    if (open) focusTarget = `#goals-home-${match}`;
  }),
  'void-ask': ({ match }) => update(() => {
    state.result.confirmVoid = true;
    focusTarget = `#void-yes-${match}`;
  }),
  'void-cancel': () => update(() => (state.result.confirmVoid = false)),
  'void-confirm': ({ match }) => saveResult(match, 'void'),
  'cancel-ask': ({ match }) => update(() => {
    state.cancel = { matchId: match, busy: false };
    focusTarget = `#cancel-yes-${match}`;
  }),
  'cancel-no': ({ match }) => update(() => {
    state.cancel = null;
    focusTarget = `#cancel-ask-${match}`;
  }),
  'cancel-confirm': ({ match }) => cancelBet(match),
};

root.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || el.tagName === 'FORM' || el.tagName === 'SELECT' || el.getAttribute('aria-disabled') === 'true') return;
  ACTIONS[el.dataset.action]?.(el.dataset);
});

root.addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;
  if (form.dataset.action === 'auth') return submitAuth(form);
  // gol: solo cifre; altrimenti NaN e il messaggio d'errore lo dà lo store
  const fd = new FormData(form);
  const goals = (side) => (/^\d{1,2}$/.test(fd.get(side).trim()) ? Number(fd.get(side)) : NaN);
  saveResult(form.dataset.match, { home: goals('home'), away: goals('away') });
});

root.addEventListener('change', (e) => {
  if (e.target.dataset.action === 'filter') update(() => (state.filter = e.target.value));
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (state.auth) closeAuth();
  else update(() => (state.slip = null));
});

window.addEventListener('hashchange', () => {
  if (acceptInvite()) return location.reload(); // invito aperto con il sito già aperto
  const prev = state.route.name;
  state.route = parseRoute(location.hash);
  state.result = state.cancel = null;
  render();
  window.scrollTo(0, 0);
  // cambiando sezione il lettore di schermo riparte dal contenuto nuovo
  if (prev !== state.route.name) document.getElementById('main').focus({ preventScroll: true });
});

// Dati: ogni 2 minuti se la pagina è visibile e al ritorno in primo piano. Senza token ogni 5:
// GitHub concede 60 letture l'ora per indirizzo IP a chi non è autenticato, e ogni giro ne fa 2.
// Ogni 30 secondi si ridisegna e basta, così al calcio d'inizio le caselle quota si chiudono.
const refreshIfVisible = () => document.visibilityState === 'visible' && refresh();
document.addEventListener('visibilitychange', refreshIfVisible);
setInterval(refreshIfVisible, (ctx.readOnly ? 5 : 2) * 60 * 1000);
setInterval(render, 30 * 1000);

document.title = config.leagueName;
render();
if (invited) flash('ok', 'Invito accettato: ora puoi registrarti e giocare.');
refresh();
