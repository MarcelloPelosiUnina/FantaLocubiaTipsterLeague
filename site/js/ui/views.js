// Tipster League — le schermate. Dallo stato dell'app costruiscono nodi con h()/s() di dom.js:
// niente innerHTML né listener. Le azioni sono attributi data-action che app.js intercetta con
// un solo listener sulla radice, così morph() aggiorna il DOM senza perdere focus e testo digitato.

import { h, s } from './dom.js';
import {
  formatKickoff, formatDay, formatUnits, formatOdds, pickLabel, pickLongLabel, matchPhase, getOdds, moreMarkets,
  settleBet, potentialProfit, groupRounds, currentRound, computeStandings, playerHistory, staleMatches,
} from '../core/logic.js';

const NAV = [['giornata', 'Giornata'], ['classifica', 'Classifica'], ['storico', 'Storico'], ['regole', 'Regole']];
// Le cinque caselle quota, nell'ordine della schedina; Under/Over sulla linea principale della partita
const mainBoxes = (m) => [['h2h', 'home'], ['h2h', 'draw'], ['h2h', 'away'], ['totals', 'under'], ['totals', 'over']]
  .map(([market, pick]) => ({ market, pick, line: market === 'totals' ? m.odds.totals?.line ?? null : null }));
// Stessa scelta: mercato, scelta e linea (null per i mercati senza linea, come nelle giocate salvate)
const sameSel = (a, b) => a?.market === b.market && a.pick === b.pick && a.line === b.line;
const PHASE = { upcoming: 'da giocare', live: 'in corso', awaiting: 'in attesa del risultato', finished: 'finale', void: 'annullata' };
// Riassunto della giornata: [singolare, plurale]
const SUMMARY = {
  upcoming: ['da giocare'], live: ['in corso'], awaiting: ['in attesa del risultato'],
  finished: ['finita', 'finite'], void: ['annullata', 'annullate'],
};
const OUTCOME = { won: 'vinta', lost: 'persa', void: 'nulla', pending: 'in attesa' };
// Forma di computeStandings (W/L/V) -> [lettera italiana, esito]
const FORM = { W: ['V', 'won'], L: ['P', 'lost'], V: ['N', 'void'] };

const collate = new Intl.Collator('it', { sensitivity: 'base' }).compare;
const href = (name, arg) => (arg ? `#/${name}/${encodeURIComponent(arg)}` : `#/${name}`);
const button = (label, props) => h('button', { type: 'button', ...props }, label);
const invite = (what) => `Per ${what} serve il link d'invito della lega: chiedilo a chi la organizza e aprilo su questo telefono.`;
const signClass = (v) => (v > 0 ? 'is-pos' : v < 0 ? 'is-neg' : 'is-zero');
const percent = (n) => {
  const abs = Math.abs(n).toFixed(1).replace('.', ',');
  return abs === '0,0' ? '0,0%' : `${n > 0 ? '+' : '−'}${abs}%`;
};
const teams = (m) => (m ? `${m.home} – ${m.away}` : 'Partita non più in calendario');
// Una giocata si descrive con la sua linea, non con quella attuale della partita
const betLabel = (bet, m, long) => (long ? pickLongLabel : pickLabel)(bet, m ?? {});
const betText = (bet, m) => `${betLabel(bet, m, true)} a ${formatOdds(bet.odds)}, ${bet.stake} unità`;
const ifWins = (bet) => h('span', { class: 'mybet-pot' }, `se vince ${formatUnits(potentialProfit(bet.stake, bet.odds))}`);
/** Timbro dell'esito; settled = { outcome, profit } di settleBet. */
const stamp = ({ outcome, profit }) =>
  h('span', { class: `stamp out-${outcome}` }, OUTCOME[outcome] + (outcome === 'won' || outcome === 'lost' ? ` ${formatUnits(profit)}` : ''));
const entry = (label, value, cls) => h('div', null, h('dt', null, label), h('dd', { class: cls }, value));

