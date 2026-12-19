// Carries out a JML plan: SCIM calls to the app, then Keycloak actions
// (welcome emails for joiners, sign-out for leavers).
import { CORE, ENT } from './plan.js';

function scimUserBody(want, managerId) {
  return {
    schemas: [CORE, ENT],
    externalId: want.externalId,
    userName: want.userName,
    name: { givenName: want.givenName, familyName: want.familyName, formatted: `${want.givenName} ${want.familyName}`.trim() },
    displayName: `${want.givenName} ${want.familyName}`.trim(),
    emails: want.email ? [{ value: want.email, type: 'work', primary: true }] : [],
    title: want.title || undefined,
    active: want.active,
    roles: want.roles.map((value) => ({ value, type: 'realm' })),
    [ENT]: { department: want.department || undefined, ...(managerId ? { manager: { value: managerId } } : {}) },
  };
}

function patchOps(changes, want, idOf) {
  const ops = [];
  for (const { field, to } of changes) {
    switch (field) {
      case 'active': ops.push({ op: 'replace', path: 'active', value: to }); break;
      case 'externalId': ops.push({ op: 'replace', path: 'externalId', value: to }); break;
      case 'userName': ops.push({ op: 'replace', path: 'userName', value: to }); break;
      case 'givenName': ops.push({ op: 'replace', path: 'name.givenName', value: to }); break;
      case 'familyName': ops.push({ op: 'replace', path: 'name.familyName', value: to }); break;
      case 'email': ops.push({ op: 'replace', path: 'emails', value: [{ value: to, type: 'work', primary: true }] }); break;
      case 'roles': ops.push({ op: 'replace', path: 'roles', value: to.map((value) => ({ value, type: 'realm' })) }); break;
      case 'title': ops.push(to ? { op: 'replace', path: 'title', value: to } : { op: 'remove', path: 'title' }); break;
      case 'department': ops.push(to ? { op: 'replace', path: `${ENT}:department`, value: to } : { op: 'remove', path: `${ENT}:department` }); break;
      case 'manager': {
        const id = to && idOf.get(to);
        ops.push(id ? { op: 'replace', path: `${ENT}:manager`, value: { value: id } } : { op: 'remove', path: `${ENT}:manager` });
        break;
      }
    }
  }
  if (changes.some((c) => c.field === 'givenName' || c.field === 'familyName')) {
    ops.push({ op: 'replace', path: 'displayName', value: `${want.givenName} ${want.familyName}`.trim() });
  }
  return ops;
}

export async function applyPlan(plan, { scim, keycloak, scimSnapshot, sendEmail = true, log = console.log }) {
  const idOf = new Map(scimSnapshot.users.map((u) => [u.userName, u.id])); // username -> SCIM id
  // Renamed users: their new name points at the same SCIM id.
  for (const u of plan.users) if (u.scimId && u.want) idOf.set(u.want.userName, u.scimId);
  const results = { ok: 0, failed: 0, emails: 0, logouts: 0 };
  const step = async (label, fn) => {
    try {
      await fn();
      results.ok++;
      log(`  ✓ ${label}`);
    } catch (err) {
      results.failed++;
      log(`  ✗ ${label}: ${err.message}`);
    }
  };

  // 1. Joiners. Create them all first, so managers who join on the same day
  //    exist before their reports point at them.
  const joiners = plan.users.filter((u) => u.event === 'joiner');
  for (const u of joiners) {
    await step(`joiner  ${u.username}: created in the app`, async () => {
      const created = await scim.create('Users', scimUserBody(u.want, idOf.get(u.want.manager)));
      idOf.set(u.username, created.id);
      u.scimId = created.id;
      u.managerSet = !u.want.manager || !!idOf.get(u.want.manager);
    });
  }
  for (const u of joiners.filter((x) => x.scimId && !x.managerSet && idOf.get(x.want.manager))) {
    await step(`joiner  ${u.username}: manager set to ${u.want.manager}`, () =>
      scim.patch('Users', u.scimId, [{ op: 'replace', path: `${ENT}:manager`, value: { value: idOf.get(u.want.manager) } }]));
  }

  // 2. Movers, leavers, rehires, updates, orphans.
  for (const u of plan.users.filter((x) => x.event !== 'joiner')) {
    if (u.purge) {
      await step(`orphan  ${u.username}: deleted from the app`, () => scim.remove('Users', u.scimId));
      continue;
    }
    const ops = patchOps(u.changes, u.want ?? {}, idOf);
    await step(`${u.event.padEnd(7)} ${u.username}: ${u.changes.map((c) => c.field).join(', ')}`, () => scim.patch('Users', u.scimId, ops));
  }

  // 3. Group membership.
  for (const g of plan.groups) {
    let gid = g.scimId;
    if (!gid) {
      await step(`group   ${g.name}: created`, async () => {
        gid = (await scim.create('Groups', { schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'], displayName: g.name, externalId: g.kcId })).id;
      });
      if (!gid) continue;
    }
    const ops = [];
    const add = g.add.map((n) => idOf.get(n)).filter(Boolean);
    if (add.length) ops.push({ op: 'add', path: 'members', value: add.map((value) => ({ value })) });
    for (const n of g.remove) if (idOf.get(n)) ops.push({ op: 'remove', path: `members[value eq "${idOf.get(n)}"]` });
    if (ops.length) {
      const what = [g.add.length && `+${g.add.join(' +')}`, g.remove.length && `-${g.remove.join(' -')}`].filter(Boolean).join(' ');
      await step(`group   ${g.name}: ${what}`, () => scim.patch('Groups', gid, ops));
    }
  }

  // 4. Keycloak side: welcome emails and leaver sign-outs.
  for (const u of joiners.filter((x) => x.welcome)) {
    if (!sendEmail) { log(`  - welcome email to ${u.username} skipped (--no-email)`); continue; }
    await step(`joiner  ${u.username}: welcome email sent to ${u.want.email}`, async () => { await keycloak.sendWelcome(u.kcId); results.emails++; });
  }
  for (const u of plan.users.filter((x) => x.event === 'leaver')) {
    await step(`leaver  ${u.username}: signed out of every Keycloak session`, async () => { await keycloak.logout(u.kcId); results.logouts++; });
  }

  return results;
}
