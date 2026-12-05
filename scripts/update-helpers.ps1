# Pure process matching is also used by the updater's non-destructive tests.
function Test-MakAppProcess($Process) {
  return $Process.Name -in @('mrmak-workspace.exe', 'mrmak-desktop.exe')
}
function Test-MakAncestor($Processes, [int]$CurrentId) {
  $taskSeen = @{}
  while ($CurrentId -gt 0 -and -not $taskSeen.ContainsKey($CurrentId)) {
    $taskSeen[$CurrentId] = $true
    $taskParent = $Processes | Where-Object { $_.ProcessId -eq $CurrentId } | Select-Object -First 1
    if (-not $taskParent) { return $false }
    if (Test-MakAppProcess $taskParent) { return $true }
    $CurrentId = [int]$taskParent.ParentProcessId
  }
  return $false
}
function Get-MakUpdateProcesses($Processes, [string[]]$InstallDirectories) {
  foreach ($taskProcess in $Processes) {
    if (Test-MakAppProcess $taskProcess) { $taskProcess; continue }
    if ($taskProcess.Name -ne 'node.exe' -or -not $taskProcess.ExecutablePath) { continue }
    foreach ($taskDirectory in $InstallDirectories) {
      if ($taskDirectory -and $taskProcess.ExecutablePath.StartsWith($taskDirectory.TrimEnd('\') + '\runtime\', [StringComparison]::OrdinalIgnoreCase)) { $taskProcess; break }
    }
  }
}
function Get-MakInstallDirectory {
  foreach ($taskRegistry in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*')) {
    $taskInstallEntry = Get-ItemProperty -Path $taskRegistry -ErrorAction SilentlyContinue |
      Where-Object { $_.DisplayName -eq 'Mr. Mak Workspace' -and $_.InstallLocation } | Select-Object -First 1
    # The NSIS installer records InstallLocation wrapped in quotes.
    if ($taskInstallEntry) { return [IO.Path]::GetFullPath($taskInstallEntry.InstallLocation.Trim().Trim('"')) }
  }
  return (Join-Path $env:LOCALAPPDATA 'Mr. Mak Workspace')
}
# Waits until Mr. Mak and its service have quit, installs the built setup and starts
# the app on the repository. Used by Setup.ps1 -Mode Update and install-update.ps1.
# Never kills processes. With -WaitSeconds, gives up (installing nothing) after that long.
function Install-MakBuild([string]$Setup, [string]$InstallDirectory, [string]$Repo, [int]$WaitSeconds = 0) {
  # The silent installer closes a running app without asking, and agents may
  # still be working in it. Wait until the owner quits Mr. Mak and its service.
  $taskInstallDirectories = @($InstallDirectory)
  # Include custom installations already running, even if their service takes
  # a moment to exit after the native window disappears.
  foreach ($taskProcess in @(Get-CimInstance Win32_Process -ErrorAction Stop)) {
    if ((Test-MakAppProcess $taskProcess) -and $taskProcess.ExecutablePath) {
      $taskInstallDirectories += Split-Path -Parent $taskProcess.ExecutablePath
    }
  }
  $taskRunning = {
    return @(Get-MakUpdateProcesses @(Get-CimInstance Win32_Process -ErrorAction Stop) $taskInstallDirectories).Count -gt 0
  }
  if (& $taskRunning) {
    Write-Host 'Finish active agent tasks, then choose Quit from the Mr. Mak tray menu. Setup continues by itself.'
    $taskDeadline = (Get-Date).AddSeconds($WaitSeconds)
    while (& $taskRunning) {
      if ($WaitSeconds -gt 0 -and (Get-Date) -gt $taskDeadline) { throw 'Mr. Mak did not quit, so nothing was installed.' }
      Start-Sleep -Seconds 2
    }
  }
  Write-Host ('Installing ' + (Split-Path -Leaf $Setup))
  # NSIS requires /D to be last and unquoted, including paths with spaces.
  $taskInstaller = Start-Process -FilePath $Setup -ArgumentList @('/S', ('/D=' + $InstallDirectory)) -WindowStyle Hidden -Wait -PassThru
  if ($taskInstaller.ExitCode -ne 0) { throw ('The installer stopped with code ' + $taskInstaller.ExitCode + '. Run ' + $Setup + ' to see its message.') }
  Write-Host 'Installed. Starting Mr. Mak.'
  $taskApp = Join-Path $InstallDirectory 'mrmak-workspace.exe'
  if (-not (Test-Path -LiteralPath $taskApp)) { throw ('The installed app was not found in ' + $InstallDirectory + '. Open the installer to inspect its destination.') }
  Start-Process -FilePath $taskApp -ArgumentList @('--repo', ('"' + $Repo + '"')) -WorkingDirectory $Repo -WindowStyle Hidden
}
