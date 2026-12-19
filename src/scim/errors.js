// SCIM errors (RFC 7644 section 3.12).
export const ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';

export class ScimError extends Error {
  constructor(status, detail, scimType) {
    super(detail);
    this.status = status;
    this.scimType = scimType;
  }
}

export const badRequest = (detail, scimType = 'invalidValue') => new ScimError(400, detail, scimType);
export const notFound = (what) => new ScimError(404, `${what} not found`);
export const conflict = (detail) => new ScimError(409, detail, 'uniqueness');

export function sendError(res, err) {
  const status = err instanceof ScimError ? err.status : 500;
  if (status === 500) console.error(err);
  const body = { schemas: [ERROR_SCHEMA], status: String(status), detail: status === 500 ? 'Internal error' : err.message };
  if (err.scimType) body.scimType = err.scimType;
  if (err.challenge) res.set('WWW-Authenticate', err.challenge);
  res.status(status).type('application/scim+json').send(JSON.stringify(body));
}
