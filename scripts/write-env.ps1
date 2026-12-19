# Builds this app's .env from the Northwind Lab's Terraform output (jml_env),
# plus two random static tokens for Okta and Entra ID provisioning.
#
#   .\scripts\write-env.ps1                              # lab in ..\iam-lab
#   .\scripts\write-env.ps1 -LabPath C:\Users\Admin\iam-lab
param(
  [string] $LabPath = (Join-Path $PSScriptRoot '..\..\iam-lab'),
  [switch] $Force
)
$ErrorActionPreference = 'Stop'

$envFile = Join-Path $PSScriptRoot '..\.env'
if ((Test-Path $envFile) -and -not $Force) {
  throw ".env already exists. Use -Force to overwrite it (this also makes new static tokens)."
}
if (-not (Test-Path (Join-Path $LabPath 'terraform\keycloak'))) { throw "No iam-lab at $LabPath. Pass -LabPath." }

# Terraform needs the lab's .env (Keycloak provider credentials, Brevo key).
. (Join-Path $LabPath 'scripts\load-env.ps1')
$out = terraform "-chdir=$(Join-Path $LabPath 'terraform\keycloak')" output -raw jml_env
if ($LASTEXITCODE -ne 0 -or -not $out) { throw "No jml_env output. Apply terraform/keycloak in the lab first." }

function New-Token { -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 48 | ForEach-Object { [char]$_ }) }

$lines = @(
  '# Written by scripts/write-env.ps1. Never commit this file.'
  'PORT=3002'
  'SCIM_DB=data/scim.db'
  'SCIM_URL=http://localhost:3002/scim/v2'
  "SCIM_TOKENS=okta=$(New-Token),entra=$(New-Token)"
  ''
  '# --- from terraform output jml_env ---'
) + ($out -split "`r?`n" | Where-Object { $_ })

Set-Content -Path $envFile -Value $lines -Encoding ascii
Write-Host "Wrote $((Resolve-Path $envFile).Path)"
