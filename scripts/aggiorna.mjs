// Tipster League — scarica quote e risultati da The Odds API e aggiorna data/matches.json.
// Lo esegue l'Action ogni 30 minuti; chiama l'API solo quando serve (whatToFetch), per non sprecare crediti.
// Variabili d'ambiente: ODDS_API_KEY, GITHUB_TOKEN, GITHUB_REPOSITORY.

import { pathToFileURL } from 'node:url';
import config from '../site/config.js';
import { mergeOdds, mergeScores, whatToFetch } from '../site/js/core/sync.js';
import { createGithubFiles, updateFile, MATCHES, LEAGUE, EMPTY } from '../site/js/core/store.js';

const DAY = 24 * 60 * 60 * 1000;
const isoSeconds = (ms) => new Date(ms).toISOString().slice(0, 19) + 'Z';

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

  /** -> array dell'API; [] se la chiave non va (401) o i crediti sono finiti (429); null per gli altri errori. */
  async function get(what, query) {
    try {
      const res = await fetch(`https://api.the-odds-api.com/v4/sports/${config.sport}/${what}?apiKey=${key}&${query}`);
      if (res.ok) {
        say(`/${what}: ok, crediti rimasti ${res.headers.get('x-requests-remaining')}`);
        return await res.json();
      }
      say(`/${what}: errore ${res.status} ${(await res.text()).slice(0, 300)}`);
      // 401 e 429 non si risolvono da soli: si segna l'orario lo stesso, per non riprovare ogni mezz'ora
      return res.status === 401 || res.status === 429 ? [] : null;
    } catch (e) {
      say(`/${what}: chiamata non riuscita (${e.message})`);
      return null;
    }
  }

  const until = isoSeconds(now + config.lookaheadDays * DAY);
  const odds = want.odds
    ? await get('odds', `regions=${config.regions}&markets=h2h,totals&oddsFormat=decimal&dateFormat=iso&commenceTimeTo=${until}`)
    : null;
  const scores = want.scores ? await get('scores', 'daysFrom=3&dateFormat=iso') : null;
  if (!odds && !scores && current.data) return say('Niente da aggiornare.');

  const done = [odds && 'quote', scores && 'risultati'].filter(Boolean);
  const message = done.length ? `Aggiornamento: ${done.join(' e ')}` : 'Creato data/matches.json';
  let changed;
  // Su conflitto (un admin ha appena scritto) si rifonde sul file riletto, senza richiamare l'API
  must(await updateFile(files, MATCHES, (file) => {
    changed = false;
    if (odds) {
      const merged = mergeOdds(file.matches, odds, now, config);
      [file.matches, file.oddsFetchedAt, changed] = [merged.matches, isoSeconds(now), merged.changed];
    }
    if (scores) {
      const merged = mergeScores(file.matches, scores);
      [file.matches, file.scoresFetchedAt, changed] = [merged.matches, isoSeconds(now), changed || merged.changed];
    }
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
