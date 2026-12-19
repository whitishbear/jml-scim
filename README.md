# Joiner, mover, leaver with a custom SCIM server

An HR spreadsheet drives the whole identity lifecycle. Add a row and a new starter gets an account and a set-password email. Change a department and their groups, roles and manager follow everywhere. Mark someone as a leaver and they are disabled, stripped of access and signed out. The downstream app is my own SCIM 2.0 server, so every provisioning call is visible.

Part of my IAM portfolio, built on the [Northwind Lab](https://github.com/whitishbear/iam-lab) (Keycloak realm `northwind`, managed with Terraform). Write-up: [gilbertobi.com/blog](https://gilbertobi.com/blog). All people are synthetic.

## How it works

```
hr/employees.csv ──terraform apply──► Keycloak (realm northwind)      the identity provider
 (iam-lab)                               │  admin API, as jml-sync
                                         ▼
                              JML sync (npm run apply)  ── welcome email (Brevo SMTP) ──► joiner's inbox
                                         │  SCIM 2.0, OAuth access token
                                         ▼                (aud scim.gilbertobi.com, scope scim)
                              Northwind SCIM app (localhost:3002)   the downstream app
                                         ▲
             Okta / Entra ID provisioning (optional, static token, through scim.gilbertobi.com)
```

1. **HR feed.** `hr/employees.csv` in iam-lab is the single source: `username,first,last,dept,title,manager,roles,status`.
2. **Identity provider.** `terraform apply` turns the CSV into Keycloak users, groups, roles and HR attributes (department, title, manager). Joiners are created with no password. Leavers (`status` = `leaver`) are disabled and lose every group and extra role.
3. **JML sync.** `npm run plan` compares Keycloak with the SCIM app and names every difference as a lifecycle event. `npm run apply` makes the SCIM calls, then emails joiners a set-password link and ends leavers' Keycloak sessions.
4. **SCIM app.** A SCIM 2.0 server (RFC 7643, RFC 7644) with a read-only directory page and an audit log at `http://localhost:3002`.

| Event | Trigger in Keycloak | SCIM calls | Keycloak actions |
|-------|---------------------|------------|------------------|
| Joiner | Enabled user not in the app | `POST /Users`, `PATCH /Groups` (add member) | Welcome email with a 72-hour set-password link, only if the user has no password yet |
| Mover | Department, title, manager or roles changed | `PATCH /Users`, `PATCH /Groups` (move) | |
| Leaver | User disabled | `PATCH /Users` (`active: false`, roles cleared), `PATCH /Groups` (remove) | Sign out of every session |
| Rehire | Disabled user enabled again | `PATCH /Users` (`active: true`) | |
| Update | Name or email changed | `PATCH /Users` | |
| Orphan | In the app, deleted from Keycloak | `PATCH /Users` (`active: false`), or `DELETE` with `--purge` | |

## Security choices

- **The sync is a machine identity with least privilege.** Keycloak client `jml-sync` uses the client credentials grant and holds only `view-users` and `manage-users` on the realm. Its access tokens live 5 minutes.
- **The SCIM API checks the token, not just its presence.** Signature against the realm's keys, issuer, expiry, audience `https://scim.gilbertobi.com` and scope `scim`. A valid Keycloak token minted for another app gets `401` (wrong audience); one with the audience but no `scim` scope gets `403`.
- **Okta and Entra ID get static tokens** (they can't get a Keycloak token), at least 32 characters, compared in constant time, and each lands in its own tenant: one client can never see or change another's users.
- **No shared passwords.** Joiners set their own password from a one-time link. The Brevo SMTP key is a write-only Terraform value, never stored in state.
- **Leavers are disabled, not deleted.** Access goes immediately (groups, roles, sessions), the record stays for audit, and every SCIM write is in the audit log with who made it.
- **Optimistic locking.** Responses carry ETags; a write with a stale `If-Match` gets `412`.
- **The directory page is local only.** It answers on `localhost`, not through the tunnel, unless `DIRECTORY_PUBLIC=on`.

## SCIM support

| Feature | Support |
|---------|---------|
| `/Users`, `/Groups` | GET (one, list), POST, PUT, PATCH, DELETE |
| Discovery | `/ServiceProviderConfig`, `/ResourceTypes`, `/Schemas` |
| Schemas | core User, enterprise User extension (department, manager), core Group |
| Filters | `eq ne co sw ew gt ge lt le pr`, `and`, `or`, `not`, parentheses, value paths such as `emails[type eq "work"]` |
| PATCH | add, replace, remove; attribute, sub-attribute, extension and filtered paths; Okta and Entra ID quirks (no-path objects, `"Replace"`, `"False"`, remove members by value list) |
| Paging | `startIndex`, `count` (max 200) |
| Projection | `attributes`, `excludedAttributes` |
| ETags | `meta.version`, `ETag` header, `If-Match` |
| Not supported | bulk, sort, `/Me`, `.search` |

Storage is SQLite (`node:sqlite`, built into Node 22.13+), in `data/scim.db`.

## Run it

Prerequisites: the [Northwind Lab](https://github.com/whitishbear/iam-lab) running with project 1 applied (the `jml-sync` client), Node.js 22.13 or later, PowerShell.

```powershell
git clone https://github.com/whitishbear/jml-scim.git
cd jml-scim
npm install
.\scripts\write-env.ps1     # builds .env from the lab's Terraform output
npm test                    # 21 tests, no lab needed
npm run dev                 # SCIM app on http://localhost:3002
```

In a second terminal:

```powershell
npm run plan                # what would change
npm run apply               # show the plan, type yes, apply it
npm run welcome -- bob.martin   # send (or resend) one welcome email
```

`npm run apply -- --no-email` skips welcome emails; `--purge` deletes orphans instead of deactivating them; `--auto-approve` skips the question.

The first `apply` copies all 50 Northwind users and 5 department groups into the app. Users who already have a password get no email.

Step-by-step demos with expected output: [docs/demo-walkthrough.md](docs/demo-walkthrough.md).

### Okta or Entra ID as a SCIM client (optional)

Both need a public HTTPS address, so run the app in Docker on the lab's network and publish it through the tunnel:

```powershell
docker compose up -d --build
```

In Cloudflare Zero Trust, add the public hostname `scim.gilbertobi.com` to tunnel `northwind-lab`, pointing to `http://scim:3002` (Path empty). The base URL is `https://scim.gilbertobi.com/scim/v2`; the token is the `okta=` or `entra=` value of `SCIM_TOKENS` in `.env`. Each writes to its own tab on the directory page. Console steps are in the walkthrough.

## Layout

```
src/
├── server.js, app.js, config.js
├── scim/            # the SCIM 2.0 server
│   ├── auth.js        # bearer tokens: Keycloak JWT or static
│   ├── users.js       # /Users
│   ├── groups.js      # /Groups
│   ├── discovery.js   # /ServiceProviderConfig, /ResourceTypes, /Schemas
│   ├── filter.js      # filters and attribute paths
│   ├── patch.js       # PATCH operations
│   ├── common.js      # list responses, paging, ETags
│   ├── store.js       # SQLite, one tenant per SCIM client, audit log
│   └── errors.js
├── sync/            # the JML sync
│   ├── cli.js         # plan, apply, welcome
│   ├── keycloak.js    # Keycloak admin API (client credentials)
│   ├── scim-client.js
│   ├── plan.js        # Keycloak vs app -> joiner, mover, leaver ...
│   └── apply.js
└── web/directory.js # the directory page and audit log
test/                # node:test, no lab needed
```

## License

[MIT](LICENSE)
