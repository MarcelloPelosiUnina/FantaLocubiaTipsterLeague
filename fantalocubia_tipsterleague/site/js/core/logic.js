// Tipster League — regole del gioco. Funzioni pure (niente DOM, rete o storage):
// le usano il sito, lo script dell'Action e i test.
// I dati li scrive solo il nostro codice, quindi si valida solo ai confini: le risposte di
// The Odds API (normalizeEvent, extractOdds, normalizeScore) e il form della giocata (validateBet).

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const THREE_DAYS = 3 * DAY;
const PICKS = { h2h: ['home', 'draw', 'away'], totals: ['over', 'under'] };
const FORM = { won: 'W', lost: 'L', void: 'V' };

const clean = (s) => String(s ?? '').trim().replace(/\s+/g, ' ');
const isoUtc = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z'); // come l'API
const startOf = (match) => (match ? Date.parse(match.commence) : Infinity);
const mapById = (matches) => new Map(matches.map((m) => [m.id, m]));
const toCents = (n) => Math.round(n * 100);
const cmp = (a, b) => (a > b) - (a < b);
const byName = new Intl.Collator('it-IT', { sensitivity: 'base' }).compare;

/** "  Mário Rossi " -> "mario-rossi". */
export function slugify(name) {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Arrotonda lontano da zero. Il margine minimo assorbe l'errore binario (1.005 è 1.00499…).
function roundTo(n, digits) {
  const f = 10 ** digits;
  const r = Math.round(Math.abs(n) * f + 1e-6) / f;
  return n < 0 && r !== 0 ? -r : r; // mai -0
}

export function round2(n) {
  return roundTo(n, 2);
}

// ---------------------------------------------------------------------------
// The Odds API -> modello
// ---------------------------------------------------------------------------

/** Evento dell'API -> { id, home, away, commence }; null se manca qualcosa. */
export function normalizeEvent(apiEvent) {
  const home = clean(apiEvent.home_team);
  const away = clean(apiEvent.away_team);
  const ms = Date.parse(apiEvent.commence_time);
  if (!apiEvent.id || !home || !away || Number.isNaN(ms)) return null;
  return { id: apiEvent.id, home, away, commence: isoUtc(ms) };
}

// Prezzi di un mercato: dal primo bookmaker preferito che lo ha completo, altrimenti media di
// tutti quelli che lo hanno completo. names: campo -> nome dell'esito nell'API.
function marketOdds(apiEvent, cfg, key, names, point) {
  const complete = [];
  for (const b of apiEvent.bookmakers ?? []) {
    const outcomes = b.markets?.find((m) => m.key === key)?.outcomes ?? [];
    const prices = {};
    for (const [field, name] of Object.entries(names)) {
      prices[field] = Number(outcomes.find((o) => o.name === name && o.point === point)?.price);
    }
    if (Object.values(prices).every((p) => p > 1)) complete.push({ key: b.key, prices });
  }
  if (complete.length === 0) return null;
  const preferred = cfg.preferredBookmakers.map((k) => complete.find((c) => c.key === k)).find(Boolean);
  const out = {};
  for (const field of Object.keys(names)) {
    const sum = complete.reduce((s, c) => s + c.prices[field], 0);
    out[field] = round2(preferred ? preferred.prices[field] : sum / complete.length);
  }
  return out;
}

/** Quote di un evento di /odds -> { h2h: { home, draw, away } | null, totals: { line, over, under } | null }. */
export function extractOdds(apiEvent, cfg) {
  const line = cfg.totalsLine;
  // gli esiti h2h non hanno point: undefined === undefined
  const h2h = marketOdds(apiEvent, cfg, 'h2h', { home: apiEvent.home_team, draw: 'Draw', away: apiEvent.away_team });
  const totals = marketOdds(apiEvent, cfg, 'totals', { over: 'Over', under: 'Under' }, line);
  return { h2h, totals: totals && { line, ...totals } };
}

/** Evento di /scores -> { id, completed, score: { home, away } | null }; null senza id. */
export function normalizeScore(apiEvent) {
  if (!apiEvent.id) return null;
  // l'API manda i gol come stringhe ("2"), abbinati per nome squadra
  const goals = (team) => {
    const s = apiEvent.scores?.find((x) => x.name === team)?.score;
    return /^\d+$/.test(s) ? Number(s) : null;
  };
  const home = goals(apiEvent.home_team);
  const away = goals(apiEvent.away_team);
  const score = home === null || away === null ? null : { home, away };
  return { id: apiEvent.id, completed: apiEvent.completed === true, score };
}

// ---------------------------------------------------------------------------
// Partite e giocate
// ---------------------------------------------------------------------------

/** 'upcoming' | 'live' | 'awaiting' (finita sul campo, senza risultato) | 'finished' | 'void'. */
export function matchPhase(match, now, durationMin = 110) {
  if (match.status === 'finished' || match.status === 'void') return match.status;
  const start = Date.parse(match.commence);
  if (now < start) return 'upcoming';
  if (now < start + durationMin * MINUTE) return 'live';
  return 'awaiting';
}

/** Quota attuale di una scelta, o null se il mercato non è quotato. */
export function getOdds(match, market, pick) {
  return match.odds[market]?.[pick] ?? null;
}

export function canBet(match, market, now) {
  return matchPhase(match, now) === 'upcoming' && match.odds[market] != null;
}

/** input dal form: { playerName, market, pick, stake (numero o stringa) }. */
export function validateBet(input, match, now, cfg) {
  const fail = (error) => ({ ok: false, error });
  const name = clean(input.playerName);
  if (!name) return fail('Scrivi il tuo nome prima di giocare.');
  if ([...name].length > 24) return fail('Il nome può avere al massimo 24 caratteri.');
  if (!slugify(name)) return fail('Il nome deve contenere almeno una lettera o un numero.');

  if (!match) return fail('Partita non trovata: forse è stata eliminata.');
  const phase = matchPhase(match, now);
  if (phase === 'void') return fail('La partita è stata annullata: non si accettano pronostici.');
  if (phase === 'finished') return fail('La partita è già terminata: non si accettano pronostici.');
  if (phase !== 'upcoming') return fail('La partita è già iniziata: i pronostici sono chiusi.');

  const { market, pick } = input;
  if (!Object.hasOwn(PICKS, market)) return fail('Tipo di scommessa non valido: scegli 1 X 2 oppure Under/Over.');
  if (!PICKS[market].includes(pick)) return fail('Scelta non valida per questo tipo di scommessa.');
  if (getOdds(match, market, pick) === null) return fail('Quota non disponibile per questa scelta: riprova più tardi.');

  const stake = /^\s*-?\d+(\.\d+)?\s*$/.test(input.stake) ? Number(input.stake) : NaN;
  const range = `fra ${cfg.minStake} e ${cfg.maxStake} unità`;
  if (!Number.isFinite(stake)) return fail(`Indica una puntata ${range}.`);
  if (!Number.isInteger(stake)) return fail(`La puntata deve essere un numero intero ${range}.`);
  if (stake < cfg.minStake || stake > cfg.maxStake) return fail(`La puntata deve essere ${range}.`);
  return { ok: true };
}

/** Giocata da salvare (dopo validateBet). Quota e linea restano bloccate nella giocata. */
export function buildBet(input, match, now, existingBet) {
  const playerName = clean(input.playerName);
  const playerId = slugify(playerName);
  const nowIso = new Date(now).toISOString();
  return {
    id: `${playerId}__${match.id}`,
    playerId,
    playerName,
    matchId: match.id,
    market: input.market,
    pick: input.pick,
    line: input.market === 'totals' ? match.odds.totals.line : null,
    stake: Number(input.stake),
    odds: getOdds(match, input.market, input.pick),
    placedAt: existingBet ? existingBet.placedAt : nowIso,
    updatedAt: nowIso,
  };
}

/** -> { outcome: 'pending' | 'won' | 'lost' | 'void', profit }. match undefined = partita sparita. */
export function settleBet(bet, match) {
  if (match?.status === 'void') return { outcome: 'void', profit: 0 };
  // finita senza punteggio: data/matches.json corretto a mano male, si aspetta
  if (match?.status !== 'finished' || !match.score) return { outcome: 'pending', profit: 0 };
  const { home, away } = match.score;
  let won;
  if (bet.market === 'h2h') {
    won = bet.pick === 'home' ? home > away : bet.pick === 'away' ? away > home : home === away;
  } else {
    const goals = home + away;
    if (goals === bet.line) return { outcome: 'void', profit: 0 }; // linea intera: rimborso
    won = bet.pick === 'over' ? goals > bet.line : goals < bet.line;
  }
  return won ? { outcome: 'won', profit: potentialProfit(bet.stake, bet.odds) } : { outcome: 'lost', profit: -bet.stake };
}

export function potentialProfit(stake, odds) {
  return round2(stake * (odds - 1));
}

// ---------------------------------------------------------------------------
// Date nel fuso di Roma
// ---------------------------------------------------------------------------

// Intl dà solo i numeri nel fuso di Roma (ora legale compresa); i nomi italiani sono fissi.
const ROME = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome', hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
});
const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno',
  'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
