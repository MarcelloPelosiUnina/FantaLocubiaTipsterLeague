// Tipster League — nome, PIN, sessione e token d'invito.
// Non è sicurezza vera: serve solo a non giocare per sbaglio a nome di un altro.

import { slugify } from './logic.js';

const SESSION_KEY = 'tl.session';
const TOKEN_KEY = 'tl.token';
const NAME_MAX = 24;

/** Nome di 1–24 caratteri con almeno una lettera o cifra. -> { ok, name, id } | { ok:false, error } */
export function validateName(input) {
  const name = String(input ?? '').trim().replace(/\s+/g, ' ');
  if (!name) return { ok: false, error: 'Scrivi il tuo nome.' };
  if ([...name].length > NAME_MAX) {
    return { ok: false, error: `Il nome può avere al massimo ${NAME_MAX} caratteri.` };
  }
  const id = slugify(name);
  if (!id) return { ok: false, error: 'Il nome deve contenere almeno una lettera o un numero.' };
  return { ok: true, name, id };
}

/** PIN di 4 cifre casuali: lo sceglie il sito, così nessuno riusa quello del bancomat. */
export function newPin() {
  const [n] = crypto.getRandomValues(new Uint32Array(1));
  return String(n % 10000).padStart(4, '0');
}

/** hex(SHA-256(`${id}:${pin}`)) */
export async function hashPin(id, pin) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${id}:${pin}`));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Sessione salvata { playerId, playerName, pinHash }, oppure null. */
export function getSession(storage = globalThis.localStorage) {
  return JSON.parse(storage.getItem(SESSION_KEY) ?? 'null');
}

export function setSession({ playerId, playerName, pinHash }, storage = globalThis.localStorage) {
  storage.setItem(SESSION_KEY, JSON.stringify({ playerId, playerName, pinHash }));
}

/** «Esci»: il token d'invito resta, appartiene al dispositivo e non al giocatore. */
export function clearSession(storage = globalThis.localStorage) {
  storage.removeItem(SESSION_KEY);
}

/** Token d'invito salvato, oppure '' (sito in sola lettura). */
export function getToken(storage = globalThis.localStorage) {
  return storage.getItem(TOKEN_KEY) ?? '';
}

/**
 * Link d'invito (…/#invito=TOKEN): salva il token e lo toglie subito dall'indirizzo,
 * così non finisce nei preferiti o in uno screenshot. -> true se c'era un invito.
 */
export function acceptInvite(win = globalThis) {
  const found = /^#invito=(.+)$/.exec(win.location.hash);
  if (!found) return false;
  win.localStorage.setItem(TOKEN_KEY, decodeURIComponent(found[1]).trim());
  win.history.replaceState(null, '', win.location.pathname + win.location.search);
  return true;
}
