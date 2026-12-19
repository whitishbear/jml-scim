# Demo walkthrough

Each demo is one HR change, followed from the CSV to the downstream app. Expected output is shown so you can tell at a glance that it worked. Times are short: one demo is 2 to 4 minutes of video.

## Before you record

Three windows side by side:

1. **VS Code** with `iam-lab\hr\employees.csv` open.
2. **PowerShell** with two tabs: `iam-lab` and `jml-scim`.
3. **Browser** with `http://localhost:3002` (the Northwind Directory, refreshes every 5 seconds) and the inbox that receives `*@gilbertobi.com`.

```powershell
# iam-lab tab
cd C:\Users\Admin\iam-lab
git switch main; git pull; git log --oneline -1
.\scripts\load-env.ps1
docker compose --profile tunnel up -d

# jml-scim tab
cd C:\Users\Admin\jml-scim
npm run dev        # leave running; open a third tab for the commands below
```

Make sure the app matches Keycloak before each take:

```
> npm run plan
Northwind JML plan: Keycloak (50 users) -> SCIM app

No changes. The app matches Keycloak.
```

## Demo 0: first load (only once)

```
> npm run apply
  + joiner  alice.chen       EPD · VP Engineering · roles: employee, manager
  + joiner  amara.eze        Sales · Account Executive · reports to marcus.hill · roles: employee
  ...
  ~ group   Sales            create group; add amara.eze, daniel.cho, ...

Plan: 50 joiners, 5 groups.

Apply these changes? Only 'yes' will be accepted: yes
  ✓ joiner  alice.chen: created in the app
  ...
Done: 83 steps ok, 0 failed, 0 welcome emails, 0 sign-outs.
```

No welcome emails: everyone already has a password. The directory shows 50 users, 5 groups.

## Demo 1: joiner

Story: Nora Quinn starts in Engineering, reporting to Alice Chen.

1. Add a line at the end of `hr/employees.csv`:

   ```
   nora.quinn,Nora,Quinn,epd,Software Engineer,alice.chen,,active
   ```

2. Apply in the iam-lab tab. Read the plan summary before `yes`:

   ```
   > terraform -chdir=terraform/keycloak apply
     # keycloak_user.staff["nora.quinn"] will be created
     # keycloak_user_groups.staff["nora.quinn"] will be created
   Plan: 2 to add, 0 to change, 0 to destroy.
   ```

3. Sync in the jml-scim tab:

   ```
   > npm run apply
     + joiner  nora.quinn       EPD · Software Engineer · reports to alice.chen · roles: employee  + welcome email
     ~ group   EPD              add nora.quinn
   Plan: 1 joiner, 1 group.
   ...
     ✓ joiner  nora.quinn: created in the app
     ✓ group   EPD: +nora.quinn
     ✓ joiner  nora.quinn: welcome email sent to nora.quinn@gilbertobi.com
   ```

4. Show the directory (Nora at the top of the audit log, `create User`) and the inbox: subject **Set up your Northwind account**, from Northwind IT. Open the link, click **Click here to proceed**, set a password. Keycloak shows **Account updated**, with a link back to Nora's account page.

Point to make: nobody ever knew Nora's password, and the app got her the moment HR did.

## Demo 2: mover

Story: Bob Martin moves from Engineering to Sales as an Account Executive under Marcus Hill.

1. Change Bob's row:

   ```
   bob.martin,Bob,Martin,sales,Account Executive,marcus.hill,,active
   ```

2. `terraform -chdir=terraform/keycloak apply`: Bob's user (attributes) and group membership change in place.
3. `npm run apply`:

   ```
     ~ mover   bob.martin       title: Software Engineer → Account Executive; department: EPD → Sales; manager: alice.chen → marcus.hill
     ~ group   EPD              remove bob.martin
     ~ group   Sales            add bob.martin
   Plan: 1 mover, 2 groups.
   ```

4. The audit log reads `update User bob.martin: title: Software Engineer → Account Executive; department: EPD → Sales; manager: alice.chen → marcus.hill`, and `update Group EPD: removed bob.martin`.

Point to make: a mover keeps nothing from the old job. That is how access creep is prevented.

## Demo 3: leaver

Story: Ruth Cole (IT Support, `it-admin` role) leaves.

1. Set her `status` to `leaver`:

   ```
   ruth.cole,Ruth,Cole,ga,IT Support Specialist,erin.walsh,it-admin,leaver
   ```