const DAYS = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
const pad2 = (n) => String(n).padStart(2, '0');

/** { year, month, day, hour, minute, dayName, monthName } di Roma. date: ISO o epoch ms. */
function rome(date) {
  const p = {};
  for (const { type, value } of ROME.formatToParts(new Date(date))) p[type] = Number(value);
  p.dayName = DAYS[new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()];
  p.monthName = MONTHS[p.month - 1];
  return p;
}

/** "sab 5 dic, 20:45". */
export function formatKickoff(iso) {
  const p = rome(iso);
  return `${p.dayName.slice(0, 3)} ${p.day} ${p.monthName.slice(0, 3)}, ${pad2(p.hour)}:${pad2(p.minute)}`;
}

/** "sabato 5 dicembre". */
export function formatDay(iso) {
  const p = rome(iso);
  return `${p.dayName} ${p.day} ${p.monthName}`;
}

// ---------------------------------------------------------------------------
// Formattazione
// ---------------------------------------------------------------------------

/** "+12,50" / "−3,00" (segno meno U+2212) / "0,00". */
export function formatUnits(n) {
  const v = round2(n);
  if (v === 0) return '0,00';
  return (v > 0 ? '+' : '\u2212') + Math.abs(v).toFixed(2).replace('.', ',');
}

/** "2,10"; "–" se la quota manca. */
export function formatOdds(n) {
  return n > 0 ? round2(n).toFixed(2).replace('.', ',') : '–';
}

