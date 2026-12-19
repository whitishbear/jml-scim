// Settings from the environment (.env). See .env.example.
const env = process.env;

export const config = {
  port: Number(env.PORT || 3002),
  // 127.0.0.1 when run with npm; the Docker image sets 0.0.0.0.
  host: env.HOST || '127.0.0.1',
  dbPath: env.SCIM_DB || 'data/scim.db',

  // Tokens from Keycloak's jml-sync client (OAuth 2.0 client credentials).
  issuer: env.KEYCLOAK_ISSUER || '',
  audience: env.SCIM_AUDIENCE || 'https://scim.gilbertobi.com',
  requiredScope: 'scim',

  // Optional static bearer tokens for SCIM clients that can't do client
  // credentials against Keycloak (Okta, Entra ID). "okta=abc,entra=def".
  staticTokens: parseTokens(env.SCIM_TOKENS || ''),

  // The directory page shows synthetic HR data. It answers only when opened as
  // localhost (not through the tunnel), unless DIRECTORY_PUBLIC=on.
  directoryPublic: env.DIRECTORY_PUBLIC === 'on',
};

function parseTokens(s) {
  const out = new Map();
  for (const pair of s.split(',').map((p) => p.trim()).filter(Boolean)) {
    const i = pair.indexOf('=');
    if (i < 1) throw new Error('SCIM_TOKENS must look like name=token,name=token');
    const name = pair.slice(0, i).trim();
    const token = pair.slice(i + 1).trim();
    if (token.length < 32) throw new Error(`SCIM_TOKENS: the token for "${name}" is shorter than 32 characters`);
    out.set(name, token);
  }
  return out;
}
