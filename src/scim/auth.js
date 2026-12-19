// Who is calling? Every SCIM request needs a bearer token:
//
//   1. An access token from Keycloak's jml-sync client (OAuth 2.0 client
//      credentials). Checked: signature (realm keys), issuer, expiry,
//      audience https://scim.gilbertobi.com and scope "scim".
//   2. A static token per client, for Okta or Entra ID, which can't get a
//      Keycloak token. Compared in constant time.
//
// The caller decides the tenant: Keycloak tokens write to "keycloak", a static
// token named "okta" writes to "okta", and so on.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { ScimError } from './errors.js';

export function bearerAuth(config) {
  let jwks;
  const keys = () => {
    if (!config.issuer) return null;
    jwks ??= createRemoteJWKSet(new URL(`${config.issuer}/protocol/openid-connect/certs`));
    return jwks;
  };
  const digest = (s) => createHash('sha256').update(s).digest();
  const statics = [...config.staticTokens].map(([name, token]) => [name, digest(token)]);

  return async (req, res, next) => {
    try {
      const m = /^Bearer\s+(\S+)$/i.exec(req.get('Authorization') || '');
      if (!m) throw unauthorized('Bearer token required');
      const token = m[1];

      if (token.split('.').length === 3 && keys()) {
        let payload;
        try {
          ({ payload } = await jwtVerify(token, keys(), {
            issuer: config.issuer,
            audience: config.audience,
            algorithms: ['RS256', 'ES256', 'PS256'],
            clockTolerance: 30,
          }));
        } catch (err) {
          throw unauthorized(`Invalid access token: ${err.claim ? `wrong "${err.claim}" claim` : err.code || err.message}`);
        }
        const scopes = String(payload.scope || '').split(' ');
        if (!scopes.includes(config.requiredScope)) {
          throw new ScimError(403, `Token lacks the "${config.requiredScope}" scope`);
        }
        req.tenant = 'keycloak';
        req.actor = payload.azp || payload.client_id || payload.sub;
        return next();
      }

      const d = digest(token);
      const hit = statics.find(([, want]) => timingSafeEqual(d, want));
      if (!hit) throw unauthorized('Unknown token');
      req.tenant = hit[0];
      req.actor = hit[0];
      next();
    } catch (err) {
      next(err);
    }
  };
}

function unauthorized(detail) {
  const err = new ScimError(401, detail);
  err.challenge = 'Bearer realm="scim"';
  return err;
}
