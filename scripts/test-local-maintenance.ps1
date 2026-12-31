# Run only a copy of the maintenance script against a fresh, isolated fixture.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$sandbox = [IO.Directory]::CreateTempSubdirectory('springhues-maintenance-')
$project = Join-Path $sandbox.FullName 'repo'
$archive = Join-Path $sandbox.FullName 'archive'
$operations = Join-Path $project 'artifacts/operations'
$scriptPath = Join-Path $project 'scripts/local-maintenance.ps1'
$old = (Get-Date).AddDays(-45)
$mockCalls = [Collections.Generic.List[string]]::new()
function node {
  if ($args[0] -ne (Join-Path $project 'scripts\sync-admin-logs.mjs')) { throw "Unexpected invocation: $args" }
  if ($args -contains '--push' -or $args -notcontains '--record-cleanup' -or (Get-Location).Path -ne $project) { throw "Expected a local-only cleanup record in the fixture." }
  $mockCalls.Add($args -join ' ')
  $global:LASTEXITCODE = 0
}

function Write-FixtureFile([string]$Path, [string]$Content) {
  $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Path))
  [IO.File]::WriteAllText($Path, $Content)
  [IO.File]::SetLastWriteTime($Path, $old)
}

try {
  $null = [IO.Directory]::CreateDirectory((Split-Path -Parent $scriptPath))
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'local-maintenance.ps1') -Destination $scriptPath
  $gameIndex = Join-Path $project 'data/index.json'
  Write-FixtureFile $gameIndex '{"editions":[{"date":"2001-02-09"},{"date":"2001-02-03"}]}'
  Write-FixtureFile (Join-Path $project 'data/minsheng/index.json') '{"editions":[{"date":"2001-02-02"}]}'
  # 2 and 3 are indexed, 8 is a gap. Other dates predate both retained windows.
  $dates = @{}
  foreach ($day in 1..9) {
    $date = if ($day -in 2,3,8) { "2001-02-0$day" } else { "2001-01-0$day" }
    $dates[$day] = $date
    $render = Join-Path $operations "$date-render"
    Write-FixtureFile (Join-Path $render 'game.html') $date
    Write-FixtureFile (Join-Path $render 'assets/header.png') 'image'
    Write-FixtureFile (Join-Path $render 'assets/visual.json') '{}'
    Write-FixtureFile (Join-Path $render 'evidence.jsonl') '{}'
    Write-FixtureFile (Join-Path $operations "$date-readiness.json") '{}'
    $state = @{
      date = $date; stage = 'published'; runs = @(@{status = 'complete'})
      channels = @{
        game = @{status = 'published'; published = $true}
        minsheng = @{status = 'published'; published = $true}
      }
    }
    if ($day -eq 4) { $state.channels.game.published = $false }
    if ($day -eq 5) { $state.runs[0].status = 'running' }
    if ($day -eq 6) { Write-FixtureFile (Join-Path $operations "$date-run-lease.json") '{}' }
    if ($day -eq 7) { Write-FixtureFile (Join-Path $operations "$date-state-write.lock") '' }
    if ($day -ne 9) {
      Write-FixtureFile (Join-Path $operations "$date-run-state.json") ($state | ConvertTo-Json -Depth 6)
    }
    [IO.Directory]::SetLastWriteTime($render, $old)
  }
  $proofs = @(Get-ChildItem -LiteralPath $operations -Recurse -File | Where-Object Extension -in '.json', '.jsonl')
  $options = @{ ArchiveRoot = $archive; ArchiveOperationRenders = $true }
  $preview = & $scriptPath @options | Out-String -Width 500
  if ($preview -notmatch '2001-01-01-render' -or $preview -match '2001-0[12]-0[2-9]-render') { throw $preview }
  & $scriptPath @options -Archive -WhatIf | Out-Null
  if ((Test-Path -LiteralPath $archive) -or $mockCalls.Count) { throw 'Preview changed the archive or recorded a cleanup' }
  $index = [IO.File]::ReadAllText($gameIndex)
  Write-FixtureFile $gameIndex '{'
  & $scriptPath @options -Archive -Confirm:$false -WarningAction SilentlyContinue | Out-Null
  if ((Test-Path -LiteralPath $archive) -or $mockCalls.Count) { throw 'Malformed index allowed archiving' }
  Write-FixtureFile $gameIndex $index
  & $scriptPath @options -Archive -Confirm:$false | Out-Null
  if ($mockCalls.Count -ne 1 -or $mockCalls[0] -notmatch '--files=2\b') { throw "Unexpected archived file count: $mockCalls" }
  foreach ($proof in $proofs) {
    if (!(Test-Path -LiteralPath $proof.FullName -PathType Leaf)) { throw "Missing proof: $($proof.FullName)" }
  }
  foreach ($day in 1..9) {
    foreach ($file in 'game.html', 'assets/header.png') {
      $path = Join-Path $operations "$($dates[$day])-render/$file"
      if ((Test-Path -LiteralPath $path) -ne ($day -ne 1)) { throw "Unexpected retention: $path" }
    }
  }
  $copies = @(Get-ChildItem -LiteralPath $archive -File -Recurse | Where-Object Name -ne 'archive-log.json')
  if ($copies.Count -ne 2 -or $copies.Extension -contains '.json') { throw 'Archived non-render files' }
  Write-Output "Maintenance fixture passed. Protected both indexes, incomplete runs, locks, leases and $($proofs.Count) evidence files."
} finally {
  $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd([IO.Path]::DirectorySeparatorChar)
  if ($sandbox.Parent.FullName -ne $tempRoot -or !$sandbox.Name.StartsWith('springhues-maintenance-') -or $sandbox.LinkType) {
    throw "Unexpected fixture path: $($sandbox.FullName)"
  }
  Remove-Item -LiteralPath $sandbox.FullName -Recurse -Force
}
