// Strumenti comuni ai test: storage in memoria e un finto GitHub (API Contents) in memoria.
import { Buffer } from 'node:buffer';

export function fakeStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

const reply = (status, body) => new Response(JSON.stringify(body), { status });

/** gh.files[path] = { text, sha }; gh.time = orario dei commit; gh.calls = richieste ricevute. */
export function fakeGithub() {
  let n = 0;
  const gh = { files: {}, calls: [], time: '2026-12-01T12:00:00Z' };
  gh.set = (path, data) => (gh.files[path] = { text: JSON.stringify(data), sha: `sha${++n}` });
  gh.data = (path) => JSON.parse(gh.files[path].text);
  gh.puts = () => gh.calls.filter((c) => c.method === 'PUT').map((c) => JSON.parse(c.body));
  gh.fetch = async (url, init) => {
    gh.calls.push({ url, ...init });
    const path = new URL(url).pathname.replace(/^\/repos\/[^/]+\/[^/]+\/contents\//, '');
    const file = gh.files[path];
    if (init.method === 'GET') {
      if (!file) return reply(404, { message: 'Not Found' });
      // Come GitHub: base64 spezzato su più righe
      const content = Buffer.from(file.text).toString('base64').replace(/.{60}/g, '$&\n');
      return reply(200, { content, encoding: 'base64', sha: file.sha });
    }
    const body = JSON.parse(init.body);
    if (body.sha !== file?.sha) return reply(409, { message: 'conflict' });
    gh.files[path] = { text: Buffer.from(body.content, 'base64').toString('utf8'), sha: `sha${++n}` };
    return reply(file ? 200 : 201, { content: { sha: gh.files[path].sha }, commit: { committer: { date: gh.time } } });
  };
  return gh;
}
