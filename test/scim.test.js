// SCIM 2.0 behaviour, including the shapes Okta and Entra ID send.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startApp, TOKEN, CORE, ENT, GROUP, PATCH, user } from './helpers.js';

let app;
before(async () => { app = await startApp(); });
after(() => app.close());

test('refuses calls without a valid token', async () => {
  const none = await fetch(`${app.url}/scim/v2/Users`);
  assert.equal(none.status, 401);
  assert.match(none.headers.get('www-authenticate'), /Bearer/);
  assert.equal((await app.call('GET', '/Users', undefined, 'wrong-token')).status, 401);
});

test('discovery endpoints', async () => {
  const spc = await app.call('GET', '/ServiceProviderConfig');
  assert.equal(spc.status, 200);
  assert.equal(spc.body.patch.supported, true);
  const rt = await app.call('GET', '/ResourceTypes');
  assert.deepEqual(rt.body.Resources.map((r) => r.id), ['User', 'Group']);
  const schemas = await app.call('GET', '/Schemas');
  assert.equal(schemas.body.totalResults, 3);
});

test('create, read, filter, conflict', async () => {
  const c = await app.call('POST', '/Users', user('alice.chen', { title: 'VP Engineering', [ENT]: { department: 'EPD' } }));
  assert.equal(c.status, 201);
  assert.ok(c.headers.get('location').endsWith(`/Users/${c.body.id}`));
  assert.equal(c.body.meta.version, 'W/"1"');

  const dup = await app.call('POST', '/Users', user('ALICE.CHEN'));
  assert.equal(dup.status, 409);
  assert.equal(dup.body.scimType, 'uniqueness');

  const f = await app.call('GET', `/Users?filter=${encodeURIComponent('userName eq "Alice.Chen"')}`);
  assert.equal(f.body.totalResults, 1);
  const f2 = await app.call('GET', `/Users?filter=${encodeURIComponent(`${ENT}:department eq "epd" and emails[type eq "work" and value co "alice"]`)}`);
  assert.equal(f2.body.totalResults, 1);
  const f3 = await app.call('GET', `/Users?filter=${encodeURIComponent('userName eq "nobody"')}`);
  assert.equal(f3.body.totalResults, 0);
  assert.deepEqual(f3.body.Resources, []);

  const bad = await app.call('GET', `/Users?filter=${encodeURIComponent('userName eq')}`);
  assert.equal(bad.status, 400);
  assert.equal(bad.body.scimType, 'invalidFilter');
});

test('paging', async () => {
  for (const n of ['p1', 'p2', 'p3']) await app.call('POST', '/Users', user(`page.${n}`));
  const page = await app.call('GET', `/Users?filter=${encodeURIComponent('userName sw "page."')}&startIndex=2&count=1`);
  assert.equal(page.body.totalResults, 3);
  assert.equal(page.body.itemsPerPage, 1);
  assert.equal(page.body.Resources[0].userName, 'page.p2');
});

test('PATCH: RFC paths, Okta and Entra ID shapes', async () => {
  const { body: u } = await app.call('POST', '/Users', user('bob.martin'));
  const { body: mgr } = await app.call('POST', '/Users', user('carol.nguyen'));

  // RFC style with filters and an extension path
  let r = await app.call('PATCH', `/Users/${u.id}`, { schemas: [PATCH], Operations: [
    { op: 'replace', path: 'emails[type eq "work"].value', value: 'bob@example.org' },
    { op: 'add', path: `${ENT}:department`, value: 'Sales' },
    { op: 'replace', path: 'name.givenName', value: 'Robert' },
  ] });
  assert.equal(r.status, 200);
  assert.equal(r.body.emails[0].value, 'bob@example.org');
  assert.equal(r.body[ENT].department, 'Sales');
  assert.equal(r.body.name.givenName, 'Robert');
  assert.equal(r.body.name.familyName, 'bob.martin');

  // Okta: replace with no path and a full object
  r = await app.call('PATCH', `/Users/${u.id}`, { schemas: [PATCH], Operations: [{ op: 'replace', value: { active: false } }] });
  assert.equal(r.body.active, false);

  // Entra ID: capital op, string boolean, dotted keys, manager as a string
  r = await app.call('PATCH', `/Users/${u.id}`, { schemas: [PATCH], Operations: [
    { op: 'Replace', path: 'active', value: 'True' },
    { op: 'Replace', value: { 'name.familyName': 'Martin', title: 'Account Executive' } },
    { op: 'Add', path: `${ENT}:manager`, value: mgr.id },
  ] });
  assert.equal(r.body.active, true);
  assert.equal(r.body.name.familyName, 'Martin');
  assert.equal(r.body.title, 'Account Executive');
  assert.deepEqual(r.body[ENT].manager, { value: mgr.id });

  r = await app.call('PATCH', `/Users/${u.id}`, { schemas: [PATCH], Operations: [{ op: 'remove', path: `${ENT}:manager` }] });
  assert.equal(r.body[ENT].manager, undefined);

  const ro = await app.call('PATCH', `/Users/${u.id}`, { schemas: [PATCH], Operations: [{ op: 'replace', path: 'id', value: 'x' }] });
  assert.equal(ro.status, 400);
  assert.equal(ro.body.scimType, 'mutability');

  const nt = await app.call('PATCH', `/Users/${u.id}`, { schemas: [PATCH], Operations: [{ op: 'replace', path: 'emails[type eq "home"].value', value: 'x' }] });
  assert.equal(nt.body.scimType, 'noTarget');
});

