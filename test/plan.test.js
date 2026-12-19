// The JML plan: each HR change becomes the right lifecycle event.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, ENT } from '../src/sync/plan.js';

const kcUser = (username, extra = {}) => ({
  id: `kc-${username}`, username, firstName: 'F', lastName: 'L', email: `${username}@x.test`, enabled: true,
  requiredActions: [], department: 'EPD', title: 'Engineer', manager: '', groups: ['EPD'], roles: ['employee'], ...extra,
});
const scimUser = (username, extra = {}, ent = {}) => ({
  id: `s-${username}`, externalId: `kc-${username}`, userName: username, active: true,
  name: { givenName: 'F', familyName: 'L' }, emails: [{ value: `${username}@x.test`, primary: true }],
  title: 'Engineer', roles: [{ value: 'employee' }], [ENT]: { department: 'EPD', ...ent }, ...extra,
});
const groups = [{ id: 'g-epd', name: 'EPD' }, { id: 'g-sales', name: 'Sales' }];
const scimGroups = (epd = [], sales = []) => [
  { id: 'sg-epd', externalId: 'g-epd', displayName: 'EPD', members: epd.map((u) => ({ value: `s-${u}` })) },
  { id: 'sg-sales', externalId: 'g-sales', displayName: 'Sales', members: sales.map((u) => ({ value: `s-${u}` })) },
];

test('no changes when the app matches Keycloak', () => {
  const plan = buildPlan({ users: [kcUser('a')], groups }, { users: [scimUser('a')], groups: scimGroups(['a']) });
  assert.deepEqual(plan, { users: [], groups: [] });
});

test('joiner', () => {
  const plan = buildPlan({ users: [kcUser('a'), kcUser('new', { manager: 'a' })], groups }, { users: [scimUser('a')], groups: scimGroups(['a']) });
  assert.equal(plan.users.length, 1);
  assert.equal(plan.users[0].event, 'joiner');
  assert.equal(plan.users[0].want.manager, 'a');
  assert.deepEqual(plan.groups, [{ name: 'EPD', kcId: 'g-epd', scimId: 'sg-epd', add: ['new'], remove: [] }]);
});

test('a disabled user who was never provisioned is not a joiner', () => {
  const plan = buildPlan({ users: [kcUser('gone', { enabled: false, groups: [] })], groups }, { users: [], groups: scimGroups() });
  assert.deepEqual(plan.users, []);
});

test('mover: department, title, manager, groups', () => {
  const kc = { users: [kcUser('boss'), kcUser('b', { department: 'Sales', title: 'AE', manager: 'boss', groups: ['Sales'] })], groups };
  const app = { users: [scimUser('boss'), scimUser('b')], groups: scimGroups(['boss', 'b']) };
  const plan = buildPlan(kc, app);
  assert.equal(plan.users[0].event, 'mover');
  assert.deepEqual(plan.users[0].changes.map((c) => c.field), ['title', 'department', 'manager']);
  assert.deepEqual(plan.groups.map((g) => [g.name, g.add, g.remove]), [['EPD', [], ['b']], ['Sales', ['b'], []]]);
});

test('leaver: deactivate and drop roles and groups', () => {
  const kc = { users: [kcUser('l', { enabled: false, groups: [], roles: [] })], groups };
  const plan = buildPlan(kc, { users: [scimUser('l')], groups: scimGroups(['l']) });
  assert.equal(plan.users[0].event, 'leaver');
  assert.deepEqual(plan.users[0].changes.map((c) => c.field), ['active', 'roles']);
  assert.deepEqual(plan.groups[0].remove, ['l']);
});

test('rehire', () => {
  const plan = buildPlan({ users: [kcUser('r')], groups }, { users: [scimUser('r', { active: false, roles: [] })], groups: scimGroups() });
  assert.equal(plan.users[0].event, 'rehire');
});

test('name change only is an update, not a mover', () => {
  const plan = buildPlan({ users: [kcUser('n', { lastName: 'New' })], groups }, { users: [scimUser('n')], groups: scimGroups(['n']) });
  assert.equal(plan.users[0].event, 'update');
});

test('orphan: deactivated by default, deleted with purge', () => {
  const app = { users: [scimUser('o')], groups: scimGroups(['o']) };
  const plan = buildPlan({ users: [], groups }, app);
  assert.equal(plan.users[0].event, 'orphan');
  assert.deepEqual(plan.groups[0].remove, ['o']);
  const purge = buildPlan({ users: [], groups }, app, { purge: true });
  assert.equal(purge.users[0].purge, true);
});

test('matches on externalId even if the username changed', () => {
  const plan = buildPlan({ users: [kcUser('renamed', { id: 'kc-old' })], groups }, { users: [scimUser('old')], groups: scimGroups(['old']) });
  assert.equal(plan.users[0].event, 'update');
  assert.equal(plan.users[0].scimId, 's-old');
  assert.ok(plan.users[0].changes.some((c) => c.field === 'userName' && c.to === 'renamed'));
});