2. `terraform -chdir=terraform/keycloak apply`:

   ```
     # keycloak_user.staff["ruth.cole"] will be updated in-place      (enabled = false)
     # keycloak_user_groups.staff["ruth.cole"] will be updated in-place
     # keycloak_user_roles.extra["ruth.cole"] will be destroyed
   ```

3. `npm run apply`:

   ```
     - leaver  ruth.cole        deactivate; roles: employee, it-admin → ∅  + sign out of Keycloak
     ~ group   G&A              remove ruth.cole
   ...
     ✓ leaver  ruth.cole: signed out of every Keycloak session
   ```

4. Directory: Ruth is greyed out, **inactive**, no groups, no roles. The account still exists, for audit.

Optional: sign in as Ruth to the OAuth playground (project 3) before step 2. After step 3, refresh: her session is gone.

Undo for the next take (rehire): set `status` back to `active`, apply, and `npm run apply` shows `+ rehire ruth.cole reactivate; roles: ∅ → employee, it-admin`.

## Demo 4: only the right token gets in

```powershell
$scim = 'http://localhost:3002/scim/v2'

# No token
Invoke-RestMethod "$scim/Users"
# -> 401 {"detail":"Bearer token required"}

# A real Keycloak token, but from another realm and client
# (needs the lab's variables: ..\iam-lab\scripts\load-env.ps1)
$t = (Invoke-RestMethod -Method Post "$env:KEYCLOAK_URL/realms/master/protocol/openid-connect/token" `
      -Body @{ grant_type='client_credentials'; client_id=$env:KEYCLOAK_CLIENT_ID; client_secret=$env:KEYCLOAK_CLIENT_SECRET }).access_token
Invoke-RestMethod "$scim/Users" -Headers @{ Authorization = "Bearer $t" }
# -> 401 Invalid access token

# The jml-sync token: works
$e = Get-Content .env | ConvertFrom-StringData
$t = (Invoke-RestMethod -Method Post "$($e.KEYCLOAK_ISSUER)/protocol/openid-connect/token" `
      -Body @{ grant_type='client_credentials'; client_id=$e.JML_CLIENT_ID; client_secret=$e.JML_CLIENT_SECRET }).access_token
(Invoke-RestMethod "$scim/Users?filter=userName eq `"bob.martin`"" -Headers @{ Authorization = "Bearer $t" }).Resources |
  Select-Object userName, title, active
```

Paste the token into [jwt.io](https://jwt.io) (lab token, expires in 5 minutes) to show `aud: https://scim.gilbertobi.com` and `scope: scim`.

## Demo 5 (optional): Okta provisions to the same app

Needs the app on `https://scim.gilbertobi.com` (see the README: `docker compose up -d --build` and the tunnel hostname).

1. Okta admin console > **Applications** > **Create App Integration** > **SAML 2.0**. Name it "Northwind Directory". Single sign-on URL and audience can be `https://scim.gilbertobi.com/` (sign-in isn't part of this demo).
2. **General** > **App Settings** > **Edit** > Provisioning: **SCIM**. Save.
3. **Provisioning** > **Integration**: SCIM connector base URL `https://scim.gilbertobi.com/scim/v2`, unique identifier field `userName`, actions: Import New Users and Profile Updates, Push New Users, Push Profile Updates, Push Groups. Authentication mode **HTTP Header**, token = the `okta=` value in `.env`. **Test Connector Configuration**, then Save.
4. **Provisioning** > **To App**: enable Create Users, Update User Attributes, Deactivate Users.
5. **Assignments**: assign group `nw-role-employee` (the 5 pilot users). **Push Groups**: push `nw-dept-epd`.

The directory page gets an **okta** tab. Suspend a pilot user in Okta and watch `active` flip in the audit log, with actor `okta`.

Entra ID works the same way (Enterprise applications > New application > Create your own > Provisioning > Automatic, tenant URL `https://scim.gilbertobi.com/scim/v2`, secret token = the `entra=` value). Entra ID runs provisioning on a 40-minute cycle; use **Provision on demand** for the video. I haven't tested Okta or Entra ID against this server live yet, so expect to adjust these steps on the first run.

## Reset

```powershell
# jml-scim: stop npm run dev, then
Remove-Item -Recurse data      # empty app; npm run apply reloads it
# iam-lab: git checkout hr/employees.csv; terraform -chdir=terraform/keycloak apply
```
