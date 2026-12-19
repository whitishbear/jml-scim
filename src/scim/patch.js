// SCIM PATCH (RFC 7644 section 3.5.2), applied to a plain resource object.
//
// Handles what real clients send, not only the RFC examples:
//   - Entra ID: "Replace" (capital R), "True"/"False" strings for booleans,
//     no-path ops whose value keys are paths ({"name.givenName": "Bob"}),
//     and "remove members" with a value list instead of a filter.
//   - Okta: replace with no path and a full object ({"active": false}).
import { badRequest, ScimError } from './errors.js';
import { parsePath, keyOf } from './filter.js';

const PATCH_OP = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const READ_ONLY = new Set(['id', 'meta', 'groups', 'schemas']);
const MULTI = new Set(['emails', 'phonenumbers', 'ims', 'photos', 'addresses', 'entitlements', 'roles', 'x509certificates', 'members']);
const BOOLEAN = new Set(['active', 'primary']);

export function applyPatch(resource, body) {
  if (!body?.schemas?.includes(PATCH_OP)) throw badRequest(`PATCH body must use the schema ${PATCH_OP}`, 'invalidSyntax');
  if (!Array.isArray(body.Operations) || !body.Operations.length) throw badRequest('PATCH needs at least one operation', 'invalidSyntax');
  const changed = new Set();
  for (const raw of body.Operations) {
    const op = String(raw.op || '').toLowerCase();
    if (!['add', 'replace', 'remove'].includes(op)) throw badRequest(`Unknown PATCH op "${raw.op}"`, 'invalidSyntax');
    if (!raw.path) {
      if (op === 'remove') throw badRequest('remove needs a path', 'noTarget');
      if (!raw.value || typeof raw.value !== 'object' || Array.isArray(raw.value)) throw badRequest(`${op} without a path needs an object value`, 'invalidValue');
      for (const [k, v] of Object.entries(raw.value)) {
        if (k.toLowerCase() === 'schemas') continue;
        applyOne(resource, op, k, v, changed);
      }
    } else {
      applyOne(resource, op, raw.path, raw.value, changed);
    }
  }
  return [...changed];
}

function applyOne(resource, op, path, value, changed) {
  const { schema, attr, sub, filter } = parsePath(path);
  if (READ_ONLY.has(attr.toLowerCase()) && !schema) {
    throw new ScimError(400, `${attr} is read-only`, 'mutability');
  }
  // The object that holds the attribute: the resource, or its extension.
  let holder = resource;
  if (schema) {
    const sk = keyOf(resource, schema);
    if (!resource[sk]) {
      if (op === 'remove') return;
      resource[sk] = {};
      addSchema(resource, schema);
    }
    holder = resource[sk];
  }
  const key = keyOf(holder, attr);
  const multi = MULTI.has(attr.toLowerCase()) || Array.isArray(holder[key]);
  value = coerce(attr, sub, value);
  if (attr.toLowerCase() === 'manager' && typeof value === 'string') value = { value };
  changed.add(schema ? `${schema}:${attr}` : attr);

  // emails[type eq "work"].value, members[value eq "x"] ...
  if (filter) {
    const list = Array.isArray(holder[key]) ? holder[key] : [];
    const hits = list.filter((el) => filter(el));
    if (!hits.length) {
      if (op === 'remove') return;
      throw badRequest(`No values match ${path}`, 'noTarget');
    }
    if (op === 'remove') {
      if (sub) hits.forEach((el) => delete el[keyOf(el, sub)]);
      else holder[key] = list.filter((el) => !hits.includes(el));
    } else if (sub) {
      hits.forEach((el) => { el[keyOf(el, sub)] = value; });
    } else {
      hits.forEach((el) => Object.assign(el, value));
    }
    return;
  }

  // name.givenName, urn:...:manager.value
  if (sub) {
    if (op === 'remove') {
      if (holder[key] && typeof holder[key] === 'object') delete holder[key][keyOf(holder[key], sub)];
      return;
    }
    if (multi) throw badRequest(`Use a filter to change ${attr}.${sub}`, 'invalidPath');
    holder[key] = holder[key] && typeof holder[key] === 'object' ? holder[key] : {};
    holder[key][keyOf(holder[key], sub)] = value;
    return;
  }

  if (op === 'remove') {
    if (multi && Array.isArray(value) && Array.isArray(holder[key])) {
      // Entra ID: remove these members/values (matched on "value").
      const drop = new Set(value.map((v) => (typeof v === 'object' ? v.value : v)));
      holder[key] = holder[key].filter((el) => !drop.has(el?.value));
    } else {
      delete holder[key];
    }
    return;
  }

  if (multi) {
    const incoming = Array.isArray(value) ? value : [value];
    if (op === 'replace' || !Array.isArray(holder[key])) {
      holder[key] = incoming;
    } else {
      const seen = new Set(holder[key].map((el) => JSON.stringify(el?.value ?? el)));
      for (const el of incoming) if (!seen.has(JSON.stringify(el?.value ?? el))) holder[key].push(el);
    }
    if (incoming.some((el) => el?.primary === true)) {
      // Only one value may be primary.
      const winner = incoming.findLast((el) => el?.primary === true);
      holder[key].forEach((el) => { if (el !== winner && el?.primary) el.primary = false; });
    }
    return;
  }

  const current = holder[key];
  if (current && typeof current === 'object' && !Array.isArray(current) && value && typeof value === 'object' && !Array.isArray(value)) {
    Object.assign(current, value); // complex attribute: merge sub-attributes
  } else {
    holder[key] = value;
  }
}

function coerce(attr, sub, value) {
  const name = (sub || attr).toLowerCase();
  if (BOOLEAN.has(name) && typeof value === 'string') {
    if (/^true$/i.test(value)) return true;
    if (/^false$/i.test(value)) return false;
    throw badRequest(`${name} must be true or false`);
  }
  if (attr.toLowerCase() === 'active' && value && typeof value === 'object' && 'value' in value) return coerce(attr, sub, value.value);
  return value;
}

function addSchema(resource, schema) {
  resource.schemas = Array.isArray(resource.schemas) ? resource.schemas : [];
  if (!resource.schemas.includes(schema)) resource.schemas.push(schema);
}
