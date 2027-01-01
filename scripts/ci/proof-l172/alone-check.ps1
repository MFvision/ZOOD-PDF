# Starts the INSTALLED app on a Windows that lacks Microsoft's C++ runtime, and
# from a folder where files with the names of its libraries lie beside the PDF.
#
# The program asks for MSVCP140.dll the moment it starts (ONNX Runtime and
# llama.cpp are C++). Until 1.0 the installer brought no such file: on a PC
# without the runtime ZOOD did not start, and one of that name lying beside a
# PDF was run in its place, since Windows looks in the folder a program is
# started from after its own (row L172). Every build machine has the runtime,
# so nothing here could show it: this check takes it away first.
#
#   1. the runtime's files out of System32, a folder with only a PDF in it: the
#      app starts from there and the PDF is the tab in front;
#   2. the same, with a file beside the PDF for every library the program
#      names: it opens the PDF again, and none of them is loaded;
#   3. the second lock: the files the app brings are taken away as well, and the
#      ones beside the PDF are still not loaded (ZOOD then does not start).
#
# For a machine that is thrown away after the job, never a person's: files of
# Windows' own folder are renamed while it runs (and put back at the end).
#
#   -Installer  the NSIS installer to install first (left out: -App is used)
#   -App        an installed warraq-desktop.exe, when nothing is to be installed
#   -Sample     a small PDF to open
#   -Out        where the log and the lists of what was loaded go
param(
  [string]$Installer,
  [string]$App,
  [Parameter(Mandatory = $true)][string]$Sample,
  [Parameter(Mandatory = $true)][string]$Out
)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $Out | Out-Null
$Out = (Resolve-Path $Out).Path
$Sample = (Resolve-Path $Sample).Path
$system = Join-Path $env:SystemRoot 'System32'

Add-Type @'
using System.Runtime.InteropServices;
public static class Quiet {
  // A missing library is an exit code, not a window that waits for a click;
  // what is started from here takes this over.
  [DllImport("kernel32.dll")] public static extern uint SetErrorMode(uint mode);
}
'@
[Quiet]::SetErrorMode(0x8003) | Out-Null

$failures = @()
function Check($ok, $what) {
  if ($ok) { Write-Host "ok: $what" } else { Write-Host "FAILED: $what"; $script:failures += $what }
}

if ($Installer) {
  Start-Process -FilePath (Resolve-Path $Installer).Path -ArgumentList '/S' -Wait
  $command = (Get-Item 'HKCU:\Software\Classes\ZoodPDF.Document\shell\open\command', 'HKLM:\Software\Classes\ZoodPDF.Document\shell\open\command' -ErrorAction SilentlyContinue |
      Select-Object -First 1).GetValue('')
  if ($command -match '^"([^"]+\.exe)"' -or $command -match '^(.+?\.exe)(?=\s|$)') { $App = $Matches[1] }
}
if (-not $App -or -not (Test-Path $App)) { throw "the installed program was not found ('$App')" }
$App = (Resolve-Path $App).Path
$home_ = Split-Path $App
Write-Host "the program: $App"
Write-Host "libraries beside it: $((Get-ChildItem $home_ -Filter *.dll | ForEach-Object { "$($_.Name) $($_.VersionInfo.FileVersion)" }) -join ', ')"

# Every library the program names, at its start or later on.
$text = [System.Text.Encoding]::Latin1.GetString([System.IO.File]::ReadAllBytes($App))
$named = @([regex]::Matches($text, '(?i)[a-z0-9_.\-]{2,60}\.dll') | ForEach-Object { $_.Value.ToLower() } |
    Where-Object { $_ -notmatch '^(api|ext)-ms-' } | Sort-Object -Unique)
# And what the runtime's own files ask for in turn.
$named = @($named + 'vcruntime140.dll', 'vcruntime140_1.dll', 'pdfium.dll' | Sort-Object -Unique)
Write-Host "$($named.Count) libraries are named in it"

# The runtime, out of Windows' folder. The names of Windows' own C++ library
# (msvcp_win.dll, ucrtbase.dll) are others.
$runtime = @(Get-ChildItem $system -File | Where-Object { $_.Name -match '^(msvcp|vcruntime|concrt|vccorlib)\d+.*\.dll$' })
Write-Host "the C++ runtime of this machine: $(($runtime | ForEach-Object Name) -join ', ')"
$away = @()
$debug = Join-Path $Out 'debug.log'

