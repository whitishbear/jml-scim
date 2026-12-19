// /Groups (RFC 7644 section 3). Members are users of the same tenant.
import { Router } from 'express';
import { badRequest, conflict, notFound } from './errors.js';
import { CORE_GROUP, keyOf } from './filter.js';
import { applyPatch } from './patch.js';
import { send, meta, checkIfMatch, listResponse, project, clean, etagOf } from './common.js';

export function groupsRouter(store, base) {
  const r = Router();

  const toScim = (tenant, rec, req, names) => {
    const members = store.membersOf(tenant, rec.id).map((uid) => ({
      value: uid,
      display: names.get(uid),
      $ref: `${base(req)}/Users/${uid}`,
      type: 'User',
    }));
    return { ...rec.data, schemas: [CORE_GROUP], id: rec.id, members, meta: meta('Group', rec, base(req)) };
  };
  const userNames = (tenant) => new Map(store.list(tenant, 'User').map((u) => [u.id, u.name]));

  const load = (req) => {
    const rec = store.get(req.tenant, 'Group', req.params.id);
    if (!rec) throw notFound(`Group ${req.params.id}`);
    return rec;
  };

  // Splits a client body into stored data and a member id list.
  const split = (req, body) => {
    const data = { ...body };
    const mk = keyOf(data, 'members');
    const members = data[mk];
    delete data[mk];
    delete data.schemas;
    const dk = keyOf(data, 'displayName');
    if (typeof data[dk] !== 'string' || !data[dk].trim()) throw badRequest('displayName is required');
    if (dk !== 'displayName') { data.displayName = data[dk]; delete data[dk]; }
    let ids = null;
    if (members !== undefined) {
      if (!Array.isArray(members)) throw badRequest('members must be a list');
      ids = members.map((m) => (typeof m === 'object' ? m?.value : m));
      for (const id of ids) {
        if (typeof id !== 'string' || !store.get(req.tenant, 'User', id)) throw badRequest(`members: no user with id ${id}`, 'invalidValue');
      }
    }
    return { data, ids };
  };

  // Sets members to exactly ids, and logs who joined and left.
  const setMembers = (req, groupId, ids) => {
    const before = new Set(store.membersOf(req.tenant, groupId));
    const after = new Set(ids);
    const names = userNames(req.tenant);
    const added = [...after].filter((x) => !before.has(x));
    const removed = [...before].filter((x) => !after.has(x));
    added.forEach((uid) => store.addMember(req.tenant, groupId, uid));
    removed.forEach((uid) => store.removeMember(req.tenant, groupId, uid));
    const detail = [
      added.length ? `added ${added.map((x) => names.get(x)).join(', ')}` : '',
      removed.length ? `removed ${removed.map((x) => names.get(x)).join(', ')}` : '',
    ].filter(Boolean).join('; ');
    return detail;
  };

  r.get('/', (req, res) => {
    const names = userNames(req.tenant);
    const all = store.list(req.tenant, 'Group').map((rec) => toScim(req.tenant, rec, req, names));
    send(res, 200, listResponse(req, all));
  });

  r.get('/:id', (req, res) => {
    const rec = load(req);
    send(res, 200, project(req, toScim(req.tenant, rec, req, userNames(req.tenant))), etagOf(rec.version));
  });

  r.post('/', (req, res) => {
    const { data, ids } = split(req, clean(req.body, CORE_GROUP));
    const id = store.transaction(() => {
      if (store.idByName(req.tenant, 'Group', data.displayName)) throw conflict(`Group ${data.displayName} already exists`);
      const newId = store.insert(req.tenant, 'Group', data.displayName, data);
      const detail = ids ? setMembers(req, newId, ids) : '';
      store.audit(req.tenant, req.actor, 'create', 'Group', newId, data.displayName, detail);
      return newId;
    });
    const rec = store.get(req.tenant, 'Group', id);
    res.location(`${base(req)}/Groups/${id}`);
    send(res, 201, toScim(req.tenant, rec, req, userNames(req.tenant)), etagOf(rec.version));
  });

  const write = (req, mutate) => store.transaction(() => {
    const cur = load(req);
    checkIfMatch(req, cur);
    const { data, ids } = mutate(cur);
    const taken = store.idByName(req.tenant, 'Group', data.displayName);
    if (taken && taken !== cur.id) throw conflict(`Group ${data.displayName} already exists`);
    store.update(req.tenant, 'Group', cur.id, data.displayName, data);
    const parts = [];
    if (cur.data.displayName !== data.displayName) parts.push(`renamed from ${cur.data.displayName}`);
    if (ids) parts.push(setMembers(req, cur.id, ids));
    store.audit(req.tenant, req.actor, 'update', 'Group', cur.id, data.displayName, parts.filter(Boolean).join('; ') || 'no visible change');
    return store.get(req.tenant, 'Group', cur.id);
  });

  r.put('/:id', (req, res) => {
    const rec = write(req, () => {
      const out = split(req, clean(req.body, CORE_GROUP));
      return { data: out.data, ids: out.ids ?? [] }; // PUT replaces: no members means none
    });
    send(res, 200, toScim(req.tenant, rec, req, userNames(req.tenant)), etagOf(rec.version));
  });

  r.patch('/:id', (req, res) => {
    const rec = write(req, (cur) => {
      // Patch a full copy, members included, then split it again.
      const full = { ...structuredClone(cur.data), members: store.membersOf(req.tenant, cur.id).map((value) => ({ value })) };
      applyPatch(full, req.body);
      return split(req, { ...full, members: full.members ?? [] });
    });
    send(res, 200, toScim(req.tenant, rec, req, userNames(req.tenant)), etagOf(rec.version));
  });

  r.delete('/:id', (req, res) => {
    store.transaction(() => {
      const cur = load(req);
      checkIfMatch(req, cur);
      store.delete(req.tenant, 'Group', cur.id);
      store.audit(req.tenant, req.actor, 'delete', 'Group', cur.id, cur.name);
    });
    res.status(204).end();
  });

  return r;
}
