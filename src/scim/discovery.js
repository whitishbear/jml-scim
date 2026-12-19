// Discovery endpoints (RFC 7644 section 4): what this server supports.
import { Router } from 'express';
import { CORE_USER, CORE_GROUP, ENTERPRISE } from './filter.js';
import { LIST, MAX_COUNT, send } from './common.js';
import { notFound } from './errors.js';

const SPC = 'urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig';
const RT = 'urn:ietf:params:scim:schemas:core:2.0:ResourceType';
const SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Schema';

const attr = (name, type, extra = {}) => ({
  name, type, multiValued: false, required: false, caseExact: false,
  mutability: 'readWrite', returned: 'default', uniqueness: 'none', ...extra,
});
const multi = (name, subs) => attr(name, 'complex', { multiValued: true, subAttributes: subs });
const valueSubs = [attr('value', 'string'), attr('display', 'string'), attr('type', 'string'), attr('primary', 'boolean')];

const SCHEMAS = [
  {
    id: CORE_USER, name: 'User', description: 'User account',
    attributes: [
      attr('userName', 'string', { required: true, uniqueness: 'server' }),
      attr('name', 'complex', { subAttributes: ['formatted', 'familyName', 'givenName', 'middleName'].map((n) => attr(n, 'string')) }),
      attr('displayName', 'string'),
      attr('title', 'string'),
      attr('active', 'boolean'),
      attr('externalId', 'string', { caseExact: true }),
      multi('emails', valueSubs),
      multi('roles', valueSubs),
      multi('groups', valueSubs.map((s) => ({ ...s, mutability: 'readOnly' }))),
    ].map((a) => (a.name === 'groups' ? { ...a, mutability: 'readOnly' } : a)),
  },
  {
    id: ENTERPRISE, name: 'EnterpriseUser', description: 'Enterprise user',
    attributes: [
      attr('employeeNumber', 'string'),
      attr('department', 'string'),
      attr('manager', 'complex', { subAttributes: [attr('value', 'string'), attr('displayName', 'string', { mutability: 'readOnly' })] }),
    ],
  },
  {
    id: CORE_GROUP, name: 'Group', description: 'Group',
    attributes: [
      attr('displayName', 'string', { required: true, uniqueness: 'server' }),
      attr('externalId', 'string', { caseExact: true }),
      multi('members', [attr('value', 'string', { mutability: 'immutable' }), attr('display', 'string'), attr('type', 'string')]),
    ],
  },
];

export function discoveryRouter(base) {
  const r = Router();
  const withMeta = (type, id, body, req) => ({ ...body, meta: { resourceType: type, location: `${base(req)}/${type === 'Schema' ? 'Schemas' : `${type}s`}/${id}` } });

  r.get('/ServiceProviderConfig', (req, res) => send(res, 200, {
    schemas: [SPC],
    documentationUri: 'https://github.com/whitishbear/jml-scim',
    patch: { supported: true },
    bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: true, maxResults: MAX_COUNT },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: true },
    authenticationSchemes: [{
      type: 'oauthbearertoken', primary: true, name: 'OAuth Bearer Token',
      description: 'Access token from Keycloak (client credentials, aud and scope checked), or a static per-client token',
    }],
    meta: { resourceType: 'ServiceProviderConfig', location: `${base(req)}/ServiceProviderConfig` },
  }));

  const types = [
    { id: 'User', name: 'User', endpoint: '/Users', schema: CORE_USER, schemaExtensions: [{ schema: ENTERPRISE, required: false }] },
    { id: 'Group', name: 'Group', endpoint: '/Groups', schema: CORE_GROUP, schemaExtensions: [] },
  ];
  r.get('/ResourceTypes', (req, res) => send(res, 200, {
    schemas: [LIST], totalResults: types.length, itemsPerPage: types.length, startIndex: 1,
    Resources: types.map((t) => withMeta('ResourceType', t.id, { schemas: [RT], ...t }, req)),
  }));
  r.get('/ResourceTypes/:id', (req, res) => {
    const t = types.find((x) => x.id === req.params.id);
    if (!t) throw notFound(`ResourceType ${req.params.id}`);
    send(res, 200, withMeta('ResourceType', t.id, { schemas: [RT], ...t }, req));
  });

  r.get('/Schemas', (req, res) => send(res, 200, {
    schemas: [LIST], totalResults: SCHEMAS.length, itemsPerPage: SCHEMAS.length, startIndex: 1,
    Resources: SCHEMAS.map((s) => withMeta('Schema', s.id, { schemas: [SCHEMA], ...s }, req)),
  }));
  r.get('/Schemas/:id', (req, res) => {
    const s = SCHEMAS.find((x) => x.id === req.params.id);
    if (!s) throw notFound(`Schema ${req.params.id}`);
    send(res, 200, withMeta('Schema', s.id, { schemas: [SCHEMA], ...s }, req));
  });

  return r;
}
