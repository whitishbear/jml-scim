// The Northwind SCIM app: a SCIM 2.0 API plus a small read-only directory page
// that shows what each provisioning source has pushed, and an audit log.
import express from 'express';
import { bearerAuth } from './scim/auth.js';
import { usersRouter } from './scim/users.js';
import { groupsRouter } from './scim/groups.js';
import { discoveryRouter } from './scim/discovery.js';
import { sendError, notFound, badRequest, ScimError } from './scim/errors.js';
import { baseUrl } from './scim/common.js';
import { directoryPage } from './web/directory.js';

export function createApp(config, store) {
  const app = express();
  app.disable('x-powered-by');
  // Behind cloudflared, trust X-Forwarded-Proto from local/private addresses.
  app.set('trust proxy', 'loopback, uniquelocal');

  const base = (req) => baseUrl(req);

  app.get('/healthz', (req, res) => res.json({ ok: true }));
  app.get('/', directoryPage(store, config));

  const scim = express.Router();
  scim.use(express.json({ type: ['application/scim+json', 'application/json'], limit: '1mb' }));
  scim.use(bearerAuth(config));
  scim.use(discoveryRouter(base));
  scim.use('/Users', usersRouter(store, base));
  scim.use('/Groups', groupsRouter(store, base));
  scim.use(() => { throw notFound('Endpoint'); });
  // eslint-disable-next-line no-unused-vars
  scim.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') err = badRequest('Body is not valid JSON', 'invalidSyntax');
    else if (!(err instanceof ScimError) && err.status >= 400 && err.status < 500) err = new ScimError(err.status, err.message);
    sendError(res, err);
  });
  app.use('/scim/v2', scim);

  return app;
}
