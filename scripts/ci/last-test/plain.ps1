# The installed app on a fresh Windows, used only as a person can: nothing
# reaches into it here. Each part writes one line, and a part that fails does
# not stop the ones after it. Ends with an error when any of them failed.
#   -Tested  the tree the installer was built from (its own checks are used)
#   -Only    just the parts whose name matches
#   -Want    the version that must be shown, when it is known (1.0.0)
param([Parameter(Mandatory = $true)][string]$Tested, [string]$Want, [string]$Only, [int]$Scaled = 100)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$app = $env:ZOOD_APP
$out = Join-Path $env:RUNNER_TEMP 'plain'
New-Item -ItemType Directory -Force $out | Out-Null
$sample = Join-Path $Tested 'tests/fixtures/layers/layers.pdf'
$script:lines = @()
function Part($name, [scriptblock]$what) {
  if ($Only -and $name -notmatch $Only) { return }
  Write-Host "::group::$name"
  try { $global:LASTEXITCODE = 0; & $what; if ($LASTEXITCODE) { throw "it ended with $LASTEXITCODE" }; $line = "ok      $name" }
  catch { $line = "FAILED  ${name}: $($_.Exception.Message)" }
  Write-Host '::endgroup::'; Write-Host $line; $script:lines += $line
  # ask-check.ps1 may start a copy of its own (warraq-desktop-ask), which would take the next start over.
  Get-Process 'warraq-desktop*' -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep -Seconds 3
}
function Fresh { Remove-Item "$env:APPDATA\app.warraq.desktop", "$env:LOCALAPPDATA\app.warraq.desktop" -Recurse -Force -ErrorAction SilentlyContinue }

Part 'the version is the same everywhere' {
  $shown = (Get-Item $app).VersionInfo.ProductVersion
  $listed = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' | Where-Object { $_.DisplayName -eq 'ZOOD PDF' }).DisplayVersion
  Write-Host "the program says $shown, Windows' list of apps says $listed"
  if ($shown -ne $listed) { throw "the program says $shown and Windows' list of apps says $listed" }
  if ($Want -and $shown -ne $Want) { throw "it says $shown, and $Want was wanted" }
}
Part 'it stays open for 45 seconds' {
  $p = Start-Process $app -PassThru
  Start-Sleep -Seconds 45
  if ($p.HasExited) { throw "it quit by itself ($($p.ExitCode))" }
}
Fresh
Part 'PDFs opened from Explorer, and a save' { & "$Tested/scripts/ci/open-check.ps1" -App $app -Sample $sample -Out "$out/open" -TakeBackChoice }
Fresh
Part 'it comes back where it was left' { node "$here/reopen/windows.mjs" --app $app --pdfs "$env:RUNNER_TEMP/reopen-pdfs" --out "$out/reopen" }
Fresh
# The ring's check puts Explorer's window at sizes in dots, made for 100 %: on
# a scaled screen so small a window shows none of its files. There it is given
# the same window at that scale; nothing else in the check is changed.
$ring = "$Tested/scripts/ci/ring-check.ps1"
$scale = $Scaled / 100
if ($scale -gt 1) {
  $words = (Get-Content $ring -Raw) `
    -replace [regex]::Escape('[Input]::Width - 330, [Input]::Height - 260'), "[Input]::Width - $([int](330 * $scale)), [Input]::Height - $([int](260 * $scale))" `
    -replace [regex]::Escape('200, 300, 760, 400,'), "100, 330, $([int](760 * $scale)), $([int](380 * $scale))," `
    -replace [regex]::Escape('200, 150, 760, 560,'), "100, 260, $([int](760 * $scale)), $([int](420 * $scale)),"
  $ring = "$Tested/scripts/ci/ring-check-scaled.ps1"
  Set-Content $ring $words -Encoding utf8BOM
}
Part 'the ring' { & $ring -App $app -Sample $sample -Out "$out/ring" }
Part 'the right-click tools' { & "$Tested/scripts/ci/quick-check.ps1" -App $app -Sample $sample -Out "$out/quick" }
Part 'Quick View' { & "$Tested/scripts/ci/peek-check.ps1" -App $app -Fixtures "$Tested/tests/fixtures" -Out "$out/peek" }
Part 'Ask ZOOD comes with its key' { & "$Tested/scripts/ci/ask-check.ps1" -App $app -Out "$out/ask" }
Part 'screenshots with ZOOD running' { & "$Tested/scripts/ci/screenshot-check.ps1" -App $app -Out "$out/shots" -Sample $sample }
Part 'what it weighs at rest' { & "$Tested/scripts/ci/perf-check.ps1" -App $app -Out "$out/perf" }
Part 'taken off the computer' {
  $own = Join-Path $env:USERPROFILE 'Documents\mine.pdf'
  New-Item -ItemType Directory -Force (Split-Path $own) | Out-Null
  Copy-Item $sample $own
  Start-Process (Join-Path (Split-Path $app) 'uninstall.exe') '/S' -Wait
  foreach ($i in 1..30) { if (-not (Test-Path $app)) { break }; Start-Sleep 1 }
  if (Test-Path $app) { throw 'the program is still there' }
  if (-not (Test-Path $own)) { throw "the person's own file is gone" }
  if (Test-Path 'HKCU:\Software\Classes\SystemFileAssociations\.pdf\shell\ZoodPDF.Quick') { throw 'its right-click entries are still there' }
  if ((Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -ErrorAction SilentlyContinue).ZoodPDF) { throw 'it would still start at sign-in' }
}
Write-Host ''; $script:lines | ForEach-Object { Write-Host $_ }
"`nWindows, as a person:`n" + (($script:lines | ForEach-Object { "- $_" }) -join "`n") | Out-File -Append -Encoding utf8 $env:GITHUB_STEP_SUMMARY
if ($script:lines -match '^FAILED') { exit 1 }
