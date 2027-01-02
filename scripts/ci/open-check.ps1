# Opens PDFs in the INSTALLED app the way Windows does for a person, on a real
# Windows desktop (CI), and fails if any of them does not end up open in
# front. The owner double-clicked a PDF on his PC and it did not open
# (2026-12-21, docs/testing/regressions.md, entry 2); nothing here ever
# installed the app or opened a file through the shell, so it reached him.
#
#   0. installs the built installer silently and reads what it registered:
#      the file class ZoodPDF.Document, its open command with "%1", and .pdf
#      pointing at it;
#   1. the app closed, a PDF opened through the shell: a window appears and
#      the file is the tab in front;
#   2. another PDF with the app already running: the same window takes it,
#      and no second copy stays;
#   3. three PDFs at once (three selected in Explorer, then Enter), with the
#      app running, closed, and waiting in the background: one window takes
#      all three (L176 of docs/bugs/BUGS.md: a second, empty one was made);
#   4. the app started with --background (as at sign-in: no window), then a
#      PDF; and the app started with --background and a PDF named beside it;
#   5. a PDF with an Arabic name, and one down a long path with spaces;
#   6. open, change, save, read back and open again, by the app's own check
#      (WARRAQ_SELFCHECK=open-save, packages/ui/src/state/openSaveCheck.ts);
#   7. a double-click: the mouse, twice, on a PDF in an Explorer window, with
#      the app closed, and again on another file while it runs.
#
# How a file is "opened through the shell" in steps 1 to 6: by its path alone
# (`Start-Process file.pdf`) when Windows gives .pdf to ZOOD, and otherwise
# through ShellExecuteEx with ZOOD's file class named, which is what
# "Open with > ZOOD PDF" does. Either way the shell builds the command line
# from the registered command, quotes and all, and starts the installed
# program.
#
# A GitHub machine's account comes with Edge already chosen for .pdf, and a
# choice beats what an installer registers, so the first real run
# (2026-12-31) proved "Open with" and not the double-click. With
# -TakeBackChoice that ready-made choice is removed first, which leaves the
# account as one where nothing was chosen, and Windows goes by what is
# registered. No choice is written in ZOOD's favour: only a person can make
# one, in Windows' own window, and Windows guards it. Where it refuses, or
# where the machine shows no Explorer, step 7 says "not proven here" with the
# reason, on the run's page as well: that is never counted as a pass.
#
# What the app did is read from its debug log (WARRAQ_DEBUG with
# WARRAQ_DEBUG_LOG, core_bridge::debug_log): the host's own lines and the
# interface's (`ui: outside: <name> opened in front`). The log, the folder's
# listing and a screenshot of every step go to $Out. Any failed step fails
# the script (and the job: this step has no continue-on-error).
#
#   -Installer  the NSIS installer to install first (left out: -App is used as it is)
#   -App        an installed warraq-desktop.exe, when nothing is to be installed
#   -Sample     a small PDF to open (copies of it are made under other names)
#   -Out        where the log and screenshots go
#   -TakeBackChoice  removes this account's choice of program for .pdf first.
#               For a machine that is thrown away after the job, never a person's.
#   -DoubleClick  how to double-click a file, for the dry run on Linux, which
#               has no Explorer (left out: the mouse, in Explorer)
#   -DryRun     prints the steps and stops: nothing is installed or started
param(
  [string]$Installer,
  [string]$App,
  [Parameter(Mandatory = $true)][string]$Sample,
  [Parameter(Mandatory = $true)][string]$Out,
  [switch]$TakeBackChoice,
  [scriptblock]$DoubleClick,
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$FileClass = 'ZoodPDF.Document'

if ($DryRun) {
  Write-Host "dry run: would install '$Installer' (or use '$App'), then open copies of '$Sample':"
  Write-Host '  0 association  1 cold  2 warm  3 three at once  4 background then a file, background with a file'
  Write-Host '  5 Arabic name and a long path  6 open-save self-check  7 a double-click in Explorer'
  Write-Host "  logs and screenshots to '$Out'"
  exit 0
}

New-Item -ItemType Directory -Force -Path $Out | Out-Null
$Out = (Resolve-Path $Out).Path
$Sample = (Resolve-Path $Sample).Path

Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class Shell {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct SHELLEXECUTEINFO {
    public int cbSize; public uint fMask; public IntPtr hwnd;
    public string lpVerb; public string lpFile; public string lpParameters; public string lpDirectory;
    public int nShow; public IntPtr hInstApp; public IntPtr lpIDList;
    public string lpClass; public IntPtr hkeyClass; public uint dwHotKey; public IntPtr hIcon; public IntPtr hProcess;
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool ShellExecuteEx(ref SHELLEXECUTEINFO info);
  [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
  static extern int AssocQueryString(uint flags, int str, string assoc, string extra, StringBuilder into, ref uint size);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
  delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr lParam);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
  static extern int RegDeleteKeyEx(IntPtr root, string key, uint view, uint reserved);
  [DllImport("shell32.dll")] static extern void SHChangeNotify(int what, uint flags, IntPtr one, IntPtr two);

  // How many editor windows this process shows: visible, on the screens, and
  // the size of a window a person works in? The ring, the drop panel and
  // the bubble are visible too, but small or waiting far off the screens.
  public static int EditorWindows(int pid) {
    int found = 0;
    EnumWindows(delegate(IntPtr hwnd, IntPtr l) {
      uint owner;
      GetWindowThreadProcessId(hwnd, out owner);
      RECT r;
      if (owner == (uint)pid && IsWindowVisible(hwnd) && GetWindowRect(hwnd, out r)
          && r.Right - r.Left >= 500 && r.Bottom - r.Top >= 350 && r.Right > 0 && r.Bottom > 0 && r.Left > -10000 && r.Top > -10000) {
        found++;
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  // "Open with" this file class: the shell builds the command line from the
  // class's registered open command. SEE_MASK_CLASSNAME | SEE_MASK_FLAG_NO_UI.
  public static int OpenWithClass(string file, string fileClass) {
    var info = new SHELLEXECUTEINFO();
    info.cbSize = Marshal.SizeOf(typeof(SHELLEXECUTEINFO));
    info.fMask = 0x00000001 | 0x00000400;
    info.lpVerb = "open";
    info.lpFile = file;
    info.lpClass = fileClass;
    info.nShow = 1;
    return ShellExecuteEx(ref info) ? 0 : Marshal.GetLastWin32Error();
  }

  // The command Windows runs for a double-click on a file of this kind
  // (ASSOCSTR_COMMAND), with the person's own choice taken into account.
  public static string CommandFor(string extension) {
    uint size = 2048;
    var into = new StringBuilder((int)size);
    int result = AssocQueryString(0, 1, extension, "open", into, ref size);
    return result == 0 ? into.ToString() : "";
  }

  // Removes the choice this account holds for a kind of file, and tells the
  // shell. Returns what Windows refused, or nothing. The keys are deleted one
  // by one, the inner one first: Windows lets an account delete them and not
  // write in them, and .NET's own DeleteSubKeyTree asks to write first.
  public static string ForgetChoice(string extension) {
    IntPtr thisAccount = new IntPtr(unchecked((int)0x80000001));
    string kind = @"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\" + extension;
    string refused = "";
    foreach (string key in new[] { @"\UserChoiceLatest\ProgId", @"\UserChoiceLatest", @"\UserChoice" }) {
      int code = RegDeleteKeyEx(thisAccount, kind + key, 0x0100, 0);
      if (code != 0 && code != 2) refused += key.Substring(1) + " (error " + code + ") ";
    }
    SHChangeNotify(0x08000000, 0, IntPtr.Zero, IntPtr.Zero);
    return refused.Trim();
  }

  // The left button, twice, at a place on the screen.
  public static void DoubleClickAt(IntPtr window, int x, int y) {
    SetForegroundWindow(window);
    System.Threading.Thread.Sleep(500);
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(200);
    for (int click = 0; click < 2; click++) {
      mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
      mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
      System.Threading.Thread.Sleep(80);
    }
  }
}
'@
[Shell]::SetProcessDPIAware() | Out-Null

$failures = @()
function Check($ok, $what) {
  if ($ok) { Write-Host "ok: $what" } else { Write-Host "FAILED: $what"; $script:failures += $what }
}
function Shot($name) {
  try {
    $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
    $bitmap.Save((Join-Path $Out "$name.png"))
    $graphics.Dispose(); $bitmap.Dispose()
  } catch { Write-Host "no screenshot for ${name}: $($_.Exception.Message)" }
}
function WaitFor([scriptblock]$test, $seconds) {
  foreach ($try in 1..($seconds * 2)) {
    if (& $test) { return $true }
    Start-Sleep -Milliseconds 500
  }
  return $false
}

# The app's debug log: every copy started from here writes to it.
$debug = Join-Path $Out 'debug.log'
Remove-Item $debug -ErrorAction SilentlyContinue
$env:WARRAQ_DEBUG = '1'
$env:WARRAQ_DEBUG_LOG = $debug
Remove-Item Env:WARRAQ_SELFCHECK -ErrorAction SilentlyContinue
# The log as text, read while the app still holds it open.
function Log {
  if (-not (Test-Path -LiteralPath $debug)) { return '' }
  try {
    $stream = [System.IO.File]::Open($debug, 'Open', 'Read', 'ReadWrite')
    try { return (New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)).ReadToEnd() }
    finally { $stream.Dispose() }
  } catch { return '' }
}
# Did the log, from $from on, say this (plain text, not a pattern)?
function Said($text, $from = 0) {
  $log = Log
  if ($log.Length -le $from) { return $false }
  return $log.Substring($from).Contains($text)
}
function Mark { return (Log).Length }
# The interface's word that a file from outside is the tab in front.
function InFront($name) { return "ui: outside: $name opened in front" }

$exe = $null
function Running {
  @(Get-Process -Name 'warraq-desktop' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $script:exe })
}
function Windows {
  $all = 0
  foreach ($one in (Running)) { $all += [Shell]::EditorWindows($one.Id) }
  return $all
}
function HasWindow { return (Windows) -gt 0 }
# Ends the copies this script started (the installed program's only).
function StopApp {
  foreach ($one in (Running)) { $one.CloseMainWindow() | Out-Null }
  if (-not (WaitFor { (Running).Count -eq 0 } 8)) {
    Running | Stop-Process -Force -ErrorAction SilentlyContinue
    WaitFor { (Running).Count -eq 0 } 10 | Out-Null
  }
}
# The program a registered open command names. Tauri's installer writes it
# without quotes (windows/hooks.nsh writes it again with them, and the check
# below asks for them), and the folder is "ZOOD PDF": cut at the first space it read
# C:\...\Local\ZOOD, a program that is not there, and every step after it
# watched for the wrong one (found with this function run under PowerShell on
# Linux, 2026-12-26, before the check's first run on Windows). So: what the
# quotes hold, or everything up to the first ".exe" that ends a word.
function ProgramOf($command) {
  if ($command -match '^"([^"]+)"') { return $Matches[1] }
  if ($command -match '^(.+?\.exe)(?=\s|$)') { return $Matches[1] }
  return ($command -split ' ')[0]
}
$byDoubleClick = $false
function OpenInShell($file) {
  if ($script:byDoubleClick) {
    Start-Process -FilePath $file | Out-Null
  } else {
    $code = [Shell]::OpenWithClass($file, $FileClass)
    if ($code -ne 0) { throw "the shell could not open $file with ${FileClass}: error $code" }
  }
}

# Is this command ZOOD's own?
function Ours($command) { return [bool]$command -and $command.ToLower().Contains($script:exe.ToLower()) }
# A double-click in an Explorer window open on the file's folder, made with
# the mouse. Returns why it could not be made, or nothing.
function DoubleClickInExplorer($file) {
  if (-not (Get-Process -Name explorer -ErrorAction SilentlyContinue)) { return 'no Explorer runs on this machine' }
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  Start-Process -FilePath explorer.exe -ArgumentList "/select,`"$file`"" | Out-Null
  $element = [System.Windows.Automation.AutomationElement]
  $explorer = New-Object System.Windows.Automation.PropertyCondition($element::ClassNameProperty, 'CabinetWClass')
  $item = New-Object System.Windows.Automation.PropertyCondition($element::ControlTypeProperty, [System.Windows.Automation.ControlType]::ListItem)
  # Explorer leaves ".pdf" out of the name unless the person asked to see it.
  $names = @((Split-Path $file -Leaf), [System.IO.Path]::GetFileNameWithoutExtension($file))
  foreach ($try in 1..40) {
    foreach ($window in $element::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $explorer)) {
      foreach ($one in $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $item)) {
        if ($names -notcontains $one.Current.Name) { continue }
        $box = $one.Current.BoundingRectangle
        if ($box.IsEmpty -or $box.Width -lt 4) { continue }
        # Near the start of the row, where the icon and the name are.
        [Shell]::DoubleClickAt([IntPtr]$window.Current.NativeWindowHandle, [int]($box.X + [Math]::Min(40, $box.Width / 2)), [int]($box.Y + $box.Height / 2))
        return
      }
    }
    Start-Sleep -Milliseconds 500
  }
  return 'the file could not be found in the Explorer window'
}
if (-not $DoubleClick) { $DoubleClick = ${function:DoubleClickInExplorer} }

$folder = Join-Path ([System.IO.Path]::GetTempPath()) ("zood-open-check-" + [System.Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force -Path $folder | Out-Null
function Copy-Sample($name, $into = $folder) {
  New-Item -ItemType Directory -Force -Path $into | Out-Null
  $to = Join-Path $into $name
  Copy-Item -LiteralPath $Sample -Destination $to
  return $to
}

try {
  # 0. Installed, and registered for PDFs.
  if ($Installer) {
    $Installer = (Resolve-Path $Installer).Path
    $setup = Start-Process -FilePath $Installer -ArgumentList '/S' -PassThru -Wait
    Check ($setup.ExitCode -eq 0) "the installer ran silently (exit $($setup.ExitCode))"
  }
  $command = $null
  foreach ($root in 'HKCU:', 'HKLM:') {
    $key = "$root\Software\Classes\$FileClass\shell\open\command"
    if (-not $command -and (Test-Path $key)) { $command = (Get-Item $key).GetValue('') }
  }
  Check ([bool]$command) "the installer registered the file class $FileClass with an open command"
  if (-not $command) { throw 'nothing is registered to open: the other steps cannot run' }
  Write-Host "registered open command: $command"
  Check ($command -match '"%1"') 'the open command hands the file over quoted ("%1"), so a name with spaces stays whole'
  Check ($command -match '^"[^"]+\.exe" ') "the program's path is in quotes, so no other program in the folder above is started instead"
  $exe = ProgramOf $command
  if ($App) {
    $App = (Resolve-Path $App).Path
    if (-not $Installer) { Check ($exe -eq $App) "the registered program is the one given ($App)" }
  }
  Check (Test-Path -LiteralPath $exe) "the registered program is on the disk ($exe)"
  $pdfClass = $null
  foreach ($root in 'HKCU:', 'HKLM:') {
    $key = "$root\Software\Classes\.pdf"
    if (-not $pdfClass -and (Test-Path $key)) {
      $value = (Get-Item $key).GetValue('')
      $offered = (Test-Path "$key\OpenWithProgids") -and ((Get-Item "$key\OpenWithProgids").GetValueNames() -contains $FileClass)
      if ($value -eq $FileClass -or $offered) { $pdfClass = $FileClass }
    }
  }
  Check ($pdfClass -eq $FileClass) ".pdf is registered with $FileClass (the default, or in its Open with list)"
  $resolved = [Shell]::CommandFor('.pdf')
  Write-Host "a double-click on a PDF would run: $resolved"
  $refused = ''
  if ($TakeBackChoice -and -not (Ours $resolved)) {
    $refused = [Shell]::ForgetChoice('.pdf')
    Write-Host $(if ($refused) { "Windows kept this account's choice for .pdf: $refused" } else { "this account's choice for .pdf is taken back" })
    WaitFor { Ours ([Shell]::CommandFor('.pdf')) } 10 | Out-Null
    $resolved = [Shell]::CommandFor('.pdf')
    Write-Host "a double-click on a PDF would now run: $resolved"
  }
  $byDoubleClick = Ours $resolved
  if ($byDoubleClick) {
    Write-Host 'Windows gives .pdf to ZOOD on this machine: files are opened by their path alone, as a double-click opens them'
  } else {
    Write-Host "Windows gives .pdf to another program here: files are opened as 'Open with > ZOOD PDF' does (ShellExecuteEx with the class $FileClass)"
  }

  StopApp

  # 1. Closed, then a PDF.
  $first = Copy-Sample 'first report.pdf'
  $mark = Mark
  OpenInShell $first
  Check (WaitFor { (Running).Count -ge 1 } 30) '1 cold: the app starts for the file'
  Check (WaitFor { HasWindow } 60) '1 cold: a window appears'
  Check (WaitFor { Said 'command line files = [' $mark } 30) '1 cold: the host found the file in its command line'
  Check (WaitFor { Said (InFront 'first report.pdf') $mark } 90) '1 cold: the file is the tab in front'
  Check (WaitFor { Said 'ui: embedpdf opened first report' $mark } 60) '1 cold: the viewer drew that file'
  Shot '1-cold'

  # 2. Running, then another.
  $second = Copy-Sample 'second.pdf'
  $mark = Mark
  OpenInShell $second
  Check (WaitFor { Said 'second launch files = [' $mark } 30) '2 warm: the second launch handed its file to the running copy'
  Check (WaitFor { Said (InFront 'second.pdf') $mark } 60) '2 warm: the file is the tab in front'
  Check (HasWindow) '2 warm: the window is still there'
  Start-Sleep -Seconds 3
  Check ((Running).Count -eq 1) "2 warm: one copy of the app runs, not two ($((Running).Count))"
  Shot '2-warm'

  # 3. Three at once: with the app running, then closed, then in the background.
  function ThreeAtOnce($when, $about) {
    $three = @('one', 'two', 'three') | ForEach-Object { Copy-Sample "$_ of three $about.pdf" }
    $mark = Mark
    foreach ($file in $three) { OpenInShell $file }
    foreach ($file in $three) {
      $name = Split-Path $file -Leaf
      Check (WaitFor { Said (InFront $name) $mark } 90) "3 three at once, app ${when}: $name opened"
    }
    Check (-not (Said 'could not be read' $mark)) "3 three at once, app ${when}: none was turned away"
    Start-Sleep -Seconds 3
    Check ((Running).Count -eq 1) "3 three at once, app ${when}: one copy of the app runs ($((Running).Count))"
    Check ((Windows) -eq 1) "3 three at once, app ${when}: one window shows, not two ($(Windows))"
    Shot "3-three-$about"
  }
  ThreeAtOnce 'running' 'warm'
  StopApp
  ThreeAtOnce 'closed' 'cold'
  StopApp
  Start-Process -FilePath $exe -ArgumentList '--background' | Out-Null
  Check (WaitFor { (Running).Count -ge 1 } 30) '3 three at once: the app starts in the background'
  Start-Sleep -Seconds 10
  ThreeAtOnce 'in the background' 'waiting'

  # 4. In the background (no window), then a PDF.
  StopApp
  Start-Process -FilePath $exe -ArgumentList '--background' | Out-Null
  Check (WaitFor { (Running).Count -ge 1 } 30) '4 background: the app starts'
  Start-Sleep -Seconds 10
  Check (-not (HasWindow)) '4 background: it shows no window by itself'
  $fourth = Copy-Sample 'after background.pdf'
  $mark = Mark
  OpenInShell $fourth
  Check (WaitFor { HasWindow } 60) '4 background: a window appears for the file'
  Check (WaitFor { Said (InFront 'after background.pdf') $mark } 90) '4 background: the file is the tab in front'
  Shot '4-background'
  # And --background with a file named beside it: the file is not dropped.
  StopApp
  $beside = Copy-Sample 'with background.pdf'
  $mark = Mark
  Start-Process -FilePath $exe -ArgumentList @('--background', "`"$beside`"") | Out-Null
  Check (WaitFor { HasWindow } 60) '4 background with a file: a window appears'
  Check (WaitFor { Said (InFront 'with background.pdf') $mark } 90) '4 background with a file: the file is the tab in front'
  Shot '4-background-with-file'

  # 5. An Arabic name, and a long path with spaces.
  $arabic = Copy-Sample 'عقد الإيجار 2026.pdf'
  $mark = Mark
  OpenInShell $arabic
  Check (WaitFor { Said (InFront 'عقد الإيجار 2026.pdf') $mark } 90) '5 Arabic name: the file is the tab in front'
  # About 230 characters in all: under the 260 the shell itself stops at.
  $deep = $folder
  $part = 'a folder with a long name and spaces مجلد'
  while (($deep.Length + $part.Length + 30) -lt 225) { $deep = Join-Path $deep $part }
  $long = Copy-Sample 'deep down report.pdf' $deep
  Write-Host "long path: $($long.Length) characters"
  $mark = Mark
  OpenInShell $long
  Check (WaitFor { Said (InFront 'deep down report.pdf') $mark } 90) '5 long path: the file is the tab in front'
  Check (-not (Said 'could not be read' $mark)) '5: neither was turned away'
  Shot '5-names'

  # 6. Open, change, save, read back, open again: the app checks itself.
  StopApp
  $saved = Join-Path $folder 'saved by the check.pdf'
  $env:WARRAQ_SELFCHECK = "open-save:$saved"
  $source = Copy-Sample 'to change and save.pdf'
  $mark = Mark
  OpenInShell $source
  $ended = WaitFor { (Said 'ui: selfcheck open-save: passed' $mark) -or (Said 'ui: selfcheck open-save: failed' $mark) } 180
  Check $ended '6 save: the check ran to its end'
  Check (Said 'ui: selfcheck open-save: passed' $mark) '6 save: opened, changed, saved, read back and opened again'
  Check (Test-Path -LiteralPath $saved) '6 save: the saved file is on the disk'
  if (Test-Path -LiteralPath $saved) {
    $head = [System.Text.Encoding]::ASCII.GetString([System.IO.File]::ReadAllBytes($saved), 0, 5)
    Check ($head -eq '%PDF-') '6 save: the saved file is a PDF'
    Check ((Get-Item -LiteralPath $saved).Length -gt 0) '6 save: the saved file is not empty'
  }
  Check (-not (Get-ChildItem -LiteralPath $folder -Force | Where-Object { $_.Name -like '.zood-saving-*' })) '6 save: no half-written file is left beside it'
  # The viewer's own word that it drew the saved file. The check opens that
  # file itself (state/openSaveCheck.ts), not by the door a double-clicked
  # one comes through, so "opened in front" is never said for it.
  Check (WaitFor { Said 'ui: embedpdf opened saved by the check' $mark } 60) '6 save: the saved file is the one shown'
  Shot '6-save'
  Remove-Item Env:WARRAQ_SELFCHECK -ErrorAction SilentlyContinue

  # 7. The mouse, twice, on the file in Explorer. The program is then
  # started by Explorer and not from here, so where to write its log has to
  # reach it through the account's own environment, which Explorer rereads
  # when it changes. What this machine cannot do is told apart from what the
  # app does wrong: only the second is a failure.
  StopApp
  $notProven = ''
  if (-not $byDoubleClick) {
    $notProven = "Windows gives .pdf to another program on this machine ($resolved)" + $(if ($refused) { ", and keeps it so: $refused" })
  } else {
    foreach ($name in 'WARRAQ_DEBUG', 'WARRAQ_DEBUG_LOG') {
      [Environment]::SetEnvironmentVariable($name, [Environment]::GetEnvironmentVariable($name), 'User')
    }
    Start-Sleep -Seconds 2
    foreach ($when in 'closed', 'running') {
      $name = "double click me while $when.pdf"
      $clicked = Copy-Sample $name
      $mark = Mark
      $notProven = & $DoubleClick $clicked
      if ($notProven) { break }
      if (-not (WaitFor { (Running).Count -ge 1 } 30)) {
        if (Get-Process -Name OpenWith -ErrorAction SilentlyContinue) { $notProven = 'Windows asked which program should open the file'; break }
        Check $false "7 double-click, app ${when}: the app starts for the file"
        break
      }
      Check (WaitFor { HasWindow } 60) "7 double-click, app ${when}: a window is there"
      if (-not (WaitFor { (Mark) -gt $mark } 60)) { $notProven = "the app ran, but its log did not reach this check from Explorer"; break }
      Check (WaitFor { Said (InFront $name) $mark } 90) "7 double-click, app ${when}: the file is the tab in front"
      Shot "7-double-click-$when"
    }
    Start-Sleep -Seconds 3
    if (-not $notProven) { Check ((Running).Count -eq 1) "7 double-click: one copy of the app runs ($((Running).Count))" }
  }
  if ($notProven) { Shot '7-not-proven' }
  $verdict = if ($notProven) { "7 double-click: NOT PROVEN here: $notProven" } else { '7 double-click: tried with the mouse in Explorer, ZOOD being the program Windows gives .pdf to' }
  Write-Host $verdict
  # On the run's own page too, where it is read without opening the log.
  if ($env:GITHUB_ACTIONS) { Write-Host "::$(if ($notProven) { 'warning' } else { 'notice' }) title=Double-click on a PDF::$verdict" }
  Set-Content (Join-Path $Out 'association.txt') @("command: $command", "program: $exe", "double-click resolves to: $resolved", "opened by path alone: $byDoubleClick", $verdict)
} catch {
  Check $false "the check itself: $($_.Exception.Message)"
  Shot 'failed'
} finally {
  Remove-Item Env:WARRAQ_SELFCHECK -ErrorAction SilentlyContinue
  foreach ($name in 'WARRAQ_DEBUG', 'WARRAQ_DEBUG_LOG') { [Environment]::SetEnvironmentVariable($name, $null, 'User') }
  if ($exe) { StopApp }
  # What the folder holds, whatever happened (the debug log is in $Out already).
  try {
    Get-ChildItem -LiteralPath $folder -Recurse -Force | Format-Table FullName, Length | Out-String -Width 400 | Set-Content (Join-Path $Out 'folder.txt')
    $ring = Join-Path $env:APPDATA 'app.warraq.desktop\ring.log'
    if (Test-Path $ring) { Copy-Item $ring (Join-Path $Out 'ring.log') -Force }
  } catch { }
}

Set-Content (Join-Path $Out 'result.txt') $(if ($failures.Count -gt 0) { $failures | ForEach-Object { "FAILED: $_" } } else { 'open check passed' })
if ($failures.Count -gt 0) { throw "open check failed: $($failures -join '; ')" }
Write-Host 'open check passed'
