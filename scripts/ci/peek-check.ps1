# Tries Quick View on a real Windows desktop (CI) the way a person uses it,
# with real key presses and the app in the tray, as after sign-in:
#   1. Space on a PDF in File Explorer shows its pages, and File Explorer
#      keeps the keyboard;
#   2. the down arrow goes through a Word file, an Excel file, a picture, a
#      text file, an old Word file and a zip, and the window follows;
#   3. Space closes it; Space again and Esc closes it; Space again and
#      another program coming to the front closes it;
#   4. Space typed while a file is being renamed, in the search box, or in
#      the middle of typing a file's name opens nothing;
#   5. Space on a file on the desktop shows it;
#   6. "Open in ZOOD PDF" in the window opens the file in the editor, which
#      is drawn and answers.
# Each step is checked in the app's ring.log, where the window says what it
# drew; the log, the timings and screenshots go to $Out for ci-logs.
param(
  [Parameter(Mandatory = $true)][string]$App,
  [Parameter(Mandatory = $true)][string]$Fixtures,
  [Parameter(Mandatory = $true)][string]$Out
)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $Out | Out-Null
$App = (Resolve-Path $App).Path

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms, System.IO.Compression.FileSystem
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class Peek {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; public uint pad1, pad2; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT m; [FieldOffset(0)] public KEYBDINPUT k; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string title);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr hwnd, StringBuilder text, int max);
  static void Send(INPUT i) { SendInput(1, new[] { i }, Marshal.SizeOf(typeof(INPUT))); }
  public static int Width { get { return GetSystemMetrics(0); } }
  public static int Height { get { return GetSystemMetrics(1); } }
  public static string Front { get { var t = new StringBuilder(64); GetClassNameW(GetForegroundWindow(), t, 64); return t.ToString(); } }
  public static void Mouse(int x, int y, uint flags) {
    var i = new INPUT { type = 0 };
    i.u.m.dx = x * 65535 / (Width - 1); i.u.m.dy = y * 65535 / (Height - 1);
    i.u.m.flags = flags | 0x8001; // ABSOLUTE | MOVE
    Send(i);
  }
  public static void Key(ushort vk, bool up) {
    var i = new INPUT { type = 1 };
    i.u.k.vk = vk; i.u.k.flags = up ? 2u : 0u;
    Send(i);
  }
}
'@
[Peek]::SetProcessDPIAware() | Out-Null

