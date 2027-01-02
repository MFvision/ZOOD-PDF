# Gets the installer of the build that is tested, writes down its checksum,
# and installs it as a person's double-click would, only silently.
#   RUN or VERSION in the environment: a CI run's number, or a pre-release.
#   -First  another installer, installed in its place: the new one is only got
#   -Reach  lets the tests reach the app's own page: a policy of this machine
#           tells WebView2 to open a port. Nothing in the app is changed, and
#           only a machine that is thrown away afterwards gets it.
param([switch]$Reach, [string]$First)
$ErrorActionPreference = 'Stop'
$into = Join-Path $env:RUNNER_TEMP 'installers'
New-Item -ItemType Directory -Force $into | Out-Null
if ($env:VERSION) {
  gh release download "desktop-v$env:VERSION" --repo $env:GITHUB_REPOSITORY --pattern '*.exe' --dir $into
} else {
  gh run download $env:RUN --repo $env:GITHUB_REPOSITORY --name warraq-desktop-windows-latest --dir $into
}
if ($LASTEXITCODE -ne 0) { throw 'the installer could not be had' }
$setup = @(Get-ChildItem $into -Recurse -Filter '*.exe' | Where-Object { $_.Name -match 'setup' })
if ($setup.Count -ne 1) { throw "one installer was expected, there are $($setup.Count)" }
$sum = (Get-FileHash $setup[0].FullName).Hash.ToLower()
"installer: $($setup[0].Name), $($setup[0].Length) bytes, sha256 $sum" | Tee-Object -Append $env:GITHUB_STEP_SUMMARY
New-Item -ItemType Directory -Force "$env:RUNNER_TEMP\sums" | Out-Null
"windows|$($setup[0].Name)|$sum" | Out-File -Encoding ascii "$env:RUNNER_TEMP\sums\windows-$env:GITHUB_JOB.sum"
$installs = if ($First) { $First } else { $setup[0].FullName }
$ran = Start-Process $installs '/S' -Wait -PassThru
if ($ran.ExitCode -ne 0) { throw "the installer ended with $($ran.ExitCode)" }
$exe = Join-Path $env:LOCALAPPDATA 'ZOOD PDF\warraq-desktop.exe'
if (-not (Test-Path $exe)) { throw "the app is not at $exe" }
"installed: $exe, version $((Get-Item $exe).VersionInfo.ProductVersion)" | Tee-Object -Append $env:GITHUB_STEP_SUMMARY
"ZOOD_APP=$exe" | Out-File -Append -Encoding utf8 $env:GITHUB_ENV
"ZOOD_SETUP=$($setup[0].FullName)" | Out-File -Append -Encoding utf8 $env:GITHUB_ENV
if ($Reach) {
  $key = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments'
  New-Item $key -Force | Out-Null
  Set-ItemProperty $key -Name 'warraq-desktop.exe' -Value '--remote-debugging-port=9333'
}
# Print comes out of the printer that makes a PDF, which a test can read.
(New-Object -ComObject WScript.Network).SetDefaultPrinter('Microsoft Print to PDF')
