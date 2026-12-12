// Tipster League — regole del gioco. Funzioni pure (niente DOM, rete o storage):
// le usano il sito, lo script dell'Action e i test.
// I dati li scrive solo il nostro codice, quindi si valida solo ai confini: le risposte di The Odds API
// (normalizeEvent, extractOdds, extractExtraOdds, normalizeScore) e il form della giocata (validateBet).

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const THREE_DAYS = 3 * DAY;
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

/** Esiti di un mercato per ogni bookmaker: [{ key, outcomes }] ([] se quel bookmaker non lo ha). */
const offers = (apiEvent, key) => (apiEvent.bookmakers ?? [])
  .map((b) => ({ key: b.key, outcomes: b.markets?.find((m) => m.key === key)?.outcomes ?? [] }));

// list: [{ key, prices: { campo: prezzo } }]. Prezzi del primo bookmaker preferito che li ha tutti,
// altrimenti media di tutti quelli che li hanno tutti, se sono almeno min; altrimenti null.
function choose(list, cfg, min = 1) {
  const complete = list.filter((c) => Object.values(c.prices).every((p) => p > 1));
  const preferred = cfg.preferredBookmakers.map((k) => complete.find((c) => c.key === k)).find(Boolean);
  if (!preferred && complete.length < min) return null;
  const out = {};
  for (const field of Object.keys(complete[0].prices)) {
    const sum = complete.reduce((s, c) => s + c.prices[field], 0);
    out[field] = round2(preferred ? preferred.prices[field] : sum / complete.length);
  }
  return out;
}

// Un mercato con esiti noti. names: campo -> [nome dell'esito nell'API, point] (senza point: undefined).
function marketOdds(apiEvent, cfg, key, names, min) {
  return choose(offers(apiEvent, key).map(({ key: bookmaker, outcomes }) => ({
    key: bookmaker,
    prices: Object.fromEntries(Object.entries(names).map(([field, [name, point]]) =>
      [field, Number(outcomes.find((o) => o.name === name && o.point === point)?.price)])),
  })), cfg, min);
}

/** Quote di un evento di /odds -> { h2h: { home, draw, away } | null, totals: { line, over, under } | null }. */
export function extractOdds(apiEvent, cfg) {
  const line = cfg.totalsLine;
  const h2h = marketOdds(apiEvent, cfg, 'h2h', { home: [apiEvent.home_team], draw: ['Draw'], away: [apiEvent.away_team] });
  const totals = marketOdds(apiEvent, cfg, 'totals', { over: ['Over', line], under: ['Under', line] });
  return { h2h, totals: totals && { line, ...totals } };
}

/**
 * Quote di /events/{id}/odds -> { btts: { yes, no } | null, totals: [{ line, over, under }],
 * spreads: [{ line, home, away }], score: { 'golCasa-golOspite': quota } }. Linee crescenti.
 * Totals: linee diverse da cfg.totalsLine. Spreads: line è l'handicap della casa (l'ospite ha −line), |line| ≥ 1.
 * Qui pochi bookmaker quotano ogni esito e la media di uno solo dava quote incoerenti fra linee vicine:
 * servono almeno 2 bookmaker, o un preferito. Una linea con una quota sotto 1,05 (vincita quasi zero) non c'è,
 * e nemmeno una linea le cui quote contraddicono quelle della linea prima.
 */
