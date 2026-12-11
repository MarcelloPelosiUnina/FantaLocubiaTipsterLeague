// Tipster League — scarica quote, risultati e altri mercati da The Odds API e aggiorna data/matches.json.
// Lo esegue l'Action ogni 30 minuti; chiama l'API solo quando serve (whatToFetch), per non sprecare crediti.
// Variabili d'ambiente: ODDS_API_KEY, GITHUB_TOKEN, GITHUB_REPOSITORY.

import { pathToFileURL } from 'node:url';
import config from '../site/config.js';
import { mergeOdds, mergeScores, mergeExtra, whatToFetch } from '../site/js/core/sync.js';
import { createGithubFiles, updateFile, MATCHES, LEAGUE, EMPTY } from '../site/js/core/store.js';

const DAY = 24 * 60 * 60 * 1000;
const isoSeconds = (ms) => new Date(ms).toISOString().slice(0, 19) + 'Z';
const STOP = [401, 429]; // chiave non valida o crediti finiti: non si risolvono da soli

/** Un giro di aggiornamento. Le dipendenze si possono sostituire nei test. */
export async function aggiorna({ fetch = globalThis.fetch, now = Date.now(), env = process.env, log = console.log } = {}) {
  const key = env.ODDS_API_KEY ?? '';
  // La chiave sta nell'indirizzo delle chiamate: non deve mai finire nei log
  const say = (text) => log(key ? text.replaceAll(key, '***') : text);
  const files = createGithubFiles({ repo: env.GITHUB_REPOSITORY, branch: config.branch, token: env.GITHUB_TOKEN, fetch });
  const must = (res) => {
    if (!res.ok) throw new Error(`GitHub ha risposto con un errore: ${res.error}`);
    return res;
  };

  if (must(await files.read(LEAGUE)).data === null) {
    must(await files.write(LEAGUE, EMPTY[LEAGUE], null, 'Creato data/league.json'));
    say('Creato data/league.json');
  }
  const current = must(await files.read(MATCHES));
  const want = whatToFetch(current.data ?? EMPTY[MATCHES], now, config);

  let credits; // dall'header dell'ultima risposta dell'API
  /** -> { status, data }; status 0 se la chiamata non è riuscita. */
  async function get(what, query) {
    try {
      const res = await fetch(`https://api.the-odds-api.com/v4/sports/${config.sport}/${what}?apiKey=${key}&${query}`);
      const left = res.headers.get('x-requests-remaining');
      if (Number.parseFloat(left) >= 0) credits = Number(left);
      if (res.ok) {
        say(`/${what}: ok, crediti rimasti ${left}`);
        return { status: res.status, data: await res.json() };
      }
      say(`/${what}: errore ${res.status} ${(await res.text()).slice(0, 300)}`);
      return { status: res.status };
    } catch (e) {
      say(`/${what}: chiamata non riuscita (${e.message})`);
      return { status: 0 };
    }
  }
  // /odds e /scores -> elenco dell'API; [] con 401/429 (si segna l'orario lo stesso, per non riprovare
  // ogni mezz'ora); null con gli altri errori
  const list = async (what, query) => {
    const res = await get(what, query);
    return res.data ?? (STOP.includes(res.status) ? [] : null);
  };

  const until = isoSeconds(now + config.lookaheadDays * DAY);
  const odds = want.odds
    ? await list('odds', `regions=${config.regions}&markets=h2h,totals&oddsFormat=decimal&dateFormat=iso&commenceTimeTo=${until}`)
    : null;
  const scores = want.scores ? await list('scores', 'daysFrom=3&dateFormat=iso') : null;
  // Altri mercati, una partita alla volta: [id, evento | null se l'API non lo trova più].
  // Rete giù o errore del server: quella partita si riprova al giro dopo.
  const extras = [];
  for (const id of want.extras) {
    const res = await get(`events/${id}/odds`,
      `regions=${config.regions}&markets=${config.extraMarkets.join(',')}&oddsFormat=decimal&dateFormat=iso`);
    if (STOP.includes(res.status)) break;
    if (res.data || res.status === 404 || res.status === 422) extras.push([id, res.data ?? null]);
  }
  if (!odds && !scores && !extras.length && current.data) return say('Niente da aggiornare.');

  const done = [odds && 'quote', scores && 'risultati', extras.length && 'altri mercati'].filter(Boolean);
  const message = done.length ? `Aggiornamento: ${new Intl.ListFormat('it').format(done)}` : 'Creato data/matches.json';
  let changed;
  // Su conflitto (un admin ha appena scritto) si rifonde sul file riletto, senza richiamare l'API
  must(await updateFile(files, MATCHES, (file) => {
    changed = false;
    const merge = (res) => ([file.matches, changed] = [res.matches, changed || res.changed]);
    if (odds) {
      merge(mergeOdds(file.matches, odds, now, config));
      file.oddsFetchedAt = isoSeconds(now);
    }
    if (scores) {
      merge(mergeScores(file.matches, scores));
      file.scoresFetchedAt = isoSeconds(now);
    }
    for (const [id, event] of extras) merge(mergeExtra(file.matches, id, event, now, config));
    if (credits !== undefined) file.creditsRemaining = credits;
  }, message));
  say(`${message} (${changed ? 'partite nuove o cambiate' : 'nessuna partita cambiata'}).`);
}

// Eseguito direttamente (node scripts/aggiorna.mjs), non importato dai test
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  aggiorna().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
