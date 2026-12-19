// JML sync: Keycloak (northwind realm) -> Northwind SCIM app.
//
//   npm run plan                       show what would change
//   npm run apply                      show the plan, ask, then do it
//   npm run apply -- --auto-approve    no question (for a scheduled run)
//   npm run apply -- --no-email        don't send welcome emails
//   npm run apply -- --purge           delete orphans instead of deactivating
//   npm run welcome -- <username>      send (or resend) one welcome email
import { createInterface } from 'node:readline/promises';
import { keycloakClient } from './keycloak.js';
import { scimClient } from './scim-client.js';
import { buildPlan, describeChange } from './plan.js';
import { applyPlan } from './apply.js';

const env = process.env;
const need = (k) => env[k] || fail(`${k} is not set. Run scripts/write-env.ps1 or fill in .env.`);
function fail(msg) { console.error(`Error: ${msg}`); process.exit(1); }

const [command = 'plan', ...args] = process.argv.slice(2);
const flag = (f) => args.includes(f);
const color = process.stdout.isTTY ? (c, s) => `\x1b[${c}m${s}\x1b[0m` : (c, s) => s;
const MARK = { joiner: color(32, '+'), rehire: color(32, '+'), mover: color(33, '~'), update: color(33, '~'), leaver: color(31, '-'), orphan: color(31, '-') };

const keycloak = keycloakClient({
  issuer: need('KEYCLOAK_ISSUER'),
  adminUrl: need('KEYCLOAK_ADMIN_URL'),
  clientId: need('JML_CLIENT_ID'),
  clientSecret: need('JML_CLIENT_SECRET'),
});
const scim = scimClient(env.SCIM_URL || 'http://localhost:3002/scim/v2', keycloak.token);

async function makePlan() {
  const [kc, app] = await Promise.all([keycloak.snapshot(), scim.snapshot()]);
  const plan = buildPlan(kc, app, { purge: flag('--purge') });
  // Joiners get a welcome email only if they have no password yet (new
  // starters), not when an existing account is first copied to the app.
  for (const u of plan.users.filter((x) => x.event === 'joiner')) {
    const k = kc.users.find((x) => x.id === u.kcId);
    u.welcome = k.requiredActions.includes('UPDATE_PASSWORD') && !(await keycloak.hasPassword(u.kcId));
  }
  return { plan, app, kc };
}

function printPlan({ users, groups }, kc) {
  console.log(`\nNorthwind JML plan: Keycloak (${kc.users.length} users) -> SCIM app\n`);
  if (!users.length && !groups.length) {
    console.log('No changes. The app matches Keycloak.\n');
    return false;
  }
  for (const u of users) {
    let what;
    if (u.event === 'joiner') {
      const w = u.want;
      what = [w.department, w.title, w.manager && `reports to ${w.manager}`, w.roles.length && `roles: ${w.roles.join(', ')}`].filter(Boolean).join(' · ');
      if (u.welcome) what += color(36, '  + welcome email');
    } else if (u.purge) {
      what = 'delete from the app';
    } else {
      what = u.changes.map(describeChange).join('; ');
      if (u.event === 'leaver') what += color(36, '  + sign out of Keycloak');
    }
    console.log(`  ${MARK[u.event]} ${u.event.padEnd(7)} ${u.username.padEnd(16)} ${what}`);
  }
  for (const g of groups) {
    const what = [!g.scimId && 'create group', g.add.length && `add ${g.add.join(', ')}`, g.remove.length && `remove ${g.remove.join(', ')}`].filter(Boolean).join('; ');
    console.log(`  ${color(33, '~')} group   ${g.name.padEnd(16)} ${what}`);
  }
  const count = (e) => users.filter((u) => u.event === e).length;
  const parts = ['joiner', 'mover', 'leaver', 'rehire', 'update', 'orphan'].map((e) => [e, count(e)]).filter(([, n]) => n).map(([e, n]) => `${n} ${e}${n > 1 ? 's' : ''}`);
  if (groups.length) parts.push(`${groups.length} group${groups.length > 1 ? 's' : ''}`);
  console.log(`\nPlan: ${parts.join(', ')}.\n`);
  return true;
}

try {
  if (command === 'plan') {
    const { plan, kc } = await makePlan();
    printPlan(plan, kc);
  } else if (command === 'apply') {
    const { plan, app, kc } = await makePlan();
    if (printPlan(plan, kc)) {
      if (!flag('--auto-approve')) {
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        const answer = await rl.question("Apply these changes? Only 'yes' will be accepted: ");
        rl.close();
        if (answer.trim() !== 'yes') fail('Cancelled. Nothing changed.');
      }
      const r = await applyPlan(plan, { scim, keycloak, scimSnapshot: app, sendEmail: !flag('--no-email') });
      console.log(`\nDone: ${r.ok} steps ok, ${r.failed} failed, ${r.emails} welcome emails, ${r.logouts} sign-outs.`);
      if (r.failed) process.exitCode = 1;
    }
  } else if (command === 'welcome') {
    const username = args.find((a) => !a.startsWith('--')) || fail('Usage: npm run welcome -- <username>');
    const user = await keycloak.findUser(username);
    if (!user) fail(`No Keycloak user ${username}`);
    if (!user.enabled) fail(`${username} is disabled (a leaver?). Not sending.`);
    await keycloak.sendWelcome(user.id);
    console.log(`Welcome email sent to ${user.email}. The link works for 72 hours.`);
  } else {
    fail(`Unknown command "${command}". Use plan, apply or welcome.`);
  }
} catch (err) {
  fail(err.message);
}
