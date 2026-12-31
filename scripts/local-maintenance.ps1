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
$operationsRoot = Join-Path $artifactRoot "operations"

if (-not (Test-Path -LiteralPath $artifactRoot -PathType Container)) {
  Write-Output "No artifacts directory exists."
  exit 0
}
if ($archiveRootResolved -eq $projectRoot -or $archiveRootResolved.StartsWith($projectRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
  throw "ArchiveRoot must be outside the project workspace: $archiveRootResolved"
}
if ((Get-Item -LiteralPath $artifactRoot -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
  throw "Refusing to archive through a linked artifacts directory."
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
  if (-not $resolved.StartsWith($artifactRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing to operate outside artifacts: $resolved"
  }
}

# Never infer expiration from file age alone. Publication dates can be nonconsecutive
# and the two channels do not necessarily retain the same dates.
function Test-EligibleOperationRender {
  param([IO.DirectoryInfo]$Directory)
  if ($Directory.Parent.FullName -ne $operationsRoot -or $Directory.Name -notmatch '^(\d{4}-\d{2}-\d{2})-render$') { return $false }
  $date = $Matches[1]
  try {
    $renderDate = [datetime]::ParseExact($date, 'yyyy-MM-dd', [cultureinfo]::InvariantCulture)
    foreach ($index in 'data/index.json', 'data/minsheng/index.json') {
      $manifest = Get-Content -LiteralPath (Join-Path $projectRoot $index) -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($manifest.editions -isnot [array] -or !$manifest.editions.Count) { return $false }
      foreach ($edition in $manifest.editions) {
        # Only dates strictly before both windows can leave operations, including gaps and backfills.
        $retainedDate = [datetime]::ParseExact($edition.date, 'yyyy-MM-dd', [cultureinfo]::InvariantCulture)
        if ($renderDate -ge $retainedDate) { return $false }
      }
    }
    $statePath = Join-Path $operationsRoot "$date-run-state.json"
    if (!(Test-Path -LiteralPath $statePath -PathType Leaf)) { return $false }
    $state = Get-Content -LiteralPath $statePath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($state.date -ne $date -or $state.stage -ne 'published' -or !$state.runs.Count) { return $false }
    foreach ($channel in 'game', 'minsheng') {
      $record = $state.channels.$channel
      if ($record.published -isnot [bool] -or !$record.published -or $record.status -ne 'published') { return $false }
    }
    foreach ($run in $state.runs) {
      if ($run.status -notin 'complete', 'failed') { return $false }
    }
    return $state.runs[-1].status -eq 'complete' -and
      !(Test-Path -LiteralPath (Join-Path $operationsRoot "$date-run-lease.json")) -and
      !(Test-Path -LiteralPath (Join-Path $operationsRoot "$date-state-write.lock"))
  } catch {
    Write-Warning "Keeping $date render because its archive or state cannot be verified: $($_.Exception.Message)"
    return $false
  }
}

function Get-ArchiveFiles {
  param([IO.DirectoryInfo]$Directory)
  $files = Get-ChildItem -LiteralPath $Directory.FullName -File -Recurse -Force
  if ($Directory.Parent.FullName -ne $operationsRoot) { return $files }
  # Never move JSON/JSONL proofs, including those nested alongside the rendered files.
  $files | Where-Object {
    $_.Extension -in '.html', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.svg' -and
    $_.LastWriteTime -lt $cutoff -and !($_.Attributes -band [IO.FileAttributes]::ReparsePoint)
  }
}

$candidates = @()
foreach ($directory in Get-ChildItem -LiteralPath $artifactRoot -Force -Directory) {
  if ($directory.Name -eq "operations" -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
  if ((Test-LocalArtifactName -Name $directory.Name) -and $directory.LastWriteTime -lt $cutoff) {
    $candidates += $directory
  }
}

if ($ArchiveOperationRenders) {
  if (Test-Path -LiteralPath $operationsRoot -PathType Container) {
    if ((Get-Item -LiteralPath $operationsRoot -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
      throw "Refusing to archive through a linked operations directory."
    }
    foreach ($directory in Get-ChildItem -LiteralPath $operationsRoot -Force -Directory) {
      if (!($directory.Attributes -band [IO.FileAttributes]::ReparsePoint) -and
          $directory.LastWriteTime -lt $cutoff -and (Test-EligibleOperationRender $directory) -and
          @(Get-ArchiveFiles $directory).Count) {
        $candidates += $directory
      }
    }
  }
}

$report = foreach ($directory in $candidates) {
  $measure = Get-ArchiveFiles $directory | Measure-Object Length -Sum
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
    Write-Output "Audit only. Re-run with -Archive to copy, verify, and remove eligible files."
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

  $operation = $directory.Parent.FullName -eq $operationsRoot
  if ($operation -and !(Test-EligibleOperationRender $directory)) { continue }
  $sourceFiles = @(Get-ArchiveFiles $directory)
  if ($operation) {
    if (!$sourceFiles.Count) { continue }
    foreach ($sourceFile in $sourceFiles) {
      $copy = Join-Path $destination ([IO.Path]::GetRelativePath($directory.FullName, $sourceFile.FullName))
      New-Item -ItemType Directory -Path (Split-Path -Parent $copy) -Force | Out-Null
      Copy-Item -LiteralPath $sourceFile.FullName -Destination $copy
    }
  } else {
    New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
    Copy-Item -LiteralPath $directory.FullName -Destination $destination -Recurse -Force
  }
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

  if ($operation) {
    if (!(Test-EligibleOperationRender $directory)) { throw "Retention changed, keeping source: $relative" }
    foreach ($sourceFile in $sourceFiles) {
      Assert-SafeArtifactPath -Path $sourceFile.FullName
      Remove-Item -LiteralPath $sourceFile.FullName -Force
    }
  } else {
    Remove-Item -LiteralPath $directory.FullName -Recurse -Force
  }
  $results += [PSCustomObject]@{ Source = $directory.FullName; Archive = $destination; Files = $sourceFiles.Count }
}

if (!$results.Count) { return }
New-Item -ItemType Directory -Path $batchRoot -Force | Out-Null
$results | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $batchRoot "archive-log.json") -Encoding UTF8
$results | Format-Table -AutoSize

$archivedFiles = ($results | Measure-Object Files -Sum).Sum
Push-Location -LiteralPath $projectRoot
try {
  # Archiving locally does not authorize uploading historical maintenance logs.
  & node (Join-Path $projectRoot "scripts\sync-admin-logs.mjs") --kind=maintenance --record-cleanup --directories=$($results.Count) --files=$archivedFiles | Out-Null
  if ($LASTEXITCODE -ne 0) { Write-Warning "Could not verify local maintenance logging. Check archive-log.json." }
} catch {
  Write-Warning "Could not verify local maintenance logging. Check archive-log.json. $($_.Exception.Message)"
} finally {
  Pop-Location
}
