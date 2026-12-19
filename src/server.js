import { config } from './config.js';
import { openStore } from './scim/store.js';
import { createApp } from './app.js';

const store = openStore(config.dbPath);
const app = createApp(config, store);

app.listen(config.port, config.host, () => {
  console.log(`Northwind SCIM app on http://localhost:${config.port}`);
  console.log(`  SCIM base URL:  http://localhost:${config.port}/scim/v2`);
  console.log(`  Keycloak tokens from ${config.issuer || '(KEYCLOAK_ISSUER not set: Keycloak tokens refused)'}`);
  if (config.staticTokens.size) console.log(`  Static tokens for: ${[...config.staticTokens.keys()].join(', ')}`);
});
