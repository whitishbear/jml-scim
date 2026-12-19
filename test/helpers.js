import { openStore } from '../src/scim/store.js';
import { createApp } from '../src/app.js';

export const TOKEN = 'test-token-0123456789-0123456789-abcdef';

// Starts the app on a random port with an in-memory database.
export async function startApp(extra = {}) {
  const config = {
    port: 0, host: '127.0.0.1', dbPath: ':memory:', issuer: '', audience: 'https://scim.test', requiredScope: 'scim',
    staticTokens: new Map([['okta', TOKEN], ['entra', `${TOKEN}-entra`]]), directoryPublic: false, ...extra,
  };
  const store = openStore(':memory:');
  const server = createApp(config, store).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, token = TOKEN, headers = {}) => {
    const res = await fetch(`${url}/scim/v2${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/scim+json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  };
  return { url, call, store, close: () => new Promise((r) => server.close(r)) };
}

export const CORE = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const ENT = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
export const GROUP = 'urn:ietf:params:scim:schemas:core:2.0:Group';
export const PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';

export const user = (userName, extra = {}) => ({
  schemas: [CORE, ENT], userName, active: true,
  name: { givenName: 'Test', familyName: userName },
  emails: [{ value: `${userName}@example.com`, type: 'work', primary: true }],
  ...extra,
});
