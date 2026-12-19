// SCIM filters and attribute paths (RFC 7644 sections 3.4.2.2 and 3.5.2).
//
//   userName eq "bob.martin"
//   emails[type eq "work" and value co "@gilbertobi.com"]
//   urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department eq "EPD"
//   members[value eq "2819c223-7f76-453a-919d-413861904646"]
import { badRequest } from './errors.js';

export const CORE_USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const CORE_GROUP = 'urn:ietf:params:scim:schemas:core:2.0:Group';
export const ENTERPRISE = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';

// Attributes compared case-sensitively (RFC 7643: caseExact = true).
const CASE_EXACT = new Set(['id', 'externalid', 'version', 'value']);

// --- Paths --------------------------------------------------------------------

// "urn:...:User:name.givenName" -> { schema, attr: "name", sub: "givenName" }
// "emails[type eq \"work\"].value" -> { attr: "emails", filter, sub: "value" }
export function parsePath(path) {
  if (typeof path !== 'string' || !path.trim()) throw badRequest('Empty path', 'invalidPath');
  let rest = path.trim();
  let schema = null;
  if (rest.toLowerCase().startsWith('urn:')) {
    // The attribute name follows the last ":" before any "[" or ".".
    const stop = rest.search(/[[]/);
    const head = stop === -1 ? rest : rest.slice(0, stop);
    const i = head.lastIndexOf(':');
    schema = rest.slice(0, i);
    rest = rest.slice(i + 1);
    if (schema.toLowerCase() === CORE_USER.toLowerCase() || schema.toLowerCase() === CORE_GROUP.toLowerCase()) schema = null;
  }
  const m = rest.match(/^([A-Za-z$][\w$-]*)(?:\[(.*)\])?(?:\.([A-Za-z$][\w$-]*))?$/s);
  if (!m) throw badRequest(`Invalid path: ${path}`, 'invalidPath');
  const [, attr, filterText, sub] = m;
  return { schema, attr, sub: sub || null, filter: filterText === undefined ? null : parseFilter(filterText) };
}

// Case-insensitive key lookup: SCIM attribute names are case-insensitive.
export function keyOf(obj, name) {
  if (!obj || typeof obj !== 'object') return name;
  const lower = name.toLowerCase();
  return Object.keys(obj).find((k) => k.toLowerCase() === lower) ?? name;
}

// All values at a path, flattening multi-valued attributes.
function valuesAt(resource, schema, attr, sub) {
  let base = resource;
  if (schema) base = resource?.[keyOf(resource, schema)];
  let v = base?.[keyOf(base, attr)];
  const list = v === undefined || v === null ? [] : Array.isArray(v) ? v : [v];
  if (!sub) return list;
  return list.map((x) => x?.[keyOf(x, sub)]).filter((x) => x !== undefined && x !== null);
}

// --- Filters ------------------------------------------------------------------

const OPS = new Set(['eq', 'ne', 'co', 'sw', 'ew', 'gt', 'ge', 'lt', 'le', 'pr']);

function tokenize(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) { i++; continue; }
    if ('()[]'.includes(c)) { tokens.push({ t: c }); i++; continue; }
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      if (j >= text.length) throw badRequest('Unterminated string in filter', 'invalidFilter');
      tokens.push({ t: 'value', v: JSON.parse(text.slice(i, j + 1)) });
      i = j + 1;
      continue;
    }
    const m = text.slice(i).match(/^[^\s()[\]"]+/);
    tokens.push({ t: 'word', v: m[0] });
    i += m[0].length;
  }
  return tokens;
}

export function parseFilter(text) {
  const tokens = tokenize(text);
  let pos = 0;
  const peek = () => tokens[pos];
  const isWord = (w) => peek()?.t === 'word' && peek().v.toLowerCase() === w;
  const expect = (t) => {
    if (peek()?.t !== t) throw badRequest(`Expected "${t}" in filter`, 'invalidFilter');
    pos++;
  };

  function orExpr() {
    let left = andExpr();
    while (isWord('or')) { pos++; const l = left, r = andExpr(); left = (x) => l(x) || r(x); }
    return left;
  }
  function andExpr() {
    let left = unary();
    while (isWord('and')) { pos++; const l = left, r = unary(); left = (x) => l(x) && r(x); }
    return left;
  }
  function unary() {
    if (isWord('not')) { pos++; expect('('); const f = orExpr(); expect(')'); return (x) => !f(x); }
    if (peek()?.t === '(') { pos++; const f = orExpr(); expect(')'); return f; }
    return attrExpr();
  }
  function attrExpr() {
    const tok = peek();
    if (tok?.t !== 'word') throw badRequest('Expected an attribute in filter', 'invalidFilter');
    pos++;
    if (peek()?.t === '[') {
      // valuePath: emails[type eq "work"]
      pos++;
      const inner = orExpr();
      expect(']');
      const { schema, attr } = parsePath(tok.v);
      return (x) => valuesAt(x, schema, attr, null).some((el) => inner(el));
    }
    const { schema, attr, sub } = parsePath(tok.v);
    const opTok = peek();
    if (opTok?.t !== 'word' || !OPS.has(opTok.v.toLowerCase())) throw badRequest('Expected an operator in filter', 'invalidFilter');
    pos++;
    const op = opTok.v.toLowerCase();
    if (op === 'pr') return (x) => valuesAt(x, schema, attr, sub).some((v) => v !== '' && !(Array.isArray(v) && !v.length));
    const vt = peek();
    if (!vt) throw badRequest('Expected a value in filter', 'invalidFilter');
    pos++;
    let want;
    if (vt.t === 'value') want = vt.v;
    else if (vt.t === 'word' && /^(true|false|null)$/i.test(vt.v)) want = JSON.parse(vt.v.toLowerCase());
    else if (vt.t === 'word' && !Number.isNaN(Number(vt.v))) want = Number(vt.v);
    else throw badRequest(`Invalid value in filter: ${vt.v}`, 'invalidFilter');
    const exact = CASE_EXACT.has((sub || attr).toLowerCase());
    return (x) => valuesAt(x, schema, attr, sub).some((v) => compare(op, v, want, exact));
  }

  const f = orExpr();
  if (pos !== tokens.length) throw badRequest('Unexpected text at the end of the filter', 'invalidFilter');
  return f;
}

function compare(op, actual, want, exact) {
  if (typeof actual === 'string' && typeof want === 'string' && !exact) {
    actual = actual.toLowerCase();
    want = want.toLowerCase();
  }
  switch (op) {
    case 'eq': return actual === want;
    case 'ne': return actual !== want;
    case 'co': return typeof actual === 'string' && actual.includes(want);
    case 'sw': return typeof actual === 'string' && actual.startsWith(want);
    case 'ew': return typeof actual === 'string' && actual.endsWith(want);
    case 'gt': return actual > want;
    case 'ge': return actual >= want;
    case 'lt': return actual < want;
    case 'le': return actual <= want;
    default: return false;
  }
}
