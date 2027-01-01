# Can the page inside the installed app be reached, and what does this machine offer?
$ErrorActionPreference = 'Continue'
Get-ChildItem installers -Recurse -File | ForEach-Object { "$($_.FullName) $($_.Length) $((Get-FileHash $_.FullName).Hash)" }
$setup = Get-ChildItem installers -Recurse -Filter *.exe | Where-Object { $_.Name -match 'setup' } | Select-Object -First 1
$p = Start-Process $setup.FullName '/S' -Wait -PassThru; "installer exit $($p.ExitCode)"
$exe = (Get-ChildItem "$env:LOCALAPPDATA\ZOOD PDF" -Filter warraq-desktop.exe -Recurse | Select-Object -First 1).FullName; "exe $exe"
"webview2: $((Get-ItemProperty 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}' -ErrorAction SilentlyContinue).pv)"
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
"screen $([System.Windows.Forms.Screen]::PrimaryScreen.Bounds) explorer: $(@(Get-Process explorer -ErrorAction SilentlyContinue).Count) printers: $((Get-Printer -ErrorAction SilentlyContinue).Name -join ', ')"
function Try-Port($how) {
  $a = Start-Process $exe -PassThru
  $got = $null
  foreach ($i in 1..40) { Start-Sleep 1; try { $got = Invoke-RestMethod http://127.0.0.1:9333/json -TimeoutSec 2; if ($got) { break } } catch { } }
  "== $how after $i s"; if ($got) { $got | ForEach-Object { "  $($_.type) $($_.url) '$($_.title)'" } } else { '  no answer' }
  (Get-CimInstance Win32_Process -Filter "name='msedgewebview2.exe'" | Where-Object CommandLine -match 'embedded-browser-webview=1' | Select-Object -First 1).CommandLine
  Get-Process warraq-desktop -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 4
}
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9333'
Try-Port 'environment'
Remove-Item Env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
$key = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments'
New-Item $key -Force | Out-Null; Set-ItemProperty $key -Name 'warraq-desktop.exe' -Value '--remote-debugging-port=9333'
Try-Port 'policy'
Get-ChildItem "$env:APPDATA\app.warraq.desktop", "$env:LOCALAPPDATA\app.warraq.desktop" -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName }
