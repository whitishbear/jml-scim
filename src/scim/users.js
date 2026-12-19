// /Users (RFC 7644 section 3): create, read, list, replace, patch, delete.
import { Router } from 'express';
import { badRequest, conflict, notFound } from './errors.js';
import { CORE_USER, ENTERPRISE, keyOf } from './filter.js';
import { applyPatch } from './patch.js';
import { send, meta, checkIfMatch, listResponse, project, clean, etagOf } from './common.js';

export function usersRouter(store, base) {
  const r = Router();

  const toScim = (tenant, rec, req) => {
    const groups = store.groupsOf(tenant, rec.id).map((g) => ({ value: g.id, display: g.name, $ref: `${base(req)}/Groups/${g.id}`, type: 'direct' }));
    const out = { ...rec.data, id: rec.id };
    out.schemas = [CORE_USER, ...(out[ENTERPRISE] ? [ENTERPRISE] : [])];
    if (groups.length) out.groups = groups;
    out.meta = meta('User', rec, base(req));
    return out;
  };

  const load = (req) => {
    const rec = store.get(req.tenant, 'User', req.params.id);
    if (!rec) throw notFound(`User ${req.params.id}`);
    return rec;
  };

  // Shared checks for POST and PUT bodies.
  const validate = (data) => {
    const un = data[keyOf(data, 'userName')];
    if (typeof un !== 'string' || !un.trim()) throw badRequest('userName is required');
    if (keyOf(data, 'userName') !== 'userName') { data.userName = un; delete data[keyOf(data, 'userName')]; }
    const ak = keyOf(data, 'active');
    if (typeof data[ak] === 'string') data[ak] = /^true$/i.test(data[ak]);
    if (data[ak] === undefined) data.active = true;
    const ent = data[ENTERPRISE];
    if (ent && typeof ent.manager === 'string') ent.manager = { value: ent.manager };
    return data;
  };

  const save = (req, rec, data) => {
    const taken = store.idByName(req.tenant, 'User', data.userName);
    if (taken && taken !== rec.id) throw conflict(`userName ${data.userName} is already taken`);
    store.update(req.tenant, 'User', rec.id, data.userName, data);
    const nameOf = (id) => (id ? store.get(req.tenant, 'User', id)?.name ?? id : id);
    const detail = describe(rec.data, data, nameOf);
    store.audit(req.tenant, req.actor, 'update', 'User', rec.id, data.userName, detail);
  };

  r.get('/', (req, res) => {
    const all = store.list(req.tenant, 'User').map((rec) => toScim(req.tenant, rec, req));
    send(res, 200, listResponse(req, all));
  });

  r.get('/:id', (req, res) => {
    const rec = load(req);
    send(res, 200, project(req, toScim(req.tenant, rec, req)), etagOf(rec.version));
  });

  r.post('/', (req, res) => {
    const data = validate(clean(req.body, CORE_USER));
    const id = store.transaction(() => {
      if (store.idByName(req.tenant, 'User', data.userName)) throw conflict(`userName ${data.userName} is already taken`);
      const newId = store.insert(req.tenant, 'User', data.userName, data);
      store.audit(req.tenant, req.actor, 'create', 'User', newId, data.userName, summary(data));
      return newId;
    });
    const rec = store.get(req.tenant, 'User', id);
    res.location(`${base(req)}/Users/${id}`);
    send(res, 201, toScim(req.tenant, rec, req), etagOf(rec.version));
  });

  r.put('/:id', (req, res) => {
    const rec = store.transaction(() => {
      const cur = load(req);
      checkIfMatch(req, cur);
      const data = validate(clean(req.body, CORE_USER));
      save(req, cur, data);
      return store.get(req.tenant, 'User', cur.id);
    });
    send(res, 200, toScim(req.tenant, rec, req), etagOf(rec.version));
  });

  r.patch('/:id', (req, res) => {
    const rec = store.transaction(() => {
      const cur = load(req);
      checkIfMatch(req, cur);
      const data = structuredClone(cur.data);
      applyPatch(data, req.body);
      validate(data);
      save(req, cur, data);
      return store.get(req.tenant, 'User', cur.id);
    });
    // RFC 7644 allows 204 too; Okta and Entra both accept 200 with the resource.
    send(res, 200, toScim(req.tenant, rec, req), etagOf(rec.version));
  });

  r.delete('/:id', (req, res) => {
    store.transaction(() => {
      const cur = load(req);
      checkIfMatch(req, cur);
      store.delete(req.tenant, 'User', cur.id);
      store.audit(req.tenant, req.actor, 'delete', 'User', cur.id, cur.name);
    });
    res.status(204).end();
  });

  return r;
}

// Short text for the audit log.
function summary(d) {
  const e = d[ENTERPRISE] || {};
  return [d.title, e.department, d.active === false ? 'inactive' : null].filter(Boolean).join(', ');
}

const WATCH = [
  ['active', (d) => d.active],
  ['title', (d) => d.title],
  ['department', (d) => d[ENTERPRISE]?.department],
  ['manager', (d) => d[ENTERPRISE]?.manager?.value],
  ['roles', (d) => (d.roles || []).map((x) => x.value).sort().join(';')],
  ['name', (d) => d.displayName || [d.name?.givenName, d.name?.familyName].join(' ')],
  ['email', (d) => (d.emails || []).map((x) => x.value).join(';')],
];

function describe(before, after, nameOf) {
  const parts = [];
  for (const [label, get] of WATCH) {
    let a = get(before), b = get(after);
    if (label === 'manager') { a = nameOf(a); b = nameOf(b); }
    if (JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) parts.push(`${label}: ${fmt(a)} → ${fmt(b)}`);
  }
  return parts.join('; ') || 'no visible change';
}

const fmt = (v) => (v === undefined || v === null || v === '' ? '∅' : String(v));
