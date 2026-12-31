[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = "High")]
param(
  [switch]$Archive,
  [switch]$ArchiveOperationRenders,
  [ValidateRange(1, 3650)]
  [int]$MinimumAgeDays = 14,
  [string]$ArchiveRoot = (Join-Path ([Environment]::GetFolderPath("Desktop")) "Springhues-本地产物归档")
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..")).TrimEnd('\')
$artifactRoot = [IO.Path]::GetFullPath((Join-Path $projectRoot "artifacts")).TrimEnd('\')
$archiveRootResolved = [IO.Path]::GetFullPath($ArchiveRoot).TrimEnd('\')
$cutoff = (Get-Date).AddDays(-$MinimumAgeDays)

if (-not (Test-Path -LiteralPath $artifactRoot -PathType Container)) {
  Write-Output "No artifacts directory exists."
  exit 0
}
if ($archiveRootResolved.StartsWith($projectRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
  throw "ArchiveRoot must be outside the project workspace: $archiveRootResolved"
}

$exactNames = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
@(
  "archive-download-render",
  "archive-picker-render",
  "steam-scroll-preview",
  "deploy-verification",
  "daily",
  "top-layout-preview",
  "messages-implementation",
  "game-blue-preview"
) | ForEach-Object { $null = $exactNames.Add($_) }

function Test-LocalArtifactName {
  param([string]$Name)
  return $exactNames.Contains($Name) -or
    $Name -match '^template-alignment-\d+$' -or
    $Name -match '^\d{4}-\d{2}-\d{2}-render$' -or
    $Name -match '^qa-edge-profile(?:-\d+)?$' -or
    $Name -match '^edge-profile(?:-\d+|-[a-z0-9]+)?$' -or
    $Name -match '^portal-redesign-\d+$'
}

function Assert-SafeArtifactPath {
  param([string]$Path)
  $resolved = [IO.Path]::GetFullPath($Path)
  if (-not $resolved.StartsWith($artifactRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing to operate outside artifacts: $resolved"
  }
}

$candidates = @()
foreach ($directory in Get-ChildItem -LiteralPath $artifactRoot -Force -Directory) {
  if ($directory.Name -eq "operations") { continue }
  if ((Test-LocalArtifactName -Name $directory.Name) -and $directory.LastWriteTime -lt $cutoff) {
    $candidates += $directory
  }
}

if ($ArchiveOperationRenders) {
  $operationsRoot = Join-Path $artifactRoot "operations"
  if (Test-Path -LiteralPath $operationsRoot -PathType Container) {
    foreach ($directory in Get-ChildItem -LiteralPath $operationsRoot -Force -Directory) {
      if ($directory.Name -match '^\d{4}-\d{2}-\d{2}-render$' -and $directory.LastWriteTime -lt $cutoff) {
        $candidates += $directory
      }
    }
  }
}

$report = foreach ($directory in $candidates) {
  $measure = Get-ChildItem -LiteralPath $directory.FullName -File -Recurse -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum
  [PSCustomObject]@{
    Path = $directory.FullName
    LastWriteTime = $directory.LastWriteTime
    Files = $measure.Count
    SizeMB = [math]::Round($measure.Sum / 1MB, 2)
  }
}

if (-not $Archive) {
  if (-not $report) {
    Write-Output "No eligible local artifacts older than $MinimumAgeDays days."
  } else {
    $report | Sort-Object SizeMB -Descending | Format-Table -AutoSize
    $total = $report | Measure-Object Files, SizeMB -Sum
    Write-Output "Audit only. Re-run with -Archive to copy, verify, and remove these directories."
  }
  exit 0
}

if (-not $candidates) {
  Write-Output "No eligible local artifacts to archive."
  exit 0
}

$batchRoot = Join-Path $archiveRootResolved (Get-Date -Format "yyyyMMdd-HHmmss")
$results = @()
foreach ($directory in $candidates) {
  Assert-SafeArtifactPath -Path $directory.FullName
  $relative = [IO.Path]::GetRelativePath($artifactRoot, $directory.FullName)
  $destination = Join-Path $batchRoot $relative
  if (Test-Path -LiteralPath $destination) {
    throw "Archive destination already exists: $destination"
  }
  if (-not $PSCmdlet.ShouldProcess($directory.FullName, "Archive to $destination")) { continue }

  New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
  Copy-Item -LiteralPath $directory.FullName -Destination $destination -Recurse -Force

  $sourceFiles = @(Get-ChildItem -LiteralPath $directory.FullName -File -Recurse -Force)
  $destinationFiles = @(Get-ChildItem -LiteralPath $destination -File -Recurse -Force)
  if ($sourceFiles.Count -ne $destinationFiles.Count) {
    throw "Archive verification failed for ${relative}: file count mismatch"
  }
  foreach ($sourceFile in $sourceFiles) {
    $fileRelative = [IO.Path]::GetRelativePath($directory.FullName, $sourceFile.FullName)
    $destinationFile = Join-Path $destination $fileRelative
    if (-not (Test-Path -LiteralPath $destinationFile -PathType Leaf)) {
      throw "Archive verification failed; file missing: $destinationFile"
    }
    if ((Get-FileHash -LiteralPath $sourceFile.FullName -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $destinationFile -Algorithm SHA256).Hash) {
      throw "Archive verification failed; hash mismatch: $fileRelative"
    }
  }

  Remove-Item -LiteralPath $directory.FullName -Recurse -Force
  $results += [PSCustomObject]@{ Source = $directory.FullName; Archive = $destination; Files = $sourceFiles.Count }
}

New-Item -ItemType Directory -Path $batchRoot -Force | Out-Null
$results | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $batchRoot "archive-log.json") -Encoding UTF8
$results | Format-Table -AutoSize

$archivedFiles = ($results | Measure-Object Files -Sum).Sum
try {
  & node (Join-Path $projectRoot "scripts\sync-admin-logs.mjs") --kind=maintenance --record-cleanup --directories=$($results.Count) --files=$archivedFiles --push
  if ($LASTEXITCODE -ne 0) { Write-Warning "Admin maintenance log sync failed; the local operation record was retained." }
} catch {
  Write-Warning "Admin maintenance log sync failed; the local operation record was retained: $($_.Exception.Message)"
}