/** "1" / "X" / "2" / "Over 2.5" / "Under 2.5". match: partita, oppure { line } di una giocata. */
export function pickLabel(market, pick, match) {
  if (market === 'h2h') return { home: '1', draw: 'X', away: '2' }[pick];
  const line = match.odds?.totals?.line ?? match.line ?? 2.5;
  return `${pick === 'over' ? 'Over' : 'Under'} ${line}`;
}

/** "Vittoria Inter", "Pareggio", "Over 2.5 gol". */
export function pickLongLabel(market, pick, match) {
  if (market === 'totals') return `${pickLabel(market, pick, match)} gol`;
  if (pick === 'home') return `Vittoria ${match.home || 'squadra di casa'}`;
  if (pick === 'away') return `Vittoria ${match.away || 'squadra ospite'}`;
  return 'Pareggio';
}

// ---------------------------------------------------------------------------
// Giornate, classifica, storico
// ---------------------------------------------------------------------------

/**
 * Raggruppa le partite in giornate, in ordine di calcio d'inizio. Si apre una nuova giornata
 * dopo 10 partite, se una squadra è già in campo nella giornata o dopo un buco ≥ 3 giorni
 * dalla partita precedente. -> [{ id: 'r-AAAA-MM-GG'(-2…), label, start, end, matchIds }]
 */
