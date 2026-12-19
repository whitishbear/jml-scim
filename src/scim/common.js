// Pieces shared by /Users and /Groups: list responses, paging, projection,
// ETags.
import { badRequest, ScimError } from './errors.js';
import { parseFilter, keyOf } from './filter.js';

export const LIST = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
export const MAX_COUNT = 200;

export function send(res, status, body, etag) {
  if (etag) res.set('ETag', etag);
  res.status(status).type('application/scim+json').send(JSON.stringify(body));
}

export const etagOf = (version) => `W/"${version}"`;

export function meta(type, rec, base) {
  return {
    resourceType: type,
    created: rec.created,
    lastModified: rec.modified,
    location: `${base}/${type}s/${rec.id}`,
    version: etagOf(rec.version),
  };
}

// If-Match: refuse a write based on an old copy (RFC 7644 section 3.14).
export function checkIfMatch(req, rec) {
  const want = req.get('If-Match');
  if (want && want !== '*' && !want.split(',').map((s) => s.trim()).includes(etagOf(rec.version))) {
    throw new ScimError(412, 'Resource changed since you read it (ETag mismatch)');
  }
}

// GET /Users?filter=...&startIndex=1&count=100
export function listResponse(req, all) {
  let items = all;
  if (req.query.filter) {
    const pred = parseFilter(String(req.query.filter));
    items = items.filter(pred);
  }
  const start = Math.max(1, Number.parseInt(req.query.startIndex ?? '1', 10) || 1);
  let count = req.query.count === undefined ? MAX_COUNT : Number.parseInt(req.query.count, 10);
  if (Number.isNaN(count) || count < 0) throw badRequest('count must be a number, 0 or more');
  count = Math.min(count, MAX_COUNT);
  const page = items.slice(start - 1, start - 1 + count);
  return {
    schemas: [LIST],
    totalResults: items.length,
    startIndex: start,
    itemsPerPage: page.length,
    Resources: page.map((r) => project(req, r)),
  };
}

// ?attributes=userName,active  or  ?excludedAttributes=members
export function project(req, resource) {
  const pick = (s) => String(s).split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  const always = ['id', 'schemas', 'meta'];
  if (req.query.attributes) {
    const want = new Set([...pick(req.query.attributes).map((a) => a.split('.')[0].split(':').pop()), ...always]);
    return Object.fromEntries(Object.entries(resource).filter(([k]) => want.has(k.toLowerCase()) || k.startsWith('urn:')));
  }
  if (req.query.excludedAttributes) {
    const drop = new Set(pick(req.query.excludedAttributes));
    always.forEach((a) => drop.delete(a));
    return Object.fromEntries(Object.entries(resource).filter(([k]) => !drop.has(k.toLowerCase())));
  }
  return resource;
}

// Drops read-only and server-owned attributes from a client's body.
export function clean(body, schemaRequired) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('Body must be a JSON object', 'invalidSyntax');
  if (!Array.isArray(body.schemas) || !body.schemas.includes(schemaRequired)) {
    throw badRequest(`schemas must include ${schemaRequired}`, 'invalidSyntax');
  }
  const out = structuredClone(body);
  for (const k of ['id', 'meta', 'groups']) delete out[keyOf(out, k)];
  return out;
}

// Through the tunnel, X-Forwarded-Proto makes this https://scim.gilbertobi.com.
export function baseUrl(req) {
  return `${req.protocol}://${req.get('host')}/scim/v2`;
}