export function extractExtraOdds(apiEvent, cfg) {
  const { home_team: home, away_team: away } = apiEvent;
  // Solo linee .0 e .5: quelle a quarti dividono la puntata su due linee
  const linesOf = (key, name) => [...new Set(offers(apiEvent, key)
    .flatMap((b) => b.outcomes.filter((o) => !name || o.name === name).map((o) => o.point)))]
    .filter((line) => Number.isInteger(line * 2)).sort((a, b) => a - b);
  // Ogni linea ha la media di bookmaker diversi: salendo di linea la quota `up` deve salire e `down` scendere,
  // altrimenti la linea contraddice la precedente (Over 5 più alto di Over 5.5) e si scarta
  const byLine = (key, lines, names, up, down) => lines.reduce((kept, line) => {
    const q = marketOdds(apiEvent, cfg, key, names(line), 2);
    const last = kept.at(-1);
    const ok = q && Object.values(q).every((p) => p >= 1.05) && (!last || (q[up] > last[up] && q[down] < last[down]));
    return ok ? [...kept, { line, ...q }] : kept;
  }, []);
  // Risultato esatto: "Como:1|Bologna:2" -> '1-2'. L'ordine delle squadre nel nome cambia da bookmaker a bookmaker.
  const byScore = {};
  for (const { key, outcomes } of offers(apiEvent, 'correct_score')) {
    for (const o of outcomes) {
      const goals = Object.fromEntries(String(o.name).split('|').map((part) => part.split(':')));
      if (!/^\d+$/.test(goals[home]) || !/^\d+$/.test(goals[away])) continue;
      (byScore[`${Number(goals[home])}-${Number(goals[away])}`] ??= []).push({ key, prices: { q: Number(o.price) } });
    }
  }
  const score = Object.fromEntries(Object.entries(byScore).map(([result, list]) => [result, choose(list, cfg, 2)?.q])
    .filter(([, q]) => q));
  return {
    btts: marketOdds(apiEvent, cfg, 'btts', { yes: ['Yes'], no: ['No'] }, 2),
    totals: byLine('alternate_totals', linesOf('alternate_totals').filter((l) => l !== cfg.totalsLine),
      (l) => ({ over: ['Over', l], under: ['Under', l] }), 'over', 'under'),
    spreads: byLine('alternate_spreads', linesOf('alternate_spreads', home).filter((l) => Math.abs(l) >= 1),
      (l) => ({ home: [home, l], away: [away, -l] }), 'away', 'home'),
    score,
  };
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

const sign = (home, away) => (home > away ? 'home' : home < away ? 'away' : 'draw');
const signed = (n) => (n > 0 ? `+${n}` : `−${-n}`); // segno meno vero
const withLong = (short, long) => [short, long(short)];
// Doppia chance e pareggio rimborsato si calcolano dall'1X2: quota offerta solo se > 1
const offer = (q) => (round2(q) > 1 ? round2(q) : null);

// Multigol: nessun bookmaker lo dà, le quote si stimano dall'1X2 e dall'Under/Over principale con due
// Poisson indipendenti. Sulle code il modello regala (Over 5.5 +70…+87% sulle quote vere): fuori da 1,05–6 non si quota.
const BANDS = ['1-2', '1-3', '1-4', '1-5', '2-3', '2-4', '2-5', '3-4', '3-5', '4-5'];
const band = (pick) => pick.split('-').map(Number);
const pmf = (mean) => { // probabilità di 0, 1, … 10 gol
  const p = [Math.exp(-mean)];
  for (let k = 1; k <= 10; k++) p.push((p[k - 1] * mean) / k);
  return p;
};
const sum = (list) => list.reduce((s, x) => s + x, 0);
// f crescente: 40 dimezzamenti di [lo, hi] verso f = 0
const bisect = (f, lo, hi) => {
  for (let i = 0; i < 40; i++) [lo, hi] = f((lo + hi) / 2) < 0 ? [(lo + hi) / 2, hi] : [lo, (lo + hi) / 2];
  return (lo + hi) / 2;
};

/** Dalle quote di /odds -> { home: { fascia: quota | null }, away: …, means: [gol attesi casa, ospite] }; null senza 1X2 o Under/Over. */
export function multigol({ h2h: q, totals: t }) {
  if (!q || !t) return null;
  const S = 1 / q.home + 1 / q.draw + 1 / q.away; // margine dell'1X2
  const pOver = 1 / t.over / (1 / t.over + 1 / t.under);
  const T = bisect((x) => 1 - sum(pmf(x).slice(0, Math.floor(t.line) + 1)) - pOver, 0.05, 10); // gol attesi
  const s = bisect((x) => { // quota di T della casa: P(vince la casa) − P(vince l'ospite) come nell'1X2
    const [h, a] = [pmf(T * x), pmf(T * (1 - x))];
    return sum(h.flatMap((ph, i) => a.map((pa, j) => ph * pa * Math.sign(i - j)))) - (1 / q.home - 1 / q.away) / S;
  }, 0.01, 0.99);
  const quotes = (mean) => Object.fromEntries(BANDS.map((b) => {
    const [lo, hi] = band(b);
    const odds = round2(1 / (sum(pmf(mean).slice(lo, hi + 1)) * S));
    return [b, odds >= 1.05 && odds <= 6 ? odds : null];
  }));
  return { home: quotes(T * s), away: quotes(T * (1 - s)), means: [T * s, T * (1 - s)] };
}
// Il ridisegno chiede ogni fascia più volte: un modello per oggetto match.odds (mai modificato, solo sostituito)
const fitted = new WeakMap();
const multigolMarket = (team) => ({
  title: 'Multigol', team, picks: BANDS,
  quotes: (o) => (fitted.has(o) ? fitted : fitted.set(o, multigol(o))).get(o)?.[team],
  won: (p, h, a) => {
    const [[lo, hi], goals] = [band(p), team === 'home' ? h : a];
    return goals >= lo && goals <= hi;
  },
  label: (p, line, H, A) => {
    const [[lo, hi], name] = [band(p), team === 'home' ? H : A];
    return [`MG ${name} ${p}`, `Multigol ${name}: da ${lo} a ${hi} gol`];
  },
});

/**
 * I mercati. picks: scelte ammesse (score: qualunque 'golCasa-golOspite' quotato).
 * quotes(odds, line) -> { scelta: quota }. won(pick, golCasa, golOspite, line) -> true vinta, false persa,
 * null nulla (rimborso). label(pick, line, casa, ospite) -> [etichetta corta, lunga].
 * team (multigol): 'home' | 'away', il titolo del gruppo prende il nome di quella squadra.
 */
const MARKETS = {
  h2h: {
    picks: ['home', 'draw', 'away'],
    quotes: (o) => o.h2h,
    won: (p, h, a) => p === sign(h, a),
    label: (p, line, H, A) => ({ home: ['1', `Vittoria ${H}`], draw: ['X', 'Pareggio'], away: ['2', `Vittoria ${A}`] })[p],
  },
  dc: {
    title: 'Doppia chance', picks: ['1x', '12', 'x2'],
    quotes: ({ h2h: q }) => q && {
      '1x': offer(1 / (1 / q.home + 1 / q.draw)), 12: offer(1 / (1 / q.home + 1 / q.away)), x2: offer(1 / (1 / q.draw + 1 / q.away)),
    },
    won: (p, h, a) => p.includes({ home: '1', draw: 'x', away: '2' }[sign(h, a)]),
    label: (p, line, H, A) => withLong(p.toUpperCase(),
      (s) => `Doppia chance ${s} (${{ '1x': `${H} o pareggio`, 12: `${H} o ${A}`, x2: `pareggio o ${A}` }[p]})`),
  },
  dnb: {
    title: 'Pareggio rimborsato', picks: ['home', 'away'],
    quotes: ({ h2h: q }) => q && { home: offer(q.home * (1 - 1 / q.draw)), away: offer(q.away * (1 - 1 / q.draw)) },
    won: (p, h, a) => (h === a ? null : p === sign(h, a)),
    label: (p, line, H, A) => (p === 'home' ? ['1 rimb.', `${H}, pareggio rimborsato`] : ['2 rimb.', `${A}, pareggio rimborsato`]),
  },
  btts: {
    title: 'Gol / No gol', picks: ['yes', 'no'],
    quotes: (o) => o.extra?.btts,
    won: (p, h, a) => p === (h > 0 && a > 0 ? 'yes' : 'no'),
    label: (p) => (p === 'yes' ? ['Gol', 'Gol: segnano entrambe'] : ['No gol', 'No gol: almeno una non segna']),
  },
  mgh: multigolMarket('home'),
  mga: multigolMarket('away'),
  totals: {
    title: 'Under/Over, altre linee', picks: ['under', 'over'],
    // senza linea, o con quella principale, valgono le quote di /odds
    quotes: (o, line) => (line == null || line === o.totals?.line ? o.totals : o.extra?.totals.find((t) => t.line === line)),
    won: (p, h, a, line) => (h + a === line ? null : p === (h + a > line ? 'over' : 'under')),
    label: (p, line) => withLong(`${p === 'over' ? 'Over' : 'Under'} ${line}`, (s) => `${s} gol`),
  },
  spreads: {
    title: 'Handicap', picks: ['home', 'away'],
    quotes: (o, line) => o.extra?.spreads.find((s) => s.line === line),
    won: (p, h, a, line) => (h + line === a ? null : p === sign(h + line, a)),
    label: (p, line, H, A) => withLong(p === 'home' ? `${H} ${signed(line)}` : `${A} ${signed(-line)}`, (s) => `Handicap ${s}`),
  },
  score: {
    title: 'Risultato esatto', picks: null,
    quotes: (o) => o.extra?.score,
    won: (p, h, a) => p === `${h}-${a}`,
    label: (p, line, H, A) => [p, `Risultato esatto ${H} ${p.replace('-', '–')} ${A}`],
  },
};

/** Quota attuale di una scelta, o null se non è quotata. Per totals senza line: la linea principale. */
export function getOdds(match, market, pick, line) {
  return MARKETS[market].quotes(match.odds, line)?.[pick] ?? null;
}

/** sel = { market, pick, line }: si può ancora giocare quella scelta? */
export function canBet(match, sel, now) {
  return matchPhase(match, now) === 'upcoming' && getOdds(match, sel.market, sel.pick, sel.line) !== null;
}

// Risultati esatti: vittorie casa, pareggi, vittorie ospite; poi gol di chi vince, poi dell'altra squadra
const scoreRank = (result) => {
  const [h, a] = result.split('-').map(Number);
  return (h > a ? 0 : h === a ? 1 : 2) * 1e4 + Math.max(h, a) * 100 + Math.min(h, a);
};

/** Scommesse oltre le cinque caselle -> [{ market, title, options: [{ market, pick, line, odds }] }], solo gruppi non vuoti. */
export function moreMarkets(match) {
  const x = match.odds.extra;
  const lines = { totals: x?.totals ?? [], spreads: x?.spreads ?? [] };
  return ['dc', 'dnb', 'btts', 'mgh', 'mga', 'totals', 'spreads', 'score'].map((market) => {
    const { title, picks, team } = MARKETS[market];
    const options = (lines[market]?.map((t) => t.line) ?? [null]).flatMap((line) =>
      (picks ?? Object.keys(x?.score ?? {}).sort((a, b) => scoreRank(a) - scoreRank(b)))
        .map((pick) => ({ market, pick, line, odds: getOdds(match, market, pick, line) })));
    return { market, title: team ? `${title} ${match[team]}` : title, options: options.filter((o) => o.odds !== null) };
  }).filter((group) => group.options.length > 0);
}

/** input dal form: { playerName, market, pick, line (numero, facoltativa), stake (numero o stringa) }. */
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

  const { market, pick, line } = input;
  if (!Object.hasOwn(MARKETS, market)) return fail('Tipo di scommessa non valido.');
  if (!(MARKETS[market].picks?.includes(pick) ?? /^\d+-\d+$/.test(pick))) return fail('Scelta non valida per questo tipo di scommessa.');
  // anche una linea o un risultato che la partita non offre
  if (getOdds(match, market, pick, line) === null) return fail('Quota non disponibile per questa scelta: riprova più tardi.');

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
    line: { totals: input.line ?? match.odds.totals?.line, spreads: input.line }[input.market] ?? null,
    stake: Number(input.stake),
    odds: getOdds(match, input.market, input.pick, input.line),
    placedAt: existingBet ? existingBet.placedAt : nowIso,
    updatedAt: nowIso,
  };
}

