// GET / : the "Northwind Directory", a read-only view of what each SCIM client
// has provisioned, plus the audit log. Refreshes itself every 5 seconds, so it
// can sit next to a terminal during a demo.
import { ENTERPRISE } from '../scim/filter.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

export function directoryPage(store, config) {
  return (req, res) => {
    if (!config.directoryPublic && !LOCAL.test(req.get('host') || '')) {
      return res.status(404).type('text').send('Not found');
    }
    const tenants = store.tenants();
    const tenant = tenants.includes(req.query.source) ? req.query.source : (tenants[0] ?? 'keycloak');

    const users = store.list(tenant, 'User');
    const byId = new Map(users.map((u) => [u.id, u]));
    const groups = store.list(tenant, 'Group');
    const groupNames = new Map(groups.map((g) => [g.id, g.name]));
    const userGroups = new Map();
    for (const { group_id: g, user_id: u } of store.allMembers(tenant)) {
      userGroups.set(u, [...(userGroups.get(u) || []), groupNames.get(g)]);
    }
    const active = users.filter((u) => u.data.active !== false).length;

    const rows = users.map((u) => {
      const d = u.data;
      const e = d[ENTERPRISE] || {};
      const mgr = byId.get(e.manager?.value)?.name ?? '';
      const on = d.active !== false;
      return `<tr class="${on ? '' : 'off'}">
        <td><span class="pill ${on ? 'ok' : 'no'}">${on ? 'active' : 'inactive'}</span></td>
        <td><b>${esc(d.userName)}</b><br><small>${esc(d.displayName || [d.name?.givenName, d.name?.familyName].filter(Boolean).join(' '))}</small></td>
        <td>${esc(d.title)}</td>
        <td>${esc(e.department)}</td>
        <td>${esc(mgr)}</td>
        <td>${(userGroups.get(u.id) || []).sort().map(esc).join(', ')}</td>
        <td>${(d.roles || []).map((r) => esc(r.value)).sort().join(', ')}</td>
        <td><small>${esc(u.modified.replace('T', ' ').slice(0, 19))}</small></td>
      </tr>`;
    }).join('');

    const log = store.auditLog(tenant, 12).map((a) => `<tr class="${a.action}">
        <td><small>${esc(a.at.replace('T', ' ').slice(0, 19))}</small></td>
        <td>${esc(a.actor)}</td>
        <td><span class="act">${esc(a.action)}</span> ${esc(a.type)}</td>
        <td><b>${esc(a.name)}</b></td>
        <td>${esc(a.detail)}</td>
      </tr>`).join('');

    const tabs = (tenants.length ? tenants : ['keycloak']).map((t) =>
      `<a href="?source=${encodeURIComponent(t)}" class="${t === tenant ? 'on' : ''}">${esc(t)}</a>`).join('');

    res.type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="refresh" content="5">
<title>Northwind Directory (SCIM app)</title>
<style>
  body { font: 14px/1.4 system-ui, sans-serif; margin: 2rem; color: #1d2433; background: #f7f8fa; }
  h1 { margin: 0 0 .25rem; font-size: 1.4rem; } h2 { margin-top: 2rem; font-size: 1.1rem; }
  .sub { color: #5b6475; margin-bottom: 1rem; }
  .tabs a { display: inline-block; padding: .3rem .8rem; margin-right: .3rem; border-radius: 6px; background: #e4e7ec; color: inherit; text-decoration: none; }
  .tabs a.on { background: #1d2433; color: #fff; }
  .stats span { display: inline-block; margin: 1rem 1.5rem 0 0; } .stats b { font-size: 1.3rem; }
  table { border-collapse: collapse; width: 100%; background: #fff; margin-top: .5rem; }
  th, td { text-align: left; padding: .35rem .6rem; border-bottom: 1px solid #e4e7ec; vertical-align: top; }
  th { background: #eef0f3; font-weight: 600; }
  tr.off td { color: #9aa1ad; }
  .pill { padding: .05rem .45rem; border-radius: 99px; font-size: .8rem; }
  .ok { background: #dcf5e3; color: #146c2e; } .no { background: #fde2e1; color: #a1251b; }
  tr.create .act { color: #146c2e; } tr.delete .act { color: #a1251b; } tr.update .act { color: #8a5a00; }
  small { color: #5b6475; }
</style></head><body>
<h1>Northwind Directory</h1>
<div class="sub">A downstream app that only knows what SCIM tells it. Source tabs are SCIM clients; each writes to its own space.</div>
<div class="tabs">${tabs}</div>
<div class="stats"><span><b>${users.length}</b> users</span><span><b>${active}</b> active</span><span><b>${users.length - active}</b> inactive</span><span><b>${groups.length}</b> groups</span></div>
<h2>Latest changes (audit log, newest first)</h2>
<table><thead><tr><th>When (UTC)</th><th>Who</th><th>What</th><th>Name</th><th>Detail</th></tr></thead>
<tbody>${log || '<tr><td colspan="5">No SCIM calls yet.</td></tr>'}</tbody></table>
<h2>People</h2>
<table><thead><tr><th>Status</th><th>User</th><th>Title</th><th>Department</th><th>Manager</th><th>Groups</th><th>Roles</th><th>Last change</th></tr></thead>
<tbody>${rows || '<tr><td colspan="8">Nothing provisioned yet.</td></tr>'}</tbody></table>
</body></html>`);
  };
}
