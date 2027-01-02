# A PDF double-clicked in the very instant ZOOD ends (rows L208 and L265 of
# docs/bugs/BUGS.md), with "Keep the quick tools ready" off, so that ZOOD ends
# when its window closes.
#
# A second start hands its file to the ZOOD that runs, in a message to a window
# of it, and ends without looking whether the message was taken. The first half
# asks that window as fast as it can while ZOOD ends (a message ZOOD takes no
# notice of): each one that found the window and was not answered is a file
# that would have been lost. The second half starts the program itself, with a
# file each time, all round that instant, and looks that every file opened.
#   -Sample  a PDF
#   -Asked   how often ZOOD is ended while it is asked
#   -Rounds  how often it is ended while it is started, -Each times
param([Parameter(Mandatory = $true)][string]$Sample, [int]$Asked = 20, [int]$Rounds = 50, [int]$Each = 10)
$ErrorActionPreference = 'Stop'
$app = $env:ZOOD_APP
$data = "$env:APPDATA\app.warraq.desktop"
$out = Join-Path $env:RUNNER_TEMP 'leaving'
New-Item -ItemType Directory -Force $out, $data | Out-Null
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Diagnostics; using System.Runtime.InteropServices; using System.Threading;
public static class Leaving {
  [StructLayout(LayoutKind.Sequential)] struct Copy { public IntPtr kind; public int size; public IntPtr at; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowW(string cls, string name);
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SendMessageW(IntPtr h, uint m, IntPtr w, ref Copy c);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  delegate bool Each(IntPtr h, IntPtr data); struct Box { public int l, t, r, b; }
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Box b);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, System.Text.StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, System.Text.StringBuilder s, int n);
  public static string All = "";
  // The window with the document: the largest one that is seen on a screen. (The process' own "main window" is the one messages go to.)
  public static IntPtr Editor(int process) {
    IntPtr best = IntPtr.Zero; long size = 0; All = "";
    EnumWindows((h, d) => {
      uint p; GetWindowThreadProcessId(h, out p); if (p != process) return true;
      var t = new System.Text.StringBuilder(200); var c = new System.Text.StringBuilder(200); GetWindowTextW(h, t, 200); GetClassNameW(h, c, 200);
      Box b; GetWindowRect(h, out b); long a = (long)(b.r - b.l) * (b.b - b.t); bool seen = IsWindowVisible(h);
      if (seen) All += String.Format("  '{0}' ({1}) {2},{3} {4}x{5}\n", t, c, b.l, b.t, b.r - b.l, b.b - b.t);
      if (seen && b.l > -9000 && b.t > -9000 && c.ToString().Contains("Tauri") && t.Length > 0 && a > size) { best = h; size = a; }
      return true;
    }, IntPtr.Zero);
    return size > 160000 ? best : IntPtr.Zero;
  }
  const string Id = "app.warraq.desktop";
  static volatile bool stop; static long answered, lost, lastGood, firstLost, lastLost; static List<Thread> all;
  public static IntPtr Door() { return FindWindowW(Id + "-sic", Id + "-siw"); }
  public static void Close(IntPtr h) { PostMessageW(h, 0x10, IntPtr.Zero, IntPtr.Zero); }
  public static void Ask(int threads) {
    stop = false; answered = lost = lastGood = firstLost = lastLost = 0; all = new List<Thread>();
    for (int i = 0; i < threads; i++) { var t = new Thread(One); t.IsBackground = true; t.Start(); all.Add(t); }
  }
  static void One() {
    while (!stop) {
      IntPtr h = Door(); if (h == IntPtr.Zero) { Thread.SpinWait(50); continue; }
      var c = new Copy { kind = (IntPtr)7, size = 0, at = IntPtr.Zero };
      IntPtr r = SendMessageW(h, 0x4A, IntPtr.Zero, ref c); long now = Stopwatch.GetTimestamp();
      if (r != IntPtr.Zero) { Interlocked.Increment(ref answered); Interlocked.Exchange(ref lastGood, now); }
      else { Interlocked.Increment(ref lost); if (firstLost == 0) firstLost = now; lastLost = now; }
    }
  }
  public static string Said(long closed) {
    stop = true; foreach (var t in all) t.Join(2000);
    double us = 1e6 / Stopwatch.Frequency;
    return String.Format("{0}|{1}|{2:F1}|{3:F0}", answered, lost, lastGood == 0 ? 0 : (lastGood - closed) * us / 1000, lost == 0 ? 0 : (lastLost - lastGood) * us);
  }
  // Starts of the program at these times after the window was told to close, in milliseconds.
  public static long Start(string app, string[] files, double[] at, long closed) {
    var made = new List<Thread>();
    for (int i = 0; i < files.Length; i++) {
      int n = i; var t = new Thread(() => {
        long due = closed + (long)(at[n] * Stopwatch.Frequency / 1000);
        while (Stopwatch.GetTimestamp() < due) Thread.Sleep(0);
        Process.Start(new ProcessStartInfo(app, "\"" + files[n] + "\"") { UseShellExecute = false });
      }); t.Start(); made.Add(t);
    }
    foreach (var t in made) t.Join();
    return Stopwatch.GetTimestamp();
  }
}
'@
$env:WARRAQ_DEBUG = '1'
$script:run = 0
function Gone { Get-Process 'warraq-desktop*' -ErrorAction SilentlyContinue | Stop-Process -Force; $n = 0; while ((Get-Process 'warraq-desktop*' -ErrorAction SilentlyContinue) -and $n++ -lt 50) { Start-Sleep -Milliseconds 100 } }
function Text($file) { if (-not (Test-Path $file)) { return '' }; $s = [IO.File]::Open($file, 'Open', 'Read', 'ReadWrite'); try { (New-Object IO.StreamReader $s).ReadToEnd() } finally { $s.Dispose() } }
# ZOOD with one PDF, its page drawn, its window and its door there. Answers the process.
function Begin {
  Gone
  '{"ring":true,"background":false}' | Out-File -Encoding ascii "$data\quick-tools.json"
  '{"enabled":false}' | Out-File -Encoding ascii "$data\ask.json"
  Remove-Item "$env:LOCALAPPDATA\app.warraq.desktop" -Recurse -Force -ErrorAction SilentlyContinue
  $script:run++; $env:WARRAQ_DEBUG_LOG = Join-Path $out "said-$script:run.log"
  $p = Start-Process $app "`"$Sample`"" -PassThru
  for ($n = 0; $n -lt 300; $n++) {
    Start-Sleep -Milliseconds 100
    if ([Leaving]::Door() -ne 0 -and (Text $env:WARRAQ_DEBUG_LOG) -match 'embedpdf drew') {
      Start-Sleep -Milliseconds 1500; $script:window = [Leaving]::Editor($p.Id)
      if ($script:window -ne 0) { return $p }
    }
  }
  throw "ZOOD was not ready after 30 seconds: $(Text $env:WARRAQ_DEBUG_LOG)`n$([Leaving]::All)"
}