/** -> { outcome: 'pending' | 'won' | 'lost' | 'void', profit }. match undefined = partita sparita. */
export function settleBet(bet, match) {
  if (match?.status === 'void') return { outcome: 'void', profit: 0 };
  // finita senza punteggio: data/matches.json corretto a mano male, si aspetta
  if (match?.status !== 'finished' || !match.score) return { outcome: 'pending', profit: 0 };
  // null: rimborso (linea intera centrata, pareggio con «pareggio rimborsato»)
  const won = MARKETS[bet.market].won(bet.pick, match.score.home, match.score.away, bet.line);
  if (won === null) return { outcome: 'void', profit: 0 };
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

// sel = { market, pick, line }: una giocata (vale la sua linea) o un'opzione. Under/Over senza linea:
// quella principale della partita. match: la partita, o {} se non è più in calendario.
function labels({ market, pick, line }, match) {
  return MARKETS[market].label(pick, line ?? match.odds?.totals?.line ?? 2.5,
    match.home || 'squadra di casa', match.away || 'squadra ospite');
}

/** "1", "X", "Over 2.5", "1X", "1 rimb.", "Gol", "MG Como 1-3", "Como −1", "2-1". */
export function pickLabel(sel, match) {
  return labels(sel, match)[0];
}

/** "Vittoria Como", "Over 2.5 gol", "Doppia chance 1X (Como o pareggio)", "Handicap Bologna +1"… */
export function pickLongLabel(sel, match) {
  return labels(sel, match)[1];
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