/** '#/storico/marco' -> { name: 'storico', arg: 'marco' }; altrimenti la giornata corrente. */
export function parseRoute(hash) {
  const [name, arg] = hash.replace(/^#\/?/, '').split('/');
  if (!NAV.some(([n]) => n === name)) return { name: 'giornata', arg: null };
  try {
    return { name, arg: arg ? decodeURIComponent(arg) : null };
  } catch {
    return { name, arg: null }; // indirizzo scritto a mano con un '%' sbagliato
  }
}

/** Tutta l'app. ctx = { config, now, localMode, readOnly }. */
export function renderApp(state, ctx) {
  const { session } = state;
  const admins = ctx.config.admins;
  const c = { ...ctx, session, admin: Boolean(session) && (admins.length === 0 || admins.includes(session.playerId)) };
  if (state.data) {
    const { matches, players } = state.data;
    Object.assign(c, state.data, {
      rounds: groupRounds(matches),
      byId: new Map(matches.map((m) => [m.id, m])),
      names: new Map(players.map((p) => [p.id, p.name])),
      stale: new Set(staleMatches(matches, ctx.now).map((m) => m.id)),
    });
  }
  const modal = Boolean(state.auth);
  return [
    header(c, modal),
    h('nav', { class: 'tabs', 'aria-label': 'Sezioni', key: 'nav', inert: modal },
      NAV.map(([name, label]) => h('a', { href: href(name), 'aria-current': state.route.name === name && 'page' }, label))),
    h('main', { id: 'main', class: 'main', tabindex: '-1', key: 'main', inert: modal }, main(state, c)),
    h('div', { class: ['flash', state.flash && `is-on flash-${state.flash.kind}`], key: 'flash', role: 'status', 'aria-live': 'polite' },
      state.flash?.text ?? ''),
    modal && authSheet(state.auth, c),
  ];
}

function header(c, modal) {
  const me = c.session;
  let note = null;
  if (c.localMode) note = 'Modalità locale: i dati restano su questo dispositivo';
  else if (c.readOnly) note = "Sola lettura: per giocare apri il link d'invito";
  return h('header', { class: 'masthead', key: 'header', inert: modal },
    h('div', { class: 'masthead-row' },
      h('a', { class: 'brand', href: '#/giornata' }, c.config.leagueName),
      me
        ? h('div', { class: 'who' },
          h('a', { class: 'who-name', href: href('storico', me.playerId), title: 'Il tuo storico' }, me.playerName),
          button('Esci', { class: 'btn-link', 'data-action': 'logout' }))
        : button('Entra', { class: 'btn-small', 'data-action': 'open-auth', 'data-tab': 'login' })),
    note && h('p', { class: 'masthead-note' }, note));
}

function main(state, c) {
  if (!state.data) {
    if (!state.loadError) return h('p', { class: 'loading', role: 'status' }, 'Carico le partite…');
    return h('div', { class: 'state-box', role: 'alert' },
      h('h1', { class: 'page-title' }, 'Dati non disponibili'),
      h('p', null, state.loadError),
      button('Riprova', { class: 'btn-primary', 'data-action': 'retry' }));
  }
  const view = { classifica: standings, storico: history, regole: rules }[state.route.name] ?? round;
  return [
    state.loadError && h('div', { class: 'banner', role: 'alert', key: 'load-error' },
      h('p', null, `Aggiornamento non riuscito: ${state.loadError}`),
      button('Riprova', { class: 'btn-small', 'data-action': 'retry' })),
    view(state, c),
  ];
}

// ---------------------------------------------------------------------------
// Giornata
// ---------------------------------------------------------------------------

const phaseOf = (m, c) => matchPhase(m, c.now, c.config.matchDurationMinutes);

function round(state, c) {
  if (c.rounds.length === 0) return emptyState(state, c);
  let i = c.rounds.findIndex((r) => r.id === state.route.arg);
  if (i < 0) i = c.rounds.indexOf(currentRound(c.rounds, c.matches, c.now));
  const r = c.rounds[i];
  const matches = r.matchIds.map((id) => c.byId.get(id));
  const days = new Map(); // giorno di Roma -> partite, già in ordine di orario
  for (const m of matches) days.set(formatDay(m.commence), [...(days.get(formatDay(m.commence)) ?? []), m]);
  const count = {};
  for (const m of matches) count[phaseOf(m, c)] = (count[phaseOf(m, c)] ?? 0) + 1;
  const summary = Object.entries(SUMMARY).filter(([p]) => count[p]).map(([p, w]) => `${count[p]} ${w[count[p] === 1 ? 0 : w.length - 1]}`);

  return h('section', { class: 'round', key: `round-${r.id}`, 'aria-labelledby': 'round-title' },
    h('div', { class: 'round-nav' },
      step(c.rounds[i - 1], 'Giornata precedente', '‹'),
      h('div', { class: 'round-head' },
        h('h1', { id: 'round-title', class: 'round-title' }, r.label),
        h('p', { class: 'round-sum' }, `${matches.length} ${matches.length === 1 ? 'partita' : 'partite'}: ${summary.join(', ')}`)),
      step(c.rounds[i + 1], 'Giornata successiva', '›')),
    staleNotice(r, c),
    [...days].map(([day, list]) => h('section', { class: 'day', key: `day-${day}` },
      h('h2', { class: 'day-title' }, day),
      list.map((m) => match(m, state, c)))));
}

function step(r, label, glyph) {
  if (!r) return h('span', { class: 'round-step is-off', 'aria-hidden': 'true', key: label }, glyph);
  return h('a', { class: 'round-step', href: href('giornata', r.id), 'aria-label': `${label}: ${r.label}`, title: r.label, key: label }, glyph);
}

/** Per chi può correggere: altre giornate con partite che aspettano il risultato a mano. */
function staleNotice(r, c) {
  const others = c.rounds.filter((x) => x !== r && x.matchIds.some((id) => c.stale.has(id)));
  if (!c.admin || others.length === 0) return null;
  return h('p', { class: 'banner banner-quiet', key: 'stale' },
    'Partite che aspettano il risultato a mano: ',
    others.map((x, i) => [i ? ', ' : '', h('a', { href: href('giornata', x.id) }, x.label)]),
    '.');
}

function emptyState(state, c) {
  return h('section', { class: 'state-box', key: 'empty' },
    h('h1', { class: 'page-title' }, 'Nessuna partita in calendario'),
    c.localMode
      ? [
        h('p', null, 'In modalità locale le partite non arrivano da sole. Per vedere come funziona puoi caricare due giornate di esempio con quattro giocatori finti (PIN 0000 per tutti): restano solo su questo dispositivo.'),
        button(state.demoBusy ? 'Carico…' : 'Carica dati di esempio', { class: 'btn-primary', 'data-action': 'load-demo', 'aria-disabled': state.demoBusy && 'true' }),
      ]
      : h('p', null, 'Le partite dei prossimi giorni arrivano da sole: GitHub le scarica qualche volta al giorno. Ricontrolla più tardi.'));
}

function match(m, state, c) {
  const phase = phaseOf(m, c);
  const mine = c.session && c.bets.find((b) => b.matchId === m.id && b.playerId === c.session.playerId);
  const slip = state.slip?.matchId === m.id ? state.slip : null;
  const score = phase === 'finished' ? m.score : null; // può mancare se il file è stato corretto male
  const team = (name, goals) => h('span', { class: 'team' },
    h('span', { class: 'team-name', title: name }, name),
    goals != null && h('span', { class: 'goals' }, String(goals)));

  return h('article', { class: ['match', `is-${phase}`, mine && 'has-mine'], key: `match-${m.id}`, 'aria-labelledby': `m-${m.id}` },
    h('div', { class: 'match-head' },
      h('time', { class: 'kickoff', datetime: m.commence }, formatKickoff(m.commence)),
      h('span', { class: `phase phase-${phase}` }, PHASE[phase])),
    h('h3', { class: 'teams', id: `m-${m.id}` }, team(m.home, score?.home), h('span', { class: 'sr-only' }, ' contro '), team(m.away, score?.away)),
    phase === 'upcoming' && oddsGrid(m, mine, slip),
    phase === 'upcoming' && more(m, mine, slip, state, c),
    mine && h('div', { class: 'mybet' },
      h('span', { class: 'mybet-k' }, 'La tua giocata'),
      h('span', { class: 'mybet-v' }, betText(mine, m)),
      phase === 'upcoming' ? ifWins(mine) : stamp(settleBet(mine, m)),
      phase === 'upcoming' && !c.readOnly && cancelBlock(m, state.cancel)),
    crowd(m, phase, c),
    slip && slipView(m, slip, mine, state, c),
    phase === 'awaiting' && c.admin && c.stale.has(m.id) && resultBlock(m, state.result, c));
}

/** «Annulla giocata» sulla propria giocata, con la conferma nello stesso riquadro. */
function cancelBlock(m, cancel) {
  if (cancel?.matchId !== m.id) {
    return button('Annulla giocata', { class: 'btn-link mybet-cancel', id: `cancel-ask-${m.id}`, 'data-action': 'cancel-ask', 'data-match': m.id });
  }
  return h('div', { class: 'confirm', role: 'group', 'aria-label': 'Conferma annullamento della giocata' },
    h('p', null, 'Annullare la giocata?'),
    button(cancel.busy ? 'Annullo…' : 'Sì, annulla', { class: 'btn-danger', id: `cancel-yes-${m.id}`, 'data-action': 'cancel-confirm', 'data-match': m.id, 'aria-disabled': cancel.busy && 'true' }),
    button('No', { class: 'btn-ghost', 'data-action': 'cancel-no', 'data-match': m.id }));
}

/** Una casella quota; sel = { market, pick, line }. label: il testo della casella (di solito l'etichetta corta). */
function oddBox(m, sel, mine, slip, label = pickLabel(sel, m)) {
  const odds = getOdds(m, sel.market, sel.pick, sel.line);
  const isMine = sameSel(mine, sel);
  const long = pickLongLabel(sel, m);
  return h('button', {
    type: 'button', class: ['odd', isMine && 'is-mine'], key: `odd-${sel.market}-${sel.pick}-${sel.line}`, disabled: odds === null,
    'data-action': 'pick', 'data-match': m.id, 'data-market': sel.market, 'data-pick': sel.pick, 'data-line': sel.line,
    'aria-pressed': String(sameSel(slip, sel)),
    'aria-label': odds === null ? `${long}: quota non disponibile` : `${long}, quota ${formatOdds(odds)}${isMine ? ' (la tua giocata)' : ''}`,
  }, h('span', { class: 'odd-label' }, label), h('span', { class: 'odd-price' }, formatOdds(odds)));
}

function oddsGrid(m, mine, slip) {
  const boxes = mainBoxes(m).map((sel) => oddBox(m, sel, mine, slip));
  return h('div', { class: 'odds', role: 'group', 'aria-label': 'Quote: tocca una casella per compilare la schedina' },
    h('div', { class: 'odds-set odds-1x2' }, boxes.slice(0, 3)),
    h('div', { class: 'odds-set odds-ou' }, boxes.slice(3)));
}

/** «Altre scommesse (N)» e, aperto (uno alla volta), il pannello con i gruppi di moreMarkets. */
function more(m, mine, slip, state, c) {
  const groups = moreMarkets(m);
  const n = groups.reduce((sum, g) => sum + g.options.length, 0);
  if (n === 0) return null;
  const open = state.more === m.id;
  // a pannello chiuso il pulsante dice se la propria giocata sta lì dentro
  const inside = mine && !mainBoxes(m).some((sel) => sameSel(mine, sel));
  // esempio di handicap con la squadra che lo dà (−1 alla casa se offerto, altrimenti all'ospite)
  const fav = groups.some((g) => g.market === 'spreads' && g.options.some((o) => o.line === -1)) ? m.home : m.away;
  const help = {
    dnb: 'Se finisce in parità la puntata torna indietro.',
    // ⁠: «1-3» non va a capo sul trattino
    mgh: 'Vinci se la squadra segna un numero di gol dentro la fascia (1-⁠3: uno, due o tre gol). Quote stimate dall’1X2 e dall’Under/Over.',
    totals: 'Con una linea intera (1, 2, 3…) se i gol sono proprio quelli la puntata torna indietro.',
    spreads: `Al risultato si aggiunge l’handicap: ${fav} −1 vince se ${fav} vince con almeno 2 gol di scarto; con 1 gol di scarto la puntata torna indietro.`,
  };
  const box = (o, label) => oddBox(m, o, mine, slip, label);
  const byLine = (options) => [...new Set(options.map((o) => o.line))].map((line) => options.filter((o) => o.line === line));
  const body = (g) => {
    if (g.market === 'totals') {
      return byLine(g.options).map((pair) => h('div', { class: 'more-row more-lines' },
        h('span', { class: 'more-line', 'aria-hidden': 'true' }, String(pair[0].line)),
        pair.map((o) => box(o, o.pick === 'over' ? 'Over' : 'Under'))));
    }
    if (g.market === 'spreads') return byLine(g.options).map((pair) => h('div', { class: 'more-row' }, pair.map((o) => box(o))));
    // multigol: nella casella solo la fascia, la squadra è nel titolo
    if (g.market === 'mgh' || g.market === 'mga') return h('div', { class: 'more-grid' }, g.options.map((o) => box(o, o.pick)));
    return h('div', { class: g.market === 'score' ? 'more-grid' : 'more-row' }, g.options.map((o) => box(o)));
  };

  return [
    h('button', {
      type: 'button', class: 'more-toggle', key: `more-btn-${m.id}`, 'data-action': 'more', 'data-match': m.id,
      'aria-expanded': String(open), 'aria-controls': open && `more-${m.id}`,
    },
    h('span', { class: 'more-k' }, 'Altre scommesse ', h('span', { class: 'more-n' }, `(${n})`)),
    inside && h('span', { class: 'more-mine' }, h('span', { class: 'sr-only' }, ', la tua giocata: '), pickLabel(mine, m)),
    h('span', { class: 'more-sign', 'aria-hidden': 'true' }, open ? '−' : '+')),
    open && h('div', { class: 'more', id: `more-${m.id}`, key: `more-${m.id}`, role: 'group', 'aria-label': 'Altre scommesse' },
      groups.map((g) => h('section', { class: `more-group more-${g.market}`, key: `more-${g.market}` },
        h('h4', { class: 'more-title' }, g.title),
        help[g.market] && h('p', { class: 'more-help' }, help[g.market]),
        body(g))),
      !m.odds.extra && c.config.extraMarkets.length > 0
        && h('p', { class: 'more-help' }, `Altre quote arrivano a meno di ${c.config.extraHoursBefore} ore dalla partita.`)),
  ];
}

/** Giocate sulla partita: prima del calcio d'inizio solo quante sono, dopo chi ha giocato cosa. */
function crowd(m, phase, c) {
  const bets = c.bets.filter((b) => b.matchId === m.id);
  if (phase === 'upcoming') {
    return bets.length > 0 && h('p', { class: 'crowd-count' }, bets.length === 1 ? '1 ha giocato' : `${bets.length} hanno giocato`);
  }
  if (bets.length === 0) return h('p', { class: 'crowd-count' }, 'Nessuno ha giocato questa partita.');
  return h('table', { class: 'crowd' },
    h('caption', { class: 'sr-only' }, 'Chi ha giocato questa partita'),
    h('thead', null, h('tr', null, ['Chi', 'Scelta', 'Quota', 'Unità', 'Esito'].map((t, i) => h('th', { scope: 'col', class: i > 1 && 'num' }, t)))),
    h('tbody', null, bets.sort((a, b) => collate(a.playerName, b.playerName)).map((b) => {
      const { outcome, profit } = settleBet(b, m);
      // in attesa: un trattino, la fase è già scritta in testa alla partita
      const result = outcome === 'won' || outcome === 'lost' ? formatUnits(profit) : outcome === 'pending' ? '–' : OUTCOME[outcome];
      return h('tr', { key: `bet-${b.id}`, class: b.playerId === c.session?.playerId && 'is-me' },
        h('td', { class: 'crowd-name' }, h('a', { href: href('storico', b.playerId) }, b.playerName)),
        h('td', { class: 'crowd-pick' }, betLabel(b, m, false)),
        h('td', { class: 'num' }, formatOdds(b.odds)),
        h('td', { class: 'num' }, String(b.stake)),
        h('td', { class: `num out-${outcome}` }, result));
    })));
}

function slipView(m, slip, mine, state, c) {
  const odds = getOdds(m, slip.market, slip.pick, slip.line);
  const same = sameSel(mine, slip) && mine.stake === slip.stake;
  let cta = 'Entra per giocare';
  if (slip.busy) cta = 'Invio…';
  else if (state.session) cta = mine ? 'Cambia giocata' : 'Gioca';
  const stepBtn = (glyph, delta, label, off) =>
    button(glyph, { class: 'step', 'data-action': 'stake', 'data-delta': delta, 'aria-label': label, 'aria-disabled': off && 'true' });

  return h('section', { class: 'slip', id: 'slip', key: `slip-${m.id}`, 'aria-label': 'Schedina' },
    h('h4', { class: 'slip-title' }, 'Schedina'),
    h('dl', { class: 'receipt' },
      entry('Scelta', pickLongLabel(slip, m)),
      entry('Quota', formatOdds(odds), 'mono'),
      h('div', { class: 'receipt-stake' },
        h('dt', { id: 'stake-label' }, 'Puntata'),
        h('dd', { class: 'stepper' },
          stepBtn('−', '-1', 'Una unità in meno', slip.stake <= c.config.minStake),
          h('output', { class: 'stake', 'aria-live': 'polite', 'aria-labelledby': 'stake-label' }, String(slip.stake)),
          stepBtn('+', '1', 'Una unità in più', slip.stake >= c.config.maxStake))),
      h('div', { class: 'receipt-total' }, h('dt', null, 'Vincita potenziale'), h('dd', { class: 'mono' }, formatUnits(potentialProfit(slip.stake, odds))))),
    mine && h('p', { class: 'slip-note' }, same
      ? 'È già la tua giocata: confermandola di nuovo vale la quota di adesso.'
      : `Ora hai ${betText(mine, m)}. «Cambia giocata» la sostituisce, con la quota di adesso.`),
    c.readOnly && h('p', { class: 'notice' }, invite('giocare')),
    slip.error && h('p', { class: 'slip-error', role: 'alert' }, slip.error),
    h('div', { class: 'slip-actions' },
      !c.readOnly && button(cta, { class: 'btn-primary', id: 'slip-submit', 'data-action': 'place-bet', 'aria-disabled': slip.busy && 'true' }),
      button('Chiudi', { class: 'btn-ghost', 'data-action': 'slip-close' })));
}

/** Risultato a mano: gol di casa e ospite, oppure partita annullata (con conferma). */
function resultBlock(m, result, c) {
  if (c.readOnly) return h('p', { class: 'notice' }, `Il risultato non è arrivato da solo. ${invite('inserirlo')}`);
  const open = result?.matchId === m.id ? result : null;
  const toggle = button('Inserisci risultato', { class: 'btn-small', 'data-action': 'result-open', 'data-match': m.id, 'aria-expanded': String(Boolean(open)) });
  if (!open) return h('div', { class: 'result' }, toggle);
  const goals = (side, name) => h('label', null,
    h('span', { class: 'result-team' }, `Gol ${name}`),
    h('input', { id: `goals-${side}-${m.id}`, name: side, type: 'text', inputmode: 'numeric', pattern: '[0-9]*', maxlength: '2', autocomplete: 'off' }));
  return h('div', { class: 'result' }, toggle,
    h('form', { class: 'result-form', 'data-action': 'save-result', 'data-match': m.id, novalidate: true, key: `result-${m.id}` },
      h('p', { class: 'result-help' }, 'Il risultato non è arrivato da solo: scrivilo tu. Se la partita non si è giocata, annullala e le giocate diventano nulle.'),
      h('div', { class: 'result-goals' }, goals('home', m.home), goals('away', m.away)),
      open.error && h('p', { class: 'slip-error', role: 'alert' }, open.error),
      h('div', { class: 'result-actions' },
        h('button', { type: 'submit', class: 'btn-primary', 'aria-disabled': open.busy && 'true' }, open.busy ? 'Salvo…' : 'Salva risultato'),
        !open.confirmVoid && button('Annulla partita', { class: 'btn-ghost', 'data-action': 'void-ask', 'data-match': m.id })),
      open.confirmVoid && h('div', { class: 'confirm', role: 'group', 'aria-label': 'Conferma annullamento' },
        h('p', null, `Annullare ${teams(m)}? Tutte le giocate su questa partita diventano nulle.`),
        button('Sì, annulla la partita', { class: 'btn-danger', id: `void-yes-${m.id}`, 'data-action': 'void-confirm', 'data-match': m.id }),
        button('No', { class: 'btn-ghost', 'data-action': 'void-cancel' }))));
}

// ---------------------------------------------------------------------------
// Classifica
// ---------------------------------------------------------------------------

function standings(state, c) {
  const r = c.rounds.find((x) => x.id === state.filter);
  const rows = computeStandings(c.bets, c.matches, r && { matchIds: r.matchIds });
  const th = (cls, label) => h('th', { scope: 'col', class: cls }, label);
  const table = h('table', { class: 'standings' },
    h('caption', { class: 'sr-only' }, r ? `Classifica ${r.label}` : 'Classifica generale'),
    h('thead', null, h('tr', null,
      th('col-rank', h('abbr', { title: 'Posizione' }, '#')),
      th('col-name', 'Giocatore'),
      th('num col-profit', 'Profitto'),
      th('num col-yield', 'Yield'),
      th('num col-vpn', h('abbr', { title: 'vinte, perse, nulle' }, 'V-P-N')),
      th('col-form', 'Forma'))),
    h('tbody', null, rows.map((row) => {
      const me = row.playerId === c.session?.playerId;
      return h('tr', { key: `row-${row.playerId}`, class: me && 'is-me' },
        h('td', { class: 'col-rank' }, String(row.rank)),
        h('td', { class: 'col-name' },
          h('a', { href: href('storico', row.playerId) }, row.playerName),
          me && h('span', { class: 'sr-only' }, ' (tu)'),
          formStrip(row.form, 'form-inline')),
        h('td', { class: 'num col-profit' },
          h('span', { class: `profit ${signClass(row.profit)}` }, formatUnits(row.profit)),
          h('span', { class: 'yield-inline' }, percent(row.yield))),
        h('td', { class: 'num col-yield' }, percent(row.yield)),
        h('td', { class: 'num col-vpn' }, `${row.won}-${row.lost}-${row.void}`),
        h('td', { class: 'col-form' }, formStrip(row.form, 'form-col')));
    })));

  return h('section', { class: 'page', key: 'standings' },
    h('h1', { class: 'page-title' }, 'Classifica'),
    h('div', { class: 'filter' },
      h('label', { for: 'standings-filter' }, 'Mostra'),
      h('select', { id: 'standings-filter', 'data-action': 'filter', 'data-controlled': true },
        h('option', { value: 'all', selected: !r }, 'Generale'),
        [...c.rounds].reverse().map((x) => h('option', { value: x.id, selected: x === r }, x.label)))),
    rows.length === 0
      ? h('p', { class: 'empty' }, r ? 'Nessuno ha giocato le partite di questa giornata.' : 'Ancora nessuna giocata. La classifica si riempie man mano che le partite finiscono.')
      : [table, h('p', { class: 'fineprint' }, 'Profitto in unità. Yield: profitto diviso unità puntate. V-P-N: vinte, perse, nulle. Forma: ultime cinque giocate chiuse. Tocca un nome per il suo storico.')]);
}

function formStrip(form, cls) {
  if (form.length === 0) return h('span', { class: `form ${cls} is-empty` }, '–');
  return h('span', { class: `form ${cls}`, role: 'img', 'aria-label': `Ultime giocate: ${form.map((f) => OUTCOME[FORM[f][1]]).join(', ')}` },
    form.map((f) => h('span', { class: `form-dot out-${FORM[f][1]}`, 'aria-hidden': 'true' }, FORM[f][0])));
}

// ---------------------------------------------------------------------------
// Storico
// ---------------------------------------------------------------------------

function history(state, c) {
  const pid = state.route.arg ?? c.session?.playerId;
  const own = Boolean(pid) && pid === c.session?.playerId;
  // appena registrato il nome può non essere ancora nei dati caricati
  const name = c.names.get(pid) ?? (own ? c.session.playerName : null);
  if (!name) {
    return h('section', { class: 'page', key: 'history-none' },
      h('h1', { class: 'page-title' }, 'Storico'),
      pid
        ? h('p', { class: 'empty' }, 'Nessun giocatore con questo nome.')
        : [
          h('p', null, 'Entra con nome e PIN per vedere le tue giocate, oppure guarda quelle degli altri.'),
          button('Entra', { class: 'btn-primary', 'data-action': 'open-auth', 'data-tab': 'login' }),
        ],
      others(null, c));
  }
  // di un altro si nascondono le giocate su partite non ancora iniziate
  const all = playerHistory(pid, c.bets, c.matches);
  const items = own ? all : all.filter((it) => it.match && phaseOf(it.match, c) !== 'upcoming');
  const hidden = all.length - items.length;
  const row = computeStandings(c.bets, c.matches).find((x) => x.playerId === pid);
  const profit = row?.profit ?? 0;

  return h('section', { class: 'page', key: `history-${pid}` },
    h('h1', { class: 'page-title' }, own ? 'Il tuo storico' : `Storico di ${name}`),
    h('dl', { class: 'receipt receipt-summary' },
      entry('Profitto', formatUnits(profit), `mono ${signClass(profit)}`),
      entry('Yield', percent(row?.yield ?? 0), 'mono'),
      entry('Giocate', row ? `${items.length} (${row.won}-${row.lost}-${row.void})` : String(items.length), 'mono')),
    chart(items, own ? 'tuo profitto' : `profitto di ${name}`),
    hidden > 0 && h('p', { class: 'fineprint' }, hidden === 1
      ? '1 giocata su una partita non ancora iniziata: si vedrà al calcio d’inizio.'
      : `${hidden} giocate su partite non ancora iniziate: si vedranno al calcio d’inizio.`),
    items.length
      ? h('ol', { class: 'history' }, [...items].reverse().map((it) => historyItem(it, c)))
      : h('p', { class: 'empty' }, own
        ? ['Non hai ancora giocato. Apri la giornata e tocca una quota per compilare la schedina. ', h('a', { href: '#/giornata' }, 'Vai alla giornata')]
        : `${name} non ha ancora giocate da mostrare.`),
    others(pid, c));
}

function historyItem(it, c) {
  const { bet, match: m } = it;
  const phase = m ? phaseOf(m, c) : 'awaiting';
  return h('li', { class: 'hist', key: `hist-${bet.id}` },
    h('div', { class: 'hist-top' },
      h('time', { class: 'kickoff', datetime: m?.commence }, m ? formatKickoff(m.commence) : ''),
      phase === 'upcoming' ? ifWins(bet) : stamp(it)),
    h('p', { class: 'hist-match' }, teams(m),
      phase === 'finished' && m.score && h('span', { class: 'mono hist-score' }, `${m.score.home}–${m.score.away}`)),
    h('p', { class: 'hist-bet' }, h('span', { class: 'hist-pick' }, betLabel(bet, m, false)), ` a ${formatOdds(bet.odds)}, ${bet.stake} unità`));
}

function others(pid, c) {
  const list = c.players.filter((p) => p.id !== pid).sort((a, b) => collate(a.name, b.name));
  if (list.length === 0) return null;
  return h('nav', { class: 'others', 'aria-label': 'Storico degli altri giocatori' },
    h('h2', { class: 'others-title' }, pid ? 'Gli altri' : 'Giocatori'),
    h('ul', null, list.map((p) => h('li', { key: `p-${p.id}` }, h('a', { href: href('storico', p.id) }, p.name)))));
}

/** Grafico SVG del profitto cumulato, una giocata chiusa dopo l'altra, partendo da zero. */
function chart(items, who) {
  const done = items.filter((it) => it.outcome !== 'pending');
  if (done.length === 0) return h('p', { class: 'fineprint' }, 'Il grafico del profitto compare dopo la prima giocata chiusa.');
  const [W, H, LEFT, RIGHT, PAD] = [320, 150, 10, 56, 14];
  const values = [0, ...done.map((it) => it.cumulative)];
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (min === max) [min, max] = [min - 1, max + 1];
  const r1 = (n) => Math.round(n * 10) / 10;
  const x = (i) => r1(LEFT + ((W - LEFT - RIGHT) * i) / done.length);
  const y = (v) => r1(PAD + ((H - 2 * PAD) * (max - v)) / (max - min));
  const last = values.at(-1);
  const lastY = Math.min(Math.max(y(last), 10), H - 6);
  const desc = `Andamento del ${who}: ${done.length} ${done.length === 1 ? 'giocata chiusa' : 'giocate chiuse'}, ora ${formatUnits(last)} unità.`;
  return h('figure', { class: 'chart' },
    s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': desc, class: 'chart-svg' },
      s('line', { class: 'chart-zero', x1: LEFT, x2: W - 50, y1: y(0), y2: y(0) }),
      Math.abs(y(0) - lastY) >= 12 && s('text', { class: 'chart-label', x: W - 46, y: y(0) + 4 }, '0'),
      s('path', { class: 'chart-line', d: values.map((v, i) => `${i ? 'L' : 'M'}${x(i)} ${y(v)}`).join(' ') }),
      done.map((it, i) => s('circle', { class: `chart-dot dot-${it.outcome}`, cx: x(i + 1), cy: y(it.cumulative), r: 4 },
        s('title', null, `${teams(it.match)}: ${OUTCOME[it.outcome]}${it.outcome === 'void' ? '' : ` ${formatUnits(it.profit)}`}, totale ${formatUnits(it.cumulative)}`))),
      s('text', { class: `chart-label ${signClass(last)}`, x: W - 46, y: lastY + 4 }, formatUnits(last))),
    h('figcaption', { class: 'fineprint' }, 'Profitto cumulato in unità, una giocata chiusa dopo l’altra. Linea tratteggiata: zero.'));
}

