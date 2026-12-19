// A small SCIM 2.0 client for the sync. Uses the same jml-sync access token.

export function scimClient(baseUrl, getToken) {
  async function call(method, path, body) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${await getToken()}`,
        Accept: 'application/scim+json',
        ...(body ? { 'Content-Type': 'application/scim+json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) {
      let detail = text.slice(0, 300);
      try { detail = JSON.parse(text).detail ?? detail; } catch { /* not JSON */ }
      throw new Error(`SCIM ${method} ${path} failed (${res.status}): ${detail}`);
    }
    return text ? JSON.parse(text) : null;
  }

  async function listAll(type) {
    const out = [];
    for (let start = 1; ; ) {
      const page = await call('GET', `/${type}?startIndex=${start}&count=200`);
      out.push(...(page.Resources || []));
      start += page.itemsPerPage || 0;
      if (!page.itemsPerPage || out.length >= page.totalResults) break;
    }
    return out;
  }

  return {
    snapshot: async () => ({ users: await listAll('Users'), groups: await listAll('Groups') }),
    create: (type, body) => call('POST', `/${type}`, body),
    patch: (type, id, Operations) => call('PATCH', `/${type}/${id}`, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations }),
    remove: (type, id) => call('DELETE', `/${type}/${id}`),
  };
}