test('If-Match refuses a stale write', async () => {
  const { body: u } = await app.call('POST', '/Users', user('etag.test'));
  const ok = await app.call('PATCH', `/Users/${u.id}`, { schemas: [PATCH], Operations: [{ op: 'replace', path: 'title', value: 'A' }] }, TOKEN, { 'If-Match': 'W/"1"' });
  assert.equal(ok.status, 200);
  const stale = await app.call('PATCH', `/Users/${u.id}`, { schemas: [PATCH], Operations: [{ op: 'replace', path: 'title', value: 'B' }] }, TOKEN, { 'If-Match': 'W/"1"' });
  assert.equal(stale.status, 412);
});

test('groups: members add and remove, user.groups, Entra remove style', async () => {
  const { body: a } = await app.call('POST', '/Users', user('g.one'));
  const { body: b } = await app.call('POST', '/Users', user('g.two'));
  const g = await app.call('POST', '/Groups', { schemas: [GROUP], displayName: 'EPD', members: [{ value: a.id }] });
  assert.equal(g.status, 201);
  assert.equal(g.body.members.length, 1);

  let r = await app.call('PATCH', `/Groups/${g.body.id}`, { schemas: [PATCH], Operations: [{ op: 'add', path: 'members', value: [{ value: b.id }] }] });
  assert.equal(r.body.members.length, 2);
  const ub = await app.call('GET', `/Users/${b.id}`);
  assert.deepEqual(ub.body.groups.map((x) => x.display), ['EPD']);

  r = await app.call('PATCH', `/Groups/${g.body.id}`, { schemas: [PATCH], Operations: [{ op: 'remove', path: `members[value eq "${a.id}"]` }] });
  assert.deepEqual(r.body.members.map((m) => m.value), [b.id]);

  r = await app.call('PATCH', `/Groups/${g.body.id}`, { schemas: [PATCH], Operations: [{ op: 'Remove', path: 'members', value: [{ value: b.id }] }] });
  assert.deepEqual(r.body.members, []);

  const bad = await app.call('PATCH', `/Groups/${g.body.id}`, { schemas: [PATCH], Operations: [{ op: 'add', path: 'members', value: [{ value: 'no-such-user' }] }] });
  assert.equal(bad.status, 400);

  const ex = await app.call('GET', `/Groups?excludedAttributes=members&filter=${encodeURIComponent('displayName eq "epd"')}`);
  assert.equal(ex.body.totalResults, 1);
  assert.equal(ex.body.Resources[0].members, undefined);
});

test('delete removes the user and their memberships', async () => {
  const { body: u } = await app.call('POST', '/Users', user('to.delete'));
  const g = await app.call('POST', '/Groups', { schemas: [GROUP], displayName: 'Temp', members: [{ value: u.id }] });
  assert.equal((await app.call('DELETE', `/Users/${u.id}`)).status, 204);
  assert.equal((await app.call('GET', `/Users/${u.id}`)).status, 404);
  assert.deepEqual((await app.call('GET', `/Groups/${g.body.id}`)).body.members, []);
});

test('each client has its own tenant', async () => {
  await app.call('POST', '/Users', user('only.in.okta'));
  const entra = await app.call('GET', `/Users?filter=${encodeURIComponent('userName eq "only.in.okta"')}`, undefined, `${TOKEN}-entra`);
  assert.equal(entra.body.totalResults, 0);
});

test('every write is in the audit log', async () => {
  const log = app.store.auditLog('okta', 500);
  assert.ok(log.some((a) => a.action === 'update' && a.name === 'bob.martin' && /active: true → false/.test(a.detail)));
  assert.ok(log.some((a) => a.action === 'delete' && a.name === 'to.delete'));
});

test('directory page answers on localhost only', async () => {
  const local = await fetch(`${app.url.replace('127.0.0.1', 'localhost')}/`);
  assert.equal(local.status, 200);
  // fetch can't set Host, so use node:http (as the tunnel would send it).
  const status = await new Promise((resolve, reject) => {
    http.get(`${app.url}/`, { headers: { Host: 'scim.example.com' } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(status, 404);
});