// ---------------------------------------------------------------------------
// Regole
// ---------------------------------------------------------------------------

function rules(state, c) {
  const { minStake, maxStake, totalsLine, extraMarkets, extraHoursBefore } = c.config;
  const line = String(totalsLine).replace('.', ',');
  const section = (title, ...paragraphs) => [h('h2', null, title), paragraphs.map((p) => p && h('p', null, p))];
  return h('section', { class: 'page rules', key: 'rules' },
    h('h1', { class: 'page-title' }, 'Regole'),
    section('Come si gioca',
      `Su ogni partita fai al massimo una giocata: 1 (vince la squadra di casa), X (pareggio), 2 (vince la squadra ospite), oppure Under o Over ${totalsLine} (gol totali sotto o sopra ${line}). Punti da ${minStake} a ${maxStake} unità: sono punti finti, non soldi.`),
    section('Altre scommesse',
      'Sotto le quote di ogni partita, «Altre scommesse» apre il resto: doppia chance (1X, 12, X2: vinci con uno dei due segni), pareggio rimborsato, Gol / No gol (segnano tutte e due le squadre oppure no), Under/Over su altre linee e handicap. La giocata resta una per partita: se ne scegli un’altra, prende il posto di quella di prima.',
      'Multigol casa e multigol ospite: vinci se quella squadra segna un numero di gol dentro la fascia, estremi compresi (1-⁠3: uno, due o tre gol). Nessun bookmaker li quota: le quote sono stimate dall’1X2 e dall’Under/Over e le fasce troppo improbabili (quota stimata sopra 6) non si giocano.',
      'A volte la puntata torna indietro e la giocata vale zero: con il pareggio rimborsato se finisce pari; con l’handicap e con l’Under/Over su una linea intera se si finisce proprio sulla linea (Inter −1 e l’Inter vince 2–1, oppure Over 3 con 3 gol).',
      extraMarkets.length > 0 && `Le quote delle altre scommesse si scaricano una volta sola, circa ${extraHoursBefore} ore prima della partita; doppia chance e pareggio rimborsato si calcolano dall’1X2. In ogni caso vale la quota del momento in cui giochi.`),
    section('La quota resta quella del momento',
      'Quando giochi, la quota del momento viene scritta sulla tua giocata e non cambia più, anche se poi i bookmaker la spostano. Fino al calcio d’inizio puoi cambiare scelta o puntata: in quel caso vale la quota del momento in cui cambi.'),
    section('Si chiude al calcio d’inizio',
      'Fino al calcio d’inizio puoi cambiare la tua giocata o annullarla («Annulla giocata»). Al calcio d’inizio le giocate si chiudono. Conta l’orologio di GitHub, non quello del telefono: una giocata arrivata dopo viene annullata. Prima si vede solo quante persone hanno giocato una partita; dopo, chi ha giocato cosa e a che quota.'),
    section('La classifica',
      `Se vinci guadagni la puntata per la quota meno uno: 3 unità a 2,10 fanno ${formatUnits(potentialProfit(3, 2.1))}. Se perdi, perdi la puntata. Partita annullata: giocata nulla, zero.`,
      'Vince chi ha il profitto più alto. A parità conta lo yield, cioè il profitto diviso per le unità puntate, poi il numero di giocate vinte. C’è anche la classifica della singola giornata.'),
    section('Nome e PIN',
      'Alla prima giocata ti registri con il nome: il sito ti dà un PIN di 4 cifre che serve per entrare da un altro dispositivo. Se lo perdi, chi organizza la lega può azzerarlo e ti registri di nuovo con lo stesso nome, senza perdere le giocate.'),
    section('Orari',
      'Tutti gli orari sono quelli italiani. Le quote si aggiornano qualche volta al giorno e i risultati arrivano poco dopo la fine delle partite: non è un servizio in diretta.'));
}

