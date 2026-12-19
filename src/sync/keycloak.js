// Keycloak admin API, as the jml-sync service account (client credentials).
// Its roles: realm-management view-users and manage-users, nothing else.

export function keycloakClient({ issuer, adminUrl, clientId, clientSecret }) {
  let cached = { token: null, exp: 0 };

  async function token() {
    if (cached.token && Date.now() < cached.exp - 30_000) return cached.token;
    const res = await fetch(`${issuer}/protocol/openid-connect/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Keycloak token request failed (${res.status}): ${body.error_description || body.error || 'no detail'}`);
    cached = { token: body.access_token, exp: Date.now() + body.expires_in * 1000 };
    return cached.token;
  }

  async function call(method, path, body) {
    const res = await fetch(`${adminUrl}${path}`, {
      method,
      headers: { Authorization: `Bearer ${await token()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Keycloak ${method} ${path} failed (${res.status}): ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  }

  // Realm roles every user has by default: not interesting downstream.
  const HIDDEN_ROLES = /^(default-roles-.*|offline_access|uma_authorization)$/;

  return {
    token,

    // Everything the plan needs, in one object.
    async snapshot() {
      const users = [];
      for (let first = 0; ; first += 100) {
        const page = await call('GET', `/users?briefRepresentation=false&first=${first}&max=100`);
        users.push(...page);
        if (page.length < 100) break;
      }
      const groups = await call('GET', '/groups?briefRepresentation=true&max=1000');
      const memberOf = new Map(); // user id -> group names
      for (const g of groups) {
        const members = await call('GET', `/groups/${g.id}/members?briefRepresentation=true&max=10000`);
        for (const m of members) memberOf.set(m.id, [...(memberOf.get(m.id) || []), g.name]);
      }
      const out = [];
      for (const u of users) {
        if (u.serviceAccountClientLink || u.username.startsWith('service-account-')) continue;
        const roles = await call('GET', `/users/${u.id}/role-mappings/realm/composite?briefRepresentation=true`);
        const attr = (k) => u.attributes?.[k]?.[0] ?? '';
        out.push({
          id: u.id,
          username: u.username,
          firstName: u.firstName ?? '',
          lastName: u.lastName ?? '',
          email: u.email ?? '',
          enabled: u.enabled !== false,
          requiredActions: u.requiredActions ?? [],
          department: attr('department'),
          title: attr('title'),
          manager: attr('manager'),
          groups: (memberOf.get(u.id) || []).sort(),
          roles: roles.map((r) => r.name).filter((n) => !HIDDEN_ROLES.test(n)).sort(),
        });
      }
      return { users: out, groups: groups.map((g) => ({ id: g.id, name: g.name })) };
    },

    async hasPassword(userId) {
      const creds = await call('GET', `/users/${userId}/credentials`);
      return creds.some((c) => c.type === 'password');
    },

    // The welcome email: Keycloak's "execute actions" email with a
    // set-password link (realm setting: link works for 72 hours). Once the
    // password is set, Keycloak links back to the user's account page.
    sendWelcome: (userId) => call('PUT', `/users/${userId}/execute-actions-email?client_id=account-console&redirect_uri=${encodeURIComponent(`${issuer}/account/`)}`, ['UPDATE_PASSWORD']),

    // Ends every Keycloak session of the user (leaver).
    logout: (userId) => call('POST', `/users/${userId}/logout`),

    findUser: async (username) => (await call('GET', `/users?username=${encodeURIComponent(username)}&exact=true`))[0],
  };
}
