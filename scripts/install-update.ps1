# Installs an update Mr. Mak built (desktop/service/updates.mjs). The app starts this
# outside its own process tree, then this asks the app to quit, waits for it, runs
# the installer and starts the app again. Everything goes to the update log; its
# last line tells the restarted app whether the install finished.
param([Parameter(Mandatory)][string]$Installer, [Parameter(Mandatory)][string]$Repo, [Parameter(Mandatory)][string]$Log)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'update-helpers.ps1')
Add-Content -LiteralPath $Log -Value ("`n=== Install " + (Get-Date -Format o) + ' ===')
try {
  $taskInstallDirectory = Get-MakInstallDirectory
  $taskApp = Join-Path $taskInstallDirectory 'mrmak-workspace.exe'
  # A second launch with --quit asks the running instance to quit.
  if (Test-Path -LiteralPath $taskApp) { Start-Process -FilePath $taskApp -ArgumentList '--quit' -WindowStyle Hidden }
  Install-MakBuild $Installer $taskInstallDirectory $Repo 300 *>&1 | ForEach-Object { Add-Content -LiteralPath $Log -Value "$_" }
  Add-Content -LiteralPath $Log -Value 'MRMAK-UPDATE-INSTALLED'
} catch {
  Add-Content -LiteralPath $Log -Value ('Install failed: ' + $_.Exception.Message)
  exit 1
}