// ---------------------------------------------------------------------------
// Entra / Registrati
// ---------------------------------------------------------------------------

function authSheet(auth, c) {
  const reg = auth.tab === 'register';
  let title = reg ? 'Registrati' : 'Entra';
  let body;
  if (auth.pin) {
    // dopo la registrazione: il PIN si vede una volta sola, si chiude solo confermando
    title = 'Il tuo PIN';
    body = [
      h('p', { class: 'sheet-lead' }, `Benvenuto, ${auth.name}. Il tuo PIN è:`),
      h('p', { class: 'pin-big' }, auth.pin),
      h('p', { class: 'pin-warning' }, 'Segnalo adesso: ti serve per entrare da un altro dispositivo e non verrà più mostrato. Se lo perdi, chiedi a chi organizza la lega di azzerarlo.'),
      button('Ho segnato il PIN', { class: 'btn-primary', id: 'pin-ok', 'data-action': 'pin-ok' }),
    ];
  } else {
    const tab = (name, label) => h('button', {
      type: 'button', role: 'tab', id: `tab-${name}`, class: 'tab', 'aria-selected': String(auth.tab === name),
      'aria-controls': 'auth-panel', 'data-action': 'auth-tab', 'data-tab': name,
    }, label);
    const panel = { id: 'auth-panel', role: 'tabpanel', 'aria-labelledby': `tab-${auth.tab}`, key: 'auth-panel' };
    body = [
      auth.forBet && h('p', { class: 'sheet-lead' }, 'Per giocare la schedina entra con il tuo nome e il PIN. La prima volta, registrati.'),
      h('div', { class: 'tablist', role: 'tablist', 'aria-label': 'Entra o registrati' }, tab('login', 'Entra'), tab('register', 'Registrati')),
      reg && c.readOnly
        ? h('div', panel, h('p', { class: 'notice' }, invite('registrarti')))
        : h('form', { ...panel, class: 'auth-form', 'data-action': 'auth', novalidate: true },
          h('label', { for: 'auth-name' }, 'Nome'),
          h('input', { id: 'auth-name', name: 'name', type: 'text', autocomplete: 'username', autocapitalize: 'words', spellcheck: 'false', maxlength: '24' }),
          !reg && [
            h('label', { for: 'auth-pin' }, 'PIN di 4 cifre'),
            h('input', { id: 'auth-pin', name: 'pin', type: 'password', inputmode: 'numeric', pattern: '[0-9]*', maxlength: '4', autocomplete: 'current-password' }),
          ],
          auth.error && h('p', { class: 'slip-error', role: 'alert' }, auth.error),
          h('button', { type: 'submit', class: 'btn-primary', 'aria-disabled': auth.busy && 'true' }, auth.busy ? 'Attendi…' : title),
          h('p', { class: 'fineprint' }, reg
            ? 'Scrivi il nome che gli altri vedranno in classifica: il PIN te lo dà il sito subito dopo. Maiuscole e accenti non contano, «Mario» e «mario» sono la stessa persona.'
            : 'Prima volta? Tocca «Registrati» qui sopra.')),
    ];
  }
  return h('div', { class: 'sheet-wrap', key: 'auth' },
    h('div', { class: 'sheet-backdrop', 'data-action': !auth.pin && 'auth-close' }),
    h('section', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'auth-title' },
      h('div', { class: 'sheet-head' },
        h('h2', { id: 'auth-title', class: 'sheet-title' }, title),
        !auth.pin && button('Chiudi', { class: 'btn-link', 'data-action': 'auth-close' })),
      body));
}
