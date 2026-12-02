import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { validateName, newPin, hashPin, getSession, setSession, clearSession, getToken, acceptInvite } from '../site/js/core/auth.js';
import { fakeStorage } from './fakes.js';

test('validateName: spazi normalizzati, id = slug, limiti', () => {
  assert.deepEqual(validateName('  Niccolò   Rossi '), { ok: true, name: 'Niccolò Rossi', id: 'niccolo-rossi' });
  assert.equal(validateName('à'.repeat(24)).ok, true);
  assert.match(validateName('a'.repeat(25)).error, /24 caratteri/);
  assert.match(validateName('   ').error, /Scrivi il tuo nome/);
  assert.match(validateName('!!!').error, /lettera o un numero/);
});

test('newPin: sempre 4 cifre', () => {
  for (let i = 0; i < 500; i++) assert.match(newPin(), /^\d{4}$/);
});

test('hashPin = hex(SHA-256(id:pin))', async () => {
  assert.equal(await hashPin('mario', '0042'), createHash('sha256').update('mario:0042').digest('hex'));
});

test('sessione in tl.session; «Esci» non toglie il token', () => {
  const storage = fakeStorage();
  assert.equal(getSession(storage), null);
  const session = { playerId: 'mario', playerName: 'Mario', pinHash: 'ab' };
  setSession({ ...session, pin: '1234' }, storage);
  assert.deepEqual(JSON.parse(storage.map.get('tl.session')), session);
  assert.deepEqual(getSession(storage), session);
  storage.setItem('tl.token', 'tok');
  clearSession(storage);
  assert.equal(getSession(storage), null);
  assert.equal(getToken(storage), 'tok');
});

test('acceptInvite: salva il token in tl.token e lo toglie dall\'indirizzo', () => {
  const storage = fakeStorage();
  const replaced = [];
  const win = (hash) => ({
    location: { hash, pathname: '/tipster/', search: '?demo=1' },
    history: { replaceState: (...args) => replaced.push(args) },
    localStorage: storage,
  });
  assert.equal(getToken(storage), '');
  assert.equal(acceptInvite(win('#/classifica')), false);
  assert.deepEqual(replaced, []);
  assert.equal(acceptInvite(win('#invito=github_pat_11AB_cd')), true);
  assert.equal(storage.map.get('tl.token'), 'github_pat_11AB_cd');
  assert.deepEqual(replaced, [[null, '', '/tipster/?demo=1']]);
});
