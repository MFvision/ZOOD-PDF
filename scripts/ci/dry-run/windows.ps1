# Runs the Windows open check (../open-check.ps1) whole and unchanged under
# PowerShell on Linux, for ./open-checks.sh. Only what the check asks of
# Windows is stood in for here:
#   the installer        stand-in-installer.sh puts the program in place
#   the registry         three keys, as Tauri's installer and windows/hooks.nsh
#                        leave them: the open command with quotes round the
#                        program, in a folder with a space ("ZOOD PDF")
#   the shell            [Shell]::OpenWithClass starts the registered program
#                        with the file, as "Open with" does; Start-Process on
#                        a PDF does the same once no other program is chosen
#   the choice for .pdf  another program holds it at first, as Edge does on a
#                        GitHub machine, and gives it up when it is taken back,
#                        except beside the fault "save-fails", where "Windows"
#                        keeps it: so both ways of opening a file are run
#   the double-click     starts the registered program from "Explorer"
#   the window list      a window is a file the stand-in app leaves
#   the process list     the copies of the stand-in app that run
# and the app is stand-in-app.sh, which writes the lines the real app writes.
#
#   -Sample  a small PDF            -Work  an empty folder for this run
#   -Fault   what the stand-in app gets wrong (see stand-in-app.sh)
param(
  [Parameter(Mandatory = $true)][string]$Sample,
  [Parameter(Mandatory = $true)][string]$Work,
  [string]$Fault = ''
)
$ErrorActionPreference = 'Stop'
$check = Join-Path $PSScriptRoot '../open-check.ps1'
New-Item -ItemType Directory -Force "$Work/state/spool" | Out-Null
$Work = (Resolve-Path $Work).Path
$state = "$Work/state"
$program = "$Work/Local/ZOOD PDF/warraq-desktop.exe"
$env:STAND_IN_STATE = $state; $env:STAND_IN_MODE = 'windows'; $env:STAND_IN_FAULT = $Fault
$env:STAND_IN_INSTALL_TO = $program
# Where the check looks for the ring's log, to keep it with the rest.
if (-not $env:APPDATA) { $env:APPDATA = "$Work/AppData" }

# The check's own Shell type is Windows calls: this one takes its place, and
# the check's Add-Type (below) then does nothing.
Add-Type -TypeDefinition @"
using System; using System.Diagnostics; using System.IO;
public static class Shell {
  public static string Program; public static string State; public static bool Keeps; static bool chosen = true;
  public static bool SetProcessDPIAware() { return true; }
  public static int EditorWindows(int pid) { return Directory.GetFiles(State, "window." + pid + ".*").Length; }
  public static int OpenWithClass(string file, string fileClass) {
    var info = new ProcessStartInfo(Program); info.ArgumentList.Add(file); info.UseShellExecute = false;
    Process.Start(info); return 0;
  }
  public static string CommandFor(string extension) { return (chosen ? "/usr/bin/other-viewer" : Program) + " \"%1\""; }
  public static string ForgetChoice(string extension) {
    if (Keeps) return "UserChoice (error 5)";
    chosen = false; return "";
  }
}
"@
[Shell]::Program = $program; [Shell]::State = $state; [Shell]::Keeps = $Fault -eq 'save-fails'
function Add-Type { }
function Start-Process { param($FilePath, $ArgumentList, [switch]$PassThru, [switch]$Wait)
  if ("$FilePath" -like '*.pdf') { [Shell]::OpenWithClass($FilePath, '') | Out-Null; return }
  Microsoft.PowerShell.Management\Start-Process @PSBoundParameters
}

$registry = @{
  'HKCU:\Software\Classes\ZoodPDF.Document\shell\open\command' = @{ '' = "`"$program`" `"%1`"" }
  'HKCU:\Software\Classes\.pdf' = @{ '' = 'ZoodPDF.Document' }
  'HKCU:\Software\Classes\.pdf\OpenWithProgids' = @{ 'ZoodPDF.Document' = '' }
}
function RegistryKey($values) {
  $key = [pscustomobject]@{ Values = $values }
  $key | Add-Member -MemberType ScriptMethod -Name GetValue -Value { param($name) $this.Values[$name] }
  $key | Add-Member -MemberType ScriptMethod -Name GetValueNames -Value { @($this.Values.Keys) }
  $key
}
function Test-Path { param([Parameter(Position = 0)]$Path, $LiteralPath)
  if ($PSBoundParameters.ContainsKey('LiteralPath')) { return Microsoft.PowerShell.Management\Test-Path -LiteralPath $LiteralPath }
  if ("$Path" -like 'HK*:*') { return $registry.ContainsKey("$Path") }
  Microsoft.PowerShell.Management\Test-Path $Path
}
function Get-Item { param([Parameter(Position = 0)]$Path, $LiteralPath)
  if ($PSBoundParameters.ContainsKey('LiteralPath')) { return Microsoft.PowerShell.Management\Get-Item -LiteralPath $LiteralPath }
  if ("$Path" -like 'HK*:*') { return (RegistryKey $registry["$Path"]) }
  Microsoft.PowerShell.Management\Get-Item $Path
}
# The stand-in app is a bash script: its path is the second word of the command line.
function Get-Process { param([Parameter(Position = 0)]$Name)
  foreach ($dir in [System.IO.Directory]::GetDirectories('/proc')) {
    $id = 0
    if (-not [int]::TryParse([System.IO.Path]::GetFileName($dir), [ref]$id)) { continue }
    try { $parts = [System.IO.File]::ReadAllText("$dir/cmdline").Split([char]0) } catch { continue }
    if ($parts.Count -ge 2 -and $parts[0] -like '*bash' -and $parts[1] -eq $program) {
      $one = [pscustomobject]@{ Id = $id; Path = $program; ProcessName = 'warraq-desktop' }
      # The window does not close for the asking: the check then ends the program itself.
      $one | Add-Member -MemberType ScriptMethod -Name CloseMainWindow -Value { $false }
      $one
    }
  }
}

$code = 0
try {
  & $check -Installer (Join-Path $PSScriptRoot 'stand-in-installer.sh') -Sample $Sample -Out "$Work/out" `
    -TakeBackChoice -DoubleClick { param($file) [Shell]::OpenWithClass($file, '') | Out-Null }
} catch {
  Write-Host "the check ended with: $($_.Exception.Message)"; $code = 1
}
# Nothing of the stand-in is left running, whatever the check did.
Get-Process 'warraq-desktop' | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
exit $code
