# ASTRYX Windows Installer (PowerShell & CMD)
# PowerShell:
#   irm https://raw.githubusercontent.com/Ronyeel/astryx/main/scripts/install.ps1 | iex
# CMD:
#   powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/Ronyeel/astryx/main/scripts/install.ps1 | iex"
#
# Optional environment variables:
#   $env:ASTRYX_VERSION = "v0.1.0"  Install a specific release tag (default: latest)
#   $env:ASTRYX_SILENT  = "1"       Run silent unattended installation

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Repo = 'Ronyeel/astryx'
$Version = if ($env:ASTRYX_VERSION) { $env:ASTRYX_VERSION } else { 'latest' }
$Silent = ($env:ASTRYX_SILENT -eq '1')

$ApiUrl = if ($Version -eq 'latest') {
  "https://api.github.com/repos/$Repo/releases/latest"
} else {
  "https://api.github.com/repos/$Repo/releases/tags/$Version"
}

Write-Host "Fetching ASTRYX release metadata ($Version)..." -ForegroundColor Cyan

$Headers = @{
  'Accept'     = 'application/vnd.github+json'
  'User-Agent' = 'astryx-installer'
}

try {
  $Release = Invoke-RestMethod -Uri $ApiUrl -Headers $Headers -Method Get
} catch {
  $StatusCode = $_.Exception.Response.StatusCode.value__
  if ($StatusCode -eq 404) {
    Write-Error "No published GitHub release found for $Repo ($Version). Publish a release tag (e.g. v0.1.0) first, or build from source with 'pnpm tauri:build'."
  } else {
    Write-Error "Failed to query GitHub Releases API: $($_.Exception.Message)"
  }
  exit 1
}

$Arch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()
$ArchPattern = if ($Arch -eq 'arm64') { 'arm64|aarch64' } else { 'x64|x86_64|amd64' }

$Assets = @($Release.assets)
$InstallerAsset = $Assets | Where-Object { $_.name -match 'setup\.exe$' -and $_.name -match $ArchPattern } | Select-Object -First 1
if (-not $InstallerAsset) {
  $InstallerAsset = $Assets | Where-Object { $_.name -match 'setup\.exe$' } | Select-Object -First 1
}
if (-not $InstallerAsset) {
  $InstallerAsset = $Assets | Where-Object { $_.name -match '\.msi$' -and $_.name -match $ArchPattern } | Select-Object -First 1
}
if (-not $InstallerAsset) {
  $InstallerAsset = $Assets | Where-Object { $_.name -match '\.msi$' } | Select-Object -First 1
}
if (-not $InstallerAsset) {
  $InstallerAsset = $Assets | Where-Object { $_.name -match '\.exe$' -and $_.name -notmatch '\.sig$' } | Select-Object -First 1
}

if (-not $InstallerAsset) {
  Write-Error "Could not find a Windows installer (.exe or .msi) in release $($Release.tag_name)."
  exit 1
}

$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("astryx-install-" + [System.Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null
$InstallerPath = Join-Path $TempDir $InstallerAsset.name

try {
  Write-Host "Downloading ASTRYX $($Release.tag_name) ($($InstallerAsset.name))..." -ForegroundColor Cyan
  Invoke-WebRequest -Uri $InstallerAsset.browser_download_url -OutFile $InstallerPath -UseBasicParsing

  if (-not (Test-Path $InstallerPath) -or (Get-Item $InstallerPath).Length -eq 0) {
    throw 'Downloaded installer file is empty.'
  }

  Write-Host 'Launching ASTRYX installer...' -ForegroundColor Cyan
  if ($InstallerAsset.name -match '\.msi$') {
    $MsiArgs = if ($Silent) { @('/i', $InstallerPath, '/qn', '/norestart') } else { @('/i', $InstallerPath) }
    $Proc = Start-Process -FilePath 'msiexec.exe' -ArgumentList $MsiArgs -Wait -PassThru
  } else {
    $ExeArgs = if ($Silent) { @('/S') } else { @() }
    $Proc = if ($ExeArgs.Count -gt 0) {
      Start-Process -FilePath $InstallerPath -ArgumentList $ExeArgs -Wait -PassThru
    } else {
      Start-Process -FilePath $InstallerPath -Wait -PassThru
    }
  }

  if ($Proc.ExitCode -ne 0) {
    throw "Installer exited with code $($Proc.ExitCode)."
  }

  Write-Host "ASTRYX $($Release.tag_name) installed successfully." -ForegroundColor Green
} finally {
  Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue
}