$failures = @()
$lines = New-Object System.Collections.Generic.List[string]
function Say($text) { Write-Host $text; $script:lines.Add($text) }
function Check($ok, $what) {
  if ($ok) { Say "ok: $what" } else { Say "FAILED: $what"; $script:failures += $what }
}
function Shot($name) {
  $bitmap = New-Object System.Drawing.Bitmap ([Peek]::Width), ([Peek]::Height)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.CopyFromScreen(0, 0, 0, 0, $bitmap.Size)
  $bitmap.Save((Join-Path $Out "$name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $graphics.Dispose(); $bitmap.Dispose()
}
# A key pressed for as long as a finger does.
function Press([uint16]$key) {
  [Peek]::Key($key, $false); Start-Sleep -Milliseconds 60; [Peek]::Key($key, $true)
}
$SPACE = 0x20; $ESC = 0x1B; $DOWN = 0x28; $F2 = 0x71; $F3 = 0x72; $HOME_KEY = 0x24
# Is there more than one plain colour in the middle of the screen?
function Is-Drawn {
  $bitmap = New-Object System.Drawing.Bitmap ([Peek]::Width), ([Peek]::Height)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.CopyFromScreen(0, 0, 0, 0, $bitmap.Size)
  $colours = @{}
  $points = 0
  for ($x = [int]($bitmap.Width * 0.1); $x -lt $bitmap.Width * 0.9; $x += 7) {
    for ($y = [int]($bitmap.Height * 0.1); $y -lt $bitmap.Height * 0.85; $y += 7) {
      $colour = $bitmap.GetPixel($x, $y).ToArgb()
      $colours[$colour] = 1 + [int]$colours[$colour]
      $points++
    }
  }
  $graphics.Dispose(); $bitmap.Dispose()
  $most = ($colours.Values | Measure-Object -Maximum).Maximum
  return ($most -lt $points * 0.95)
}
function Click($x, $y) {
  [Peek]::Mouse($x, $y, 0); Start-Sleep -Milliseconds 200
  [Peek]::Mouse($x, $y, 0x0002); Start-Sleep -Milliseconds 60
  [Peek]::Mouse($x, $y, 0x0004); Start-Sleep -Milliseconds 400
}

$log = Join-Path $env:APPDATA 'app.warraq.desktop\ring.log'
Remove-Item $log -ErrorAction SilentlyContinue
function Log { if (Test-Path $log) { [string](Get-Content $log -Raw) } else { '' } }
# What the log gained since `Mark`, waited for; answers how long it took, or -1.
$script:from = 0
function Mark { $script:from = (Log).Length }
function Since { $all = Log; if ($all.Length -gt $script:from) { $all.Substring($script:from) } else { '' } }
function Wait-Log($pattern, $seconds = 15) {
  $clock = [System.Diagnostics.Stopwatch]::StartNew()
  while ($clock.Elapsed.TotalSeconds -lt $seconds) {
    if ((Since) -match $pattern) { return [int]$clock.ElapsedMilliseconds }
    Start-Sleep -Milliseconds 40
  }
  return -1
}

# The files, named so that File Explorer lists them in this order.
$folder = Join-Path $env:RUNNER_TEMP 'peek-check'
New-Item -ItemType Directory -Force -Path $folder | Out-Null
Copy-Item (Join-Path $Fixtures 'layers/layers.pdf') (Join-Path $folder '1 first.pdf')
Copy-Item (Join-Path $Fixtures 'create/report-ar.docx') (Join-Path $folder '2 تقرير.docx')
Copy-Item (Join-Path $Fixtures 'create/budget-ar.xlsx') (Join-Path $folder '3 budget.xlsx')
Copy-Item (Join-Path $Fixtures 'create/photo-arabic.jpg') (Join-Path $folder '4 photo.jpg')
Copy-Item (Join-Path $Fixtures 'create/notes-ar.txt') (Join-Path $folder '5 notes.txt')
Copy-Item (Join-Path $Fixtures 'legacy/report-ar.doc') (Join-Path $folder '6 old.doc')
$packed = Join-Path $env:RUNNER_TEMP 'peek-packed'
New-Item -ItemType Directory -Force -Path $packed | Out-Null
Copy-Item (Join-Path $Fixtures 'create/notes-ar.txt') (Join-Path $packed 'inside.txt')
[System.IO.Compression.ZipFile]::CreateFromDirectory($packed, (Join-Path $folder '7 pack.zip'))
$onDesktop = Join-Path ([Environment]::GetFolderPath('Desktop')) 'zood-peek.pdf'
Copy-Item (Join-Path $Fixtures 'layers/layers.pdf') $onDesktop

function ExplorerToFront {
  $explorer = [Peek]::FindWindow('CabinetWClass', [NullString]::Value)
  if ($explorer -eq [IntPtr]::Zero) { throw 'File Explorer is not open' }
  # A tap of Alt lets this process hand the foreground over.
  Press 0x12
  [Peek]::SetForegroundWindow($explorer) | Out-Null
  Start-Sleep -Milliseconds 600
}
# The item named `$called` (with or without its ending), clicked.
function ClickItem($called) {
  $name = [System.Windows.Automation.AutomationElement]::NameProperty
  $bare = [System.IO.Path]::GetFileNameWithoutExtension($called)
  $kind = New-Object System.Windows.Automation.OrCondition `
    (New-Object System.Windows.Automation.PropertyCondition $name, $called),
    (New-Object System.Windows.Automation.PropertyCondition $name, $bare)
  foreach ($try in 1..10) {
    $item = [System.Windows.Automation.AutomationElement]::RootElement.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $kind)
    if ($item) {
      $box = $item.Current.BoundingRectangle
      Click ([int]($box.X + [Math]::Min(30, $box.Width / 2))) ([int]($box.Y + $box.Height / 2))
      return
    }
    Start-Sleep -Seconds 1
  }
  Shot "no-item"
  throw "$called is not on the screen"
}

$running = Start-Process -FilePath $App -ArgumentList '--background' -PassThru
try {
  Start-Sleep -Seconds 12
  Check (-not $running.HasExited) 'the app keeps running in the background'
  Start-Process explorer.exe "`"$folder`""
  Start-Sleep -Seconds 6
  ExplorerToFront
  ClickItem '1 first.pdf'

  # 1. Space on a PDF.
  Mark
  Press $SPACE
  $opened = Wait-Log 'quick view: shown'
  $drawn = Wait-Log 'shows pages of a PDF'
  Start-Sleep -Milliseconds 700
  Shot '1-pdf'
  Say "   on the screen after $opened ms, its page drawn after $drawn ms more"
  Check ($opened -ge 0) 'Space on a PDF opens the preview'
  Check ($drawn -ge 0) 'the PDF is drawn'
  Check ([Peek]::Front -eq 'CabinetWClass') "File Explorer keeps the keyboard (in front: $([Peek]::Front))"
  Check (-not ((Log) -match 'could not be read directly')) 'the selection is read directly, not the slow way'

  # 2. The arrow keys, and the window follows.
  foreach ($next in @(
      @('2-word', 'shows pages made from a document', 'a Word file'),
      @('3-excel', $null, 'an Excel file'),
      @('4-picture', 'shows picture', 'a picture'),
      @('5-text', 'shows text', 'a text file'),
      @('6-old-word', 'shows pages made from a document', 'an old Word file'),
      @('7-zip', 'shows archive', 'a zip'))) {
    Mark
    Press $DOWN
    if ($next[1]) {
      $took = Wait-Log $next[1]
      Check ($took -ge 0) "the down arrow shows $($next[2]) ($took ms)"
    } else {
      # The same kind of page as the one before is not noted twice: seen in its picture.
      Start-Sleep -Seconds 3
      Check (-not ((Since) -match 'shows a card')) "the down arrow does not fail on $($next[2]) (see its picture)"
    }
    Start-Sleep -Milliseconds 700
    Shot $next[0]
  }

  # 3. Each way of closing.
  Mark; Press $SPACE
  Check ((Wait-Log 'quick view: closed' 5) -ge 0) 'Space closes it'
  Start-Sleep -Milliseconds 500; Shot '8-closed'
  Mark; Press $SPACE
  $again = Wait-Log 'shows archive'
  Check ($again -ge 0) "Space opens it again ($again ms)"
  Mark; Press $ESC
  Check ((Wait-Log 'quick view: closed' 5) -ge 0) 'Esc closes it'
  Mark; Press $SPACE
  Check ((Wait-Log 'quick view: shown' 5) -ge 0) 'and Space opens it once more'
  Mark
  $notepad = Start-Process notepad.exe -PassThru
  Check ((Wait-Log 'quick view: closed' 10) -ge 0) 'another program coming to the front closes it'
  Get-Process -Id $notepad.Id -ErrorAction SilentlyContinue | Stop-Process -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 1

  # 4. Where Space is a space.
  ExplorerToFront
  ClickItem '5 notes.txt'
  Mark; Press $F2; Start-Sleep -Milliseconds 700
  Press $SPACE; Start-Sleep -Seconds 2
  Shot '9-renaming'
  Check (-not ((Since) -match 'quick view: shown')) 'Space while renaming a file opens nothing'
  Press $ESC; Start-Sleep -Milliseconds 700
  Mark; Press 0x36; Start-Sleep -Milliseconds 150   # "6", to jump to the old Word file
  Press $SPACE; Start-Sleep -Seconds 2
  Check (-not ((Since) -match 'quick view: shown')) 'Space in the middle of typing a file name opens nothing'
  Mark; Press $F3; Start-Sleep -Seconds 1
  Press $SPACE; Start-Sleep -Seconds 2
  Shot '10-searching'
  Check (-not ((Since) -match 'quick view: shown')) 'Space in the search box opens nothing'
  Press $ESC; Press $ESC; Start-Sleep -Seconds 1

  # 5. The desktop.
  $shell = New-Object -ComObject Shell.Application
  $shell.MinimizeAll(); Start-Sleep -Seconds 2
  ClickItem 'zood-peek.pdf'
  Mark; Press $SPACE
  $took = Wait-Log 'shows pages of a PDF'
  Start-Sleep -Milliseconds 700
  Shot '11-desktop'
  Check ($took -ge 0) "Space on a file on the desktop shows it ($took ms; in front: $([Peek]::Front))"

  # 6. The window's own button, in whichever language it speaks.
  Mark
  $name = [System.Windows.Automation.AutomationElement]::NameProperty
  $either = New-Object System.Windows.Automation.OrCondition `
    (New-Object System.Windows.Automation.PropertyCondition $name, 'Open in ZOOD PDF'),
    (New-Object System.Windows.Automation.PropertyCondition $name, 'فتح في محرر زود PDF')
  $button = $null
  foreach ($try in 1..8) {
    $button = [System.Windows.Automation.AutomationElement]::RootElement.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $either)
    if ($button) { break }
    Start-Sleep -Seconds 1
  }
  if ($button) {
    $box = $button.Current.BoundingRectangle
    Click ([int]($box.X + $box.Width / 2)) ([int]($box.Y + $box.Height / 2))
    Check ((Wait-Log 'quick view: opening in the editor' 5) -ge 0) 'its button opens the file in the editor'
    # The window can be there and still be frozen and white: it was, once.
    $drawn = $false
    foreach ($try in 1..25) {
      Start-Sleep -Seconds 1
      if (Is-Drawn) { $drawn = $true; break }
    }
    Start-Sleep -Seconds 3
    Shot '12-editor'
    Check $drawn 'the editor is drawn, not white'
    $running.Refresh()
    Check $running.Responding 'and the app answers'
  } else {
    Check $false 'the button "Open in ZOOD PDF" was found in the window'
  }
} catch {
  Check $false "the check itself: $($_.Exception.Message)"
  Shot 'stopped'
} finally {
  Set-Content (Join-Path $Out 'ring.log') (Log)
  Set-Content (Join-Path $Out 'results.txt') $lines
  Remove-Item $onDesktop -ErrorAction SilentlyContinue
  Get-Process -Id $running.Id -ErrorAction SilentlyContinue | Stop-Process -ErrorAction SilentlyContinue
}

if ($failures.Count -gt 0) { throw "quick view check failed: $($failures -join '; ')" }
Write-Host 'quick view check passed'
