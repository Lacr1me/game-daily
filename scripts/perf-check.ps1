param(
  [switch]$RunChecks
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..")).TrimEnd('\')

function Measure-Directory {
  param([string]$Name)
  $path = Join-Path $projectRoot $Name
  if (-not (Test-Path -LiteralPath $path -PathType Container)) {
    return [PSCustomObject]@{ name = $Name; files = 0; sizeMB = 0 }
  }
  $measure = Get-ChildItem -LiteralPath $path -File -Recurse -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum
  return [PSCustomObject]@{
    name = $Name
    files = $measure.Count
    sizeMB = [math]::Round($measure.Sum / 1MB, 2)
  }
}

$gitTimer = [Diagnostics.Stopwatch]::StartNew()
$gitStatus = @(& git -C $projectRoot status --short --branch 2>&1)
$gitTimer.Stop()

$checks = @()
if ($RunChecks) {
  foreach ($check in @(
    @{ name = "test-site"; script = "scripts/test-site.mjs" },
    @{ name = "test-daily-operations"; script = "scripts/test-daily-operations.mjs" },
    @{ name = "build-site"; script = "scripts/build-site.mjs" }
  )) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $output = @(& node (Join-Path $projectRoot $check.script) 2>&1)
    $exitCode = $LASTEXITCODE
    $timer.Stop()
    $checks += [PSCustomObject]@{
      name = $check.name
      exitCode = $exitCode
      elapsedMs = $timer.ElapsedMilliseconds
      output = $output -join "`n"
    }
  }
}

$allFiles = Get-ChildItem -LiteralPath $projectRoot -File -Recurse -Force -ErrorAction SilentlyContinue
$result = [ordered]@{
  measuredAt = (Get-Date).ToString("o")
  projectRoot = $projectRoot
  totalFiles = $allFiles.Count
  totalSizeMB = [math]::Round((($allFiles | Measure-Object Length -Sum).Sum / 1MB), 2)
  directories = @("artifacts", ".git", ".tools", "dist", "downloads") | ForEach-Object { Measure-Directory -Name $_ }
  gitStatusMs = $gitTimer.ElapsedMilliseconds
  gitStatus = $gitStatus
  checks = $checks
}

$result | ConvertTo-Json -Depth 8
