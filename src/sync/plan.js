// The JML plan: compare Keycloak (the source, fed by HR through Terraform) with
// the SCIM app (the target), and name each difference as a lifecycle event.
//
//   joiner  enabled in Keycloak, not in the app yet       -> create, welcome email
//   mover   department, title, manager or roles changed   -> patch, move groups
//   leaver  disabled in Keycloak, still active in the app -> deactivate, drop groups,
//                                                            sign out of Keycloak
//   rehire  enabled again after leaving                   -> reactivate
//   update  name or email changed                         -> patch
//   orphan  in the app, gone from Keycloak                -> deactivate (or delete with --purge)
//
// Pure functions: no network. apply.js carries the plan out.

export const CORE = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const ENT = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';

// What the app should hold for one Keycloak user (manager as a username).
export function desiredUser(kc) {
  return {
    externalId: kc.id,
    userName: kc.username,
    givenName: kc.firstName,
    familyName: kc.lastName,
    email: kc.email,
    active: kc.enabled,
    title: kc.title,
    department: kc.department,
    manager: kc.manager,
    roles: kc.enabled ? kc.roles : [],
  };
}

// The same fields, read from a SCIM user.
export function currentUser(s, usernameOf) {
  const e = s[ENT] || {};
  return {
    externalId: s.externalId ?? '',
    userName: s.userName,
    givenName: s.name?.givenName ?? '',
    familyName: s.name?.familyName ?? '',
    email: (s.emails || []).find((x) => x.primary)?.value ?? s.emails?.[0]?.value ?? '',
    active: s.active !== false,
    title: s.title ?? '',
    department: e.department ?? '',
    manager: e.manager?.value ? (usernameOf.get(e.manager.value) ?? '') : '',
    roles: (s.roles || []).map((r) => r.value).sort(),
  };
}

const FIELDS = ['externalId', 'userName', 'givenName', 'familyName', 'email', 'active', 'title', 'department', 'manager', 'roles'];
const MOVER_FIELDS = new Set(['title', 'department', 'manager', 'roles']);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function buildPlan(kc, scim, { purge = false } = {}) {
  const usernameOf = new Map(scim.users.map((u) => [u.id, u.userName]));
  const byExt = new Map(scim.users.filter((u) => u.externalId).map((u) => [u.externalId, u]));
  const byName = new Map(scim.users.map((u) => [u.userName.toLowerCase(), u]));
  const matched = new Set();
  const users = [];

  for (const k of kc.users) {
    const s = byExt.get(k.id) ?? byName.get(k.username.toLowerCase());
    const want = desiredUser(k);
    if (!s) {
      if (k.enabled) users.push({ event: 'joiner', username: k.username, kcId: k.id, scimId: null, want, changes: [] });
      continue;
    }
    matched.add(s.id);
    const have = currentUser(s, usernameOf);
    const changes = FIELDS.filter((f) => !same(have[f], want[f])).map((f) => ({ field: f, from: have[f], to: want[f] }));
    if (!changes.length) continue;
    let event = 'update';
    if (have.active && !want.active) event = 'leaver';
    else if (!have.active && want.active) event = 'rehire';
    else if (changes.some((c) => MOVER_FIELDS.has(c.field))) event = 'mover';
    users.push({ event, username: k.username, kcId: k.id, scimId: s.id, want, changes });
  }

  for (const s of scim.users) {
    if (matched.has(s.id)) continue;
    if (purge) users.push({ event: 'orphan', username: s.userName, kcId: null, scimId: s.id, purge: true, changes: [] });
    else if (s.active !== false) {
      users.push({ event: 'orphan', username: s.userName, kcId: null, scimId: s.id, changes: [{ field: 'active', from: true, to: false }, { field: 'roles', from: (s.roles || []).map((r) => r.value), to: [] }] });
    }
  }

  const ORDER = ['joiner', 'rehire', 'mover', 'update', 'leaver', 'orphan'];
  users.sort((a, b) => ORDER.indexOf(a.event) - ORDER.indexOf(b.event) || a.username.localeCompare(b.username));

  // Groups: one per Keycloak group; members are its enabled users.
  const gone = new Set(users.filter((u) => u.event === 'orphan').map((u) => u.username));
  const groups = [];
  const sgByExt = new Map(scim.groups.filter((g) => g.externalId).map((g) => [g.externalId, g]));
  const sgByName = new Map(scim.groups.map((g) => [g.displayName.toLowerCase(), g]));
  for (const g of kc.groups) {
    const sg = sgByExt.get(g.id) ?? sgByName.get(g.name.toLowerCase());
    const want = new Set(kc.users.filter((u) => u.enabled && u.groups.includes(g.name)).map((u) => u.username));
    const have = new Set((sg?.members || []).map((m) => usernameOf.get(m.value)).filter(Boolean));
    const add = [...want].filter((u) => !have.has(u)).sort();
    const remove = [...have].filter((u) => !want.has(u) || gone.has(u)).sort();
    if (!sg || add.length || remove.length) groups.push({ name: g.name, kcId: g.id, scimId: sg?.id ?? null, add, remove });
  }

  return { users, groups };
}

// One line per change, for the terminal.
export function describeChange({ field, from, to }) {
  const fmt = (v) => (Array.isArray(v) ? (v.length ? v.join(', ') : '∅') : v === '' || v === null || v === undefined ? '∅' : String(v));
  if (field === 'active') return to ? 'reactivate' : 'deactivate';
  return `${field}: ${fmt(from)} → ${fmt(to)}`;
}