function Running { @(Get-Process -Name 'warraq-desktop' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $script:App }) }
# Starts the app in $folder on its PDF, with nothing but Windows' own folders
# to look in, and answers what came of it: did the PDF open, how did it end,
# and which libraries were loaded from where.
function Try-Start($name, $folder) {
  Remove-Item $debug -ErrorAction SilentlyContinue
  $start = New-Object System.Diagnostics.ProcessStartInfo $App
  $start.UseShellExecute = $false
  $start.WorkingDirectory = $folder
  $start.ArgumentList.Add((Join-Path $folder 'plan.pdf'))
  $start.Environment['PATH'] = "$system;$env:SystemRoot;$system\Wbem"
  $start.Environment['WARRAQ_DEBUG'] = '1'
  $start.Environment['WARRAQ_DEBUG_LOG'] = $debug
  $process = [System.Diagnostics.Process]::Start($start)
  $opened = $false
  foreach ($try in 1..180) {
    Start-Sleep -Milliseconds 500
    if ($process.HasExited) { break }
    $log = ''
    try {
      $stream = [System.IO.File]::Open($debug, 'Open', 'Read', 'ReadWrite')
      try { $log = (New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)).ReadToEnd() } finally { $stream.Dispose() }
    } catch { }
    if ($log.Contains('plan.pdf opened in front')) { $opened = $true; break }
  }
  $ended = if ($process.HasExited) { '0x{0:X8}' -f $process.ExitCode } else { '' }
  $loaded = @()
  if (-not $process.HasExited) {
    Start-Sleep -Seconds 5
    $process.Refresh()
    $loaded = @($process.Modules | ForEach-Object FileName)
  }
  Running | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
  $loaded | Sort-Object | Set-Content (Join-Path $Out "$name-loaded.txt")
  if (Test-Path $debug) { Copy-Item $debug (Join-Path $Out "$name-debug.log") }
  $planted = @($loaded | Where-Object { $_.StartsWith($folder, [StringComparison]::OrdinalIgnoreCase) } | Split-Path -Leaf)
  Write-Host "${name}: opened=$opened ended='$ended' loaded=$($loaded.Count) from beside the PDF: $($planted -join ', ')"
  Write-Host "${name}: the runtime came from: $(@($loaded | Where-Object { (Split-Path $_ -Leaf) -match '^(msvcp|vcruntime)\d' }) -join ', ')"
  return @{ Opened = $opened; Ended = $ended; Planted = $planted }
}

$root = Join-Path ([System.IO.Path]::GetTempPath()) "zood-alone-$PID"
$bare = New-Item -ItemType Directory -Force (Join-Path $root 'bare')
$laid = New-Item -ItemType Directory -Force (Join-Path $root 'laid')
Copy-Item $Sample (Join-Path $bare 'plan.pdf')
Copy-Item $Sample (Join-Path $laid 'plan.pdf')
# Beside the second PDF: for each name a true library (Windows' own of that
# name, or a small one under that name), so that being loaded does no harm and
# is seen in the list of what the program loaded.
foreach ($one in $named) {
  $own = Join-Path $system $one
  Copy-Item $(if (Test-Path $own) { $own } else { Join-Path $system 'version.dll' }) (Join-Path $laid $one)
}

$brought = @()
try {
  foreach ($file in $runtime) {
    $aside = "$($file.FullName).aside"
    try { Move-Item $file.FullName $aside -Force } catch {
      & takeown.exe /f $file.FullName | Out-Null
      & icacls.exe $file.FullName /grant '*S-1-5-32-544:F' | Out-Null
      Move-Item $file.FullName $aside -Force
    }
    $away += $file.FullName
  }
  Check (-not (Test-Path (Join-Path $system 'msvcp140.dll'))) 'the machine is without the C++ runtime'

  $one = Try-Start 'bare' $bare.FullName
  Check $one.Opened "without the C++ runtime on the PC, ZOOD starts and opens the PDF (ended '$($one.Ended)')"

  $two = Try-Start 'laid' $laid.FullName
  Check ($two.Planted.Count -eq 0) "nothing lying beside the PDF is loaded ($($two.Planted -join ', '))"
  Check $two.Opened "with those files beside it, the PDF opens (ended '$($two.Ended)')"

  foreach ($file in Get-ChildItem $home_ -Filter *.dll) {
    Move-Item $file.FullName "$($file.FullName).aside"
    $brought += $file.FullName
  }
  $three = Try-Start 'locked' $laid.FullName
  Check ($three.Planted.Count -eq 0 -and $three.Ended -eq '0xC0000135') "with the app's own copies gone too, the ones beside the PDF are still not taken ($($three.Planted -join ', ') ended '$($three.Ended)')"
} finally {
  foreach ($path in $away + $brought) { Move-Item "$path.aside" $path -Force -ErrorAction Continue }
  Remove-Item $root -Recurse -Force -ErrorAction SilentlyContinue
}

if ($failures.Count) {
  Write-Host "::error::$($failures.Count) failed: $($failures -join '; ')"
  exit 1
}
Write-Host 'ZOOD brings what it needs, and takes nothing from beside the PDF'
