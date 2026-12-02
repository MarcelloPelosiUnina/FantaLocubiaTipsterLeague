// Piccoli strumenti DOM: costruzione di nodi (h / s) e "morph" che aggiorna il DOM esistente
// invece di ricrearlo, così un aggiornamento dei dati non fa perdere focus, testo digitato o scroll.
// Tutto il testo passa da createTextNode: i dati (nomi, squadre, errori) non finiscono mai in innerHTML.

const SVG_NS = 'http://www.w3.org/2000/svg';

// null, undefined, false e true non producono nulla: si può scrivere `cond && h(...)`
function append(el, child) {
  if (child == null || typeof child === 'boolean') return;
  if (Array.isArray(child)) for (const c of child) append(el, c);
  else el.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
}

function create(el, props, children) {
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'key') el.setAttribute('data-key', v);
    else if (k === 'class') el.setAttribute('class', Array.isArray(v) ? v.filter(Boolean).join(' ') : v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}

/** Crea un elemento HTML. `props` sono attributi, `key` diventa data-key (per morph). */
export const h = (tag, props, ...children) => create(document.createElement(tag), props, children);

/** Come h() ma per elementi SVG. */
export const s = (tag, props, ...children) => create(document.createElementNS(SVG_NS, tag), props, children);

const keyOf = (n) => (n.nodeType === 1 ? n.getAttribute('data-key') : null);
const sameType = (a, b) => a.nodeType === b.nodeType && a.nodeName === b.nodeName && a.namespaceURI === b.namespaceURI;

function patchNode(o, n) {
  if (o.nodeType !== 1) {
    if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue;
    return;
  }
  for (const { name } of [...o.attributes]) if (!n.hasAttribute(name)) o.removeAttribute(name);
  for (const { name, value } of [...n.attributes]) if (o.getAttribute(name) !== value) o.setAttribute(name, value);
  // Il valore di un campo lo decide l'utente; quello "controllato" (la select della classifica)
  // segue lo stato, ma non mentre ha il focus. Si legge prima che morphChildren sposti le option.
  const controlled = o.hasAttribute('data-controlled') && o !== document.activeElement;
  const value = controlled ? n.querySelector('option[selected]')?.value : undefined;
  morphChildren(o, n);
  if (value !== undefined) o.value = value;
}

/** Aggiorna i figli di `oldParent` perché corrispondano a quelli di `newParent`. */
function morphChildren(oldParent, newParent) {
  const oldNodes = [...oldParent.childNodes];
  const keyed = new Map();
  const unkeyed = [];
  for (const n of oldNodes) {
    const k = keyOf(n);
    if (k != null && !keyed.has(k)) keyed.set(k, n);
    else unkeyed.push(n);
  }
  let ui = 0;
  const result = [...newParent.childNodes].map((nn) => {
    const k = keyOf(nn);
    let match = null;
    if (k != null) {
      const o = keyed.get(k);
      if (o && sameType(o, nn)) {
        match = o;
        keyed.delete(k);
      }
    } else if (ui < unkeyed.length && sameType(unkeyed[ui], nn)) {
      match = unkeyed[ui++];
    }
    if (!match) return nn;
    patchNode(match, nn);
    return match;
  });
  const keep = new Set(result);
  for (const n of oldNodes) if (!keep.has(n)) n.remove();
  result.forEach((n, i) => {
    if (oldParent.childNodes[i] !== n) oldParent.insertBefore(n, oldParent.childNodes[i] ?? null);
  });
}

/** Sostituisce il contenuto di `container` con `content` (nodo o array) preservando ciò che si può. */
export function morph(container, content) {
  const tmp = document.createElement(container.tagName);
  append(tmp, content);
  morphChildren(container, tmp);
}
