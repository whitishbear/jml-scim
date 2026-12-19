// SQLite storage for SCIM resources (node:sqlite, built into Node 22.13+).
//
// Every SCIM client gets its own "tenant": users pushed by the Keycloak sync
// never mix with users pushed by Okta or Entra ID, so each source can be
// shown side by side.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS resources (
      tenant      TEXT NOT NULL,
      type        TEXT NOT NULL,             -- 'User' or 'Group'
      id          TEXT NOT NULL,
      name        TEXT NOT NULL COLLATE NOCASE, -- userName or displayName
      data        TEXT NOT NULL,             -- the SCIM resource as JSON, without id/meta/members/groups
      created     TEXT NOT NULL,
      modified    TEXT NOT NULL,
      version     INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (tenant, type, id),
      UNIQUE (tenant, type, name)
    );
    CREATE TABLE IF NOT EXISTS members (
      tenant   TEXT NOT NULL,
      group_id TEXT NOT NULL,
      user_id  TEXT NOT NULL,
      PRIMARY KEY (tenant, group_id, user_id),
      FOREIGN KEY (tenant, group_id) REFERENCES resources (tenant, id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS audit (
      seq      INTEGER PRIMARY KEY AUTOINCREMENT,
      at       TEXT NOT NULL,
      tenant   TEXT NOT NULL,
      actor    TEXT NOT NULL,
      action   TEXT NOT NULL,                -- create, update, delete
      type     TEXT NOT NULL,
      res_id   TEXT NOT NULL,
      name     TEXT NOT NULL,
      detail   TEXT NOT NULL DEFAULT ''
    );
  `);
  // members references (tenant, id) of the group, so that pair must be unique.
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS resources_tenant_id ON resources (tenant, id)');

  const q = {
    get: db.prepare('SELECT * FROM resources WHERE tenant = ? AND type = ? AND id = ?'),
    list: db.prepare('SELECT * FROM resources WHERE tenant = ? AND type = ? ORDER BY name'),
    byName: db.prepare('SELECT id FROM resources WHERE tenant = ? AND type = ? AND name = ?'),
    insert: db.prepare('INSERT INTO resources (tenant, type, id, name, data, created, modified) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    update: db.prepare('UPDATE resources SET name = ?, data = ?, modified = ?, version = version + 1 WHERE tenant = ? AND type = ? AND id = ?'),
    delete: db.prepare('DELETE FROM resources WHERE tenant = ? AND type = ? AND id = ?'),
    membersOf: db.prepare('SELECT user_id FROM members WHERE tenant = ? AND group_id = ?'),
    groupsOf: db.prepare(`SELECT r.id, r.name FROM members m JOIN resources r ON r.tenant = m.tenant AND r.id = m.group_id
                          WHERE m.tenant = ? AND m.user_id = ? ORDER BY r.name`),
    allMembers: db.prepare('SELECT group_id, user_id FROM members WHERE tenant = ?'),
    addMember: db.prepare('INSERT OR IGNORE INTO members (tenant, group_id, user_id) VALUES (?, ?, ?)'),
    removeMember: db.prepare('DELETE FROM members WHERE tenant = ? AND group_id = ? AND user_id = ?'),
    clearMembers: db.prepare('DELETE FROM members WHERE tenant = ? AND group_id = ?'),
    dropUser: db.prepare('DELETE FROM members WHERE tenant = ? AND user_id = ?'),
    touch: db.prepare('UPDATE resources SET modified = ?, version = version + 1 WHERE tenant = ? AND type = ? AND id = ?'),
    audit: db.prepare('INSERT INTO audit (at, tenant, actor, action, type, res_id, name, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    auditList: db.prepare('SELECT * FROM audit WHERE tenant = ? ORDER BY seq DESC LIMIT ?'),
    tenants: db.prepare('SELECT DISTINCT tenant FROM resources UNION SELECT DISTINCT tenant FROM audit ORDER BY 1'),
  };

  const now = () => new Date().toISOString();
  const row2rec = (r) => r && { id: r.id, name: r.name, data: JSON.parse(r.data), created: r.created, modified: r.modified, version: r.version };

  return {
    db,
    transaction(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const out = fn();
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    get: (tenant, type, id) => row2rec(q.get.get(tenant, type, id)),
    list: (tenant, type) => q.list.all(tenant, type).map(row2rec),
    idByName: (tenant, type, name) => q.byName.get(tenant, type, name)?.id,
    insert(tenant, type, name, data) {
      const id = randomUUID();
      const t = now();
      q.insert.run(tenant, type, id, name, JSON.stringify(data), t, t);
      return id;
    },
    update(tenant, type, id, name, data) {
      q.update.run(name, JSON.stringify(data), now(), tenant, type, id);
    },
    touch: (tenant, type, id) => q.touch.run(now(), tenant, type, id),
    delete(tenant, type, id) {
      if (type === 'User') q.dropUser.run(tenant, id);
      q.delete.run(tenant, type, id);
    },
    membersOf: (tenant, groupId) => q.membersOf.all(tenant, groupId).map((r) => r.user_id),
    groupsOf: (tenant, userId) => q.groupsOf.all(tenant, userId),
    allMembers: (tenant) => q.allMembers.all(tenant),
    addMember: (tenant, groupId, userId) => q.addMember.run(tenant, groupId, userId).changes > 0,
    removeMember: (tenant, groupId, userId) => q.removeMember.run(tenant, groupId, userId).changes > 0,
    clearMembers: (tenant, groupId) => q.clearMembers.run(tenant, groupId),
    audit(tenant, actor, action, type, id, name, detail = '') {
      q.audit.run(now(), tenant, actor, action, type, id, name, detail);
    },
    auditLog: (tenant, limit = 100) => q.auditList.all(tenant, limit),
    tenants: () => q.tenants.all().map((r) => r.tenant),
  };
}