export function groupRounds(matches) {
  const sorted = [...matches].sort((a, b) => startOf(a) - startOf(b) || cmp(a.id, b.id));
  const groups = [];
  let cur = null;
  for (const m of sorted) {
    const ms = startOf(m);
    if (!cur || cur.ids.length >= 10 || ms - cur.last >= THREE_DAYS || cur.teams.has(m.home) || cur.teams.has(m.away)) {
      cur = { ids: [], teams: new Set(), first: ms };
      groups.push(cur);
    }
    cur.ids.push(m.id);
    cur.teams.add(m.home).add(m.away);
    cur.last = ms;
  }

  const seen = new Map();
  return groups.map((g) => {
    const a = rome(g.first);
    const b = rome(g.last);
    const base = `r-${a.year}-${pad2(a.month)}-${pad2(a.day)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const mon = (p) => p.monthName.slice(0, 3);
    let label = `Giornata ${a.day}–${b.day} ${mon(a)}`;
    if (a.month !== b.month || a.year !== b.year) label = `Giornata ${a.day} ${mon(a)} – ${b.day} ${mon(b)}`;
    else if (a.day === b.day) label = `Giornata ${a.day} ${mon(a)}`;
    return { id: n === 1 ? base : `${base}-${n}`, label, start: isoUtc(g.first), end: isoUtc(g.last), matchIds: g.ids };
  });
}

/**
 * La prima giornata con una partita ancora da chiudere, altrimenti l'ultima (null se non ce ne sono).
 * Le partite stale (senza risultato da oltre 3 giorni) non tengono attiva una giornata vecchia.
 */
export function currentRound(rounds, matches, now) {
  const byId = mapById(matches);
  const open = (m) => m && m.status === 'scheduled' && startOf(m) >= now - THREE_DAYS;
  return rounds.find((r) => r.matchIds.some((id) => open(byId.get(id)))) ?? rounds.at(-1) ?? null;
}

/**
 * Classifica (generale o, con matchIds, di una giornata). Ordine: profitto, yield, vinte, nome;
 * rank condiviso a parità di profitto e yield. Somme in centesimi.
 */
export function computeStandings(bets, matches, { matchIds } = {}) {
  const byId = mapById(matches);
  const only = matchIds && new Set(matchIds);
  const players = new Map();
  for (const bet of bets) {
    if (only && !only.has(bet.matchId)) continue;
    const match = byId.get(bet.matchId);
    const { outcome, profit } = settleBet(bet, match);
    let p = players.get(bet.playerId);
    if (!p) {
      p = { playerId: bet.playerId, nameAt: -Infinity, cents: 0, stakedCents: 0, bets: 0,
        won: 0, lost: 0, void: 0, pending: 0, closed: [] };
      players.set(bet.playerId, p);
    }
    const t = Date.parse(bet.updatedAt);
    if (t >= p.nameAt) {
      p.playerName = bet.playerName; // vale il nome della giocata più recente
      p.nameAt = t;
    }
    p.bets += 1;
    p[outcome] += 1;
    if (outcome === 'won' || outcome === 'lost') {
      p.cents += toCents(profit);
      p.stakedCents += toCents(bet.stake);
    }
    if (outcome !== 'pending') p.closed.push({ start: startOf(match), t, outcome });
  }

  const rows = [...players.values()].map((p) => ({
    playerId: p.playerId,
    playerName: p.playerName,
    profit: p.cents / 100,
    staked: p.stakedCents / 100,
    bets: p.bets,
    settled: p.won + p.lost + p.void,
    won: p.won,
    lost: p.lost,
    void: p.void,
    pending: p.pending,
    yield: p.stakedCents > 0 ? roundTo((p.cents / p.stakedCents) * 100, 1) : 0,
    form: p.closed.sort((a, b) => a.start - b.start || a.t - b.t).slice(-5).map((c) => FORM[c.outcome]),
    rank: 0,
  }));
  rows.sort((a, b) => b.profit - a.profit || b.yield - a.yield || b.won - a.won
    || byName(a.playerName, b.playerName) || cmp(a.playerId, b.playerId));
  rows.forEach((r, i) => {
    const prev = rows[i - 1];
    r.rank = prev && prev.profit === r.profit && prev.yield === r.yield ? prev.rank : i + 1;
  });
  return rows;
}

/** Giocate di un giocatore in ordine di partita -> [{ bet, match (null se sparita), outcome, profit, cumulative }]. */
export function playerHistory(playerId, bets, matches) {
  const byId = mapById(matches);
  let cents = 0;
  return bets
    .filter((bet) => bet.playerId === playerId)
    .map((bet) => ({ bet, match: byId.get(bet.matchId) ?? null }))
    .sort((a, b) => startOf(a.match) - startOf(b.match) || Date.parse(a.bet.updatedAt) - Date.parse(b.bet.updatedAt))
    .map(({ bet, match }) => {
      const { outcome, profit } = settleBet(bet, match);
      cents += toCents(profit);
      return { bet, match, outcome, profit, cumulative: cents / 100 };
    });
}

/** Partite ancora 'scheduled' iniziate da più di 3 giorni: il risultato va inserito a mano. */
export function staleMatches(matches, now) {
  return matches.filter((m) => m.status === 'scheduled' && startOf(m) < now - THREE_DAYS);
}