$lost = 0; $ends = @(); $gaps = @()
foreach ($i in 1..$Asked) {
  $p = Begin
  [Leaving]::Ask(2)
  $closed = [Diagnostics.Stopwatch]::GetTimestamp(); [Leaving]::Close($script:window)
  if (-not $p.WaitForExit(20000)) { [void][Leaving]::Said($closed); [void][Leaving]::Editor($p.Id); throw "ZOOD did not end: $(Text $env:WARRAQ_DEBUG_LOG)`n$(Text "$data\ring.log")`nits windows:`n$([Leaving]::All)" }
  $a, $l, $end, $gap = [Leaving]::Said($closed).Split('|')
  Write-Host "asked $i`: $a answered, $l found ZOOD and got no answer; the last answer $end ms after the close; the unanswered within $gap microseconds after it"
  $lost += [int]$l; if ([double]$end -gt 0) { $ends += [double]$end }; if ([int]$l) { $gaps += [double]$gap }
}
$middle = if ($ends) { ($ends | Sort-Object)[[int][Math]::Floor($ends.Count / 2)] } else { 200 }
Write-Host "ASKED: $lost found a ZOOD that ends and got no answer, in $($gaps.Count) of $Asked endings; ZOOD takes its last message about $middle ms after the close"

# How long a start needs until it hands its file over.
$p = Begin; $one = Join-Path $out 'one.pdf'; Copy-Item $Sample $one
$t0 = [Diagnostics.Stopwatch]::GetTimestamp(); $now = [Leaving]::Start($app, @($one), @(0), $t0)
while (-not (Text $env:WARRAQ_DEBUG_LOG).Contains('second launch files')) { Start-Sleep -Milliseconds 5; if (([Diagnostics.Stopwatch]::GetTimestamp() - $t0) / [Diagnostics.Stopwatch]::Frequency -gt 20) { throw 'the second start was never heard' } }
$needs = ([Diagnostics.Stopwatch]::GetTimestamp() - $t0) * 1000 / [Diagnostics.Stopwatch]::Frequency
Write-Host "a start hands its file over after about $([int]$needs) ms"

$missing = @(); $tries = 0; $handed = 0; $again = 0; $retried = 0
foreach ($i in 1..$Rounds) {
  $p = Begin
  # Each start of a round is aimed a little elsewhere round the instant.
  $files = @(); $at = @()
  foreach ($k in 0..($Each - 1)) { $f = Join-Path $out "r$i-$k.pdf"; Copy-Item $Sample $f; $files += $f; $at += [Math]::Max(0, $middle - $needs + (($i * 7 + $k * 23) % 70) - 25) }
  $closed = [Diagnostics.Stopwatch]::GetTimestamp(); [Leaving]::Close($script:window)
  [void][Leaving]::Start($app, $files, $at, $closed)
  $left = $files
  for ($n = 0; $n -lt 200 -and $left; $n++) { Start-Sleep -Milliseconds 100; $said = Text $env:WARRAQ_DEBUG_LOG; $left = @($files | Where-Object { $name = Split-Path -Leaf $_; $said -notmatch "(open requests( \([^)]*\))? = [^\n]*|outside: )$([regex]::Escape($name))" }) }
  $tries += $Each; $missing += $left
  $handed += ([regex]::Matches($said, 'second launch files')).Count
  $retried += ([regex]::Matches($said, 'not taken')).Count
  $ring = Text "$data\ring.log"; $again = ([regex]::Matches($ring, 'started again for it')).Count
  if ($left) { Write-Host "round $i`: NOT OPENED: $(($left | Split-Path -Leaf) -join ', ')"; Write-Host ($said -split "`n" | Select-Object -Last 25 | Out-String); Write-Host ($ring -split "`n" | Select-Object -Last 12 | Out-String) }
}
Write-Host "STARTED: $tries files round the instant, $($missing.Count) not opened; $handed handed to a running ZOOD, $again started again by the ZOOD that ended, $retried not taken and tried again"
Gone
if ($missing.Count) { exit 1 }
