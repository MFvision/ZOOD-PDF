# Answers Windows' own file windows for the tests that run in the installed
# app (installed.ts). It keeps running: one request a line on stdin, one
# answer a line on stdout, "ok ..." or "error ...".
#   panel            is a file window of ZOOD's open? "ok none", or "ok <name in its box>"
#   fill <text>      writes the name (or several, each in quotes) and presses Save or Open
#   keys <keys>      presses keys on the keyboard itself ({DOWN}{ENTER}), for what is Windows' and not the page's
#   press <x> <y>    a click of the mouse itself, at a place on the screen
#   cancel           presses Cancel
#   close            presses the close button of ZOOD's windows
#   signout          what every window hears when Windows signs out or restarts
#   windows          every window on the screen, and what a file window holds: for a failure's report
#   screen <file>    a picture of the whole screen
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
$in = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$answers = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$answers.AutoFlush = $true
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type @'
using System;
using System.Text;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class Panels {
  delegate bool EnumProc(IntPtr hwnd, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr hwnd, StringBuilder name, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr hwnd, StringBuilder name, int max);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeoutW(IntPtr hwnd, uint message, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);
  // WM_QUERYENDSESSION, then WM_ENDSESSION, to every window of the app and of its pages, seen or not.
  public static int SignOut() {
    var ids = new System.Collections.Generic.HashSet<uint>();
    foreach (var name in new [] { "warraq-desktop", "msedgewebview2" }) foreach (var p in Process.GetProcessesByName(name)) ids.Add((uint)p.Id);
    var windows = new System.Collections.Generic.List<IntPtr>();
    EnumWindows((hwnd, data) => { uint pid; GetWindowThreadProcessId(hwnd, out pid); if (ids.Contains(pid)) windows.Add(hwnd); return true; }, IntPtr.Zero);
    IntPtr said;
    foreach (var one in windows) SendMessageTimeoutW(one, 0x0011, IntPtr.Zero, IntPtr.Zero, 2, 5000, out said);
    foreach (var one in windows) SendMessageTimeoutW(one, 0x0016, (IntPtr)1, IntPtr.Zero, 2, 5000, out said);
    return windows.Count;
  }
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int x, int y, uint data, IntPtr extra);
  public static void Click(int x, int y) {
    SetCursorPos(x, y); System.Threading.Thread.Sleep(150);
    mouse_event(2, 0, 0, 0, IntPtr.Zero); System.Threading.Thread.Sleep(60); mouse_event(4, 0, 0, 0, IntPtr.Zero);
  }
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  public static string Front() {
    var hwnd = GetForegroundWindow(); uint pid; GetWindowThreadProcessId(hwnd, out pid);
    var title = new StringBuilder(128); GetWindowTextW(hwnd, title, 128);
    string process = "?"; try { process = Process.GetProcessById((int)pid).ProcessName; } catch { }
    return process + " [" + Class(hwnd) + "] '" + title + "'";
  }
  public static string All() {
    var said = new StringBuilder();
    EnumWindows((hwnd, data) => {
      if (!IsWindowVisible(hwnd)) return true;
      uint pid; GetWindowThreadProcessId(hwnd, out pid);
      var name = new StringBuilder(64); GetClassNameW(hwnd, name, 64);
      var title = new StringBuilder(128); GetWindowTextW(hwnd, title, 128);
      string process = "?"; try { process = Process.GetProcessById((int)pid).ProcessName; } catch { }
      said.Append(process + " [" + name + "] '" + title + "'; ");
      return true;
    }, IntPtr.Zero);
    return said.ToString();
  }
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr hwnd, EnumProc proc, IntPtr data);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr hwnd);
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr hwnd, int id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageW(IntPtr hwnd, uint message, IntPtr w, string text);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageW(IntPtr hwnd, uint message, IntPtr w, StringBuilder text);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr hwnd, uint message, IntPtr w, IntPtr l);
  static string Class(IntPtr hwnd) { var name = new StringBuilder(64); GetClassNameW(hwnd, name, 64); return name.ToString(); }
  // The name's box: the one text field in a list, which the folder's address and the search are not.
  // Asked for through Windows' oldest way, its messages: accessibility gave
  // the box and the buttons without their kind (2027-01-01).
  public static IntPtr NameBox(IntPtr panel) {
    IntPtr found = IntPtr.Zero;
    EnumChildWindows(panel, (hwnd, data) => {
      if (Class(hwnd) != "Edit" || !IsWindowVisible(hwnd) || Class(GetParent(hwnd)) != "ComboBox") return true;
      found = hwnd; return false;
    }, IntPtr.Zero);
    return found;
  }
  public static string Read(IntPtr box) { var text = new StringBuilder(1024); SendMessageW(box, 0x000D, (IntPtr)1024, text); return text.ToString(); }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageW(IntPtr hwnd, uint message, IntPtr w, IntPtr l);
  // Letter by letter, as keys do. Set in one piece, the box showed the new
  // name and the window saved under the one it had offered (2027-01-01).
  public static void Write(IntPtr box, string text) {
    SendMessageW(box, 0x00B1, IntPtr.Zero, (IntPtr)(-1));
    foreach (char letter in text) SendMessageW(box, 0x0102, (IntPtr)letter, (IntPtr)1);
  }
  // 1 is Save or Open, 2 is Cancel.
  public static bool Press(IntPtr panel, int id) { var button = GetDlgItem(panel, id); return button != IntPtr.Zero && PostMessageW(button, 0x00F5, IntPtr.Zero, IntPtr.Zero); }
  // Windows' own dialogs have the class #32770, whoever asked for them.
  public static IntPtr Find(string process) {
    IntPtr found = IntPtr.Zero;
    var ids = new System.Collections.Generic.HashSet<uint>();
    // The window that asks where a printed PDF goes belongs to the page's own process, or to Windows' printing.
    foreach (var name in new [] { process, "msedgewebview2", "splwow64", "printfilterpipelinesvc" })
      foreach (var p in Process.GetProcessesByName(name)) ids.Add((uint)p.Id);
    EnumWindows((hwnd, data) => {
      uint pid; GetWindowThreadProcessId(hwnd, out pid);
      if (!ids.Contains(pid) || !IsWindowVisible(hwnd)) return true;
      if (Class(hwnd) != "#32770") return true;
      found = hwnd; return false;
    }, IntPtr.Zero);
    return found;
  }
}
'@
$answers.WriteLine('ok ready')
while ($null -ne ($line = $in.ReadLine())) {
  $verb, $rest = $line -split ' ', 2
  try {
    switch ($verb) {
      'panel' {
        $panel = [Panels]::Find('warraq-desktop')
        $box = if ($panel -ne [IntPtr]::Zero) { [Panels]::NameBox($panel) } else { [IntPtr]::Zero }
        $answers.WriteLine($(if ($box -ne [IntPtr]::Zero) { "ok |$([Panels]::Read($box))" } else { 'ok none' }))
      }
      'fill' {
        $panel = [Panels]::Find('warraq-desktop')
        # A window that is still filling itself in throws away what was typed: once more, then.
        foreach ($i in 1..4) {
          Start-Sleep -Milliseconds 500
          $box = [Panels]::NameBox($panel)
          [Panels]::Write($box, $rest)
          Start-Sleep -Milliseconds 300
          $holds = [Panels]::Read($box)
          if ($holds -eq $rest) { break }
        }
        if ($holds -ne $rest) { throw "the name's box holds $holds" }
        if (-not [Panels]::Press($panel, 1)) { throw 'no button to press' }
        # This window gone, not every window: Save pressed twice opens the next one at once.
        foreach ($i in 1..50) { Start-Sleep -Milliseconds 100; if ([Panels]::Find('warraq-desktop') -ne $panel) { break } }
        if ([Panels]::Find('warraq-desktop') -eq $panel) { throw "the window is still there: $([Panels]::All())" }
        $answers.WriteLine('ok')
      }
      'keys' {
        # Nothing is brought to the front here: that closes the list that was opened.
        $front = [Panels]::Front()
        foreach ($key in [regex]::Matches($rest, '\{\w+\}|.')) { Start-Sleep -Milliseconds 250; [System.Windows.Forms.SendKeys]::SendWait($key.Value) }
        $answers.WriteLine("ok $front")
      }
      'press' { $x, $y = $rest -split ' '; [Panels]::Click([int]$x, [int]$y); $answers.WriteLine('ok') }
      'cancel' { [Panels]::Press([Panels]::Find('warraq-desktop'), 2) | Out-Null; $answers.WriteLine('ok') }
      'close' {
        foreach ($one in @(Get-Process warraq-desktop -ErrorAction SilentlyContinue)) { $one.CloseMainWindow() | Out-Null }
        $answers.WriteLine('ok')
      }
      'signout' { $answers.WriteLine("ok $([Panels]::SignOut())") }
      'windows' { $answers.WriteLine("ok $([Panels]::All())") }
      'screen' {
        $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
        $bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
        $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
        $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
        $bitmap.Save($rest)
        $small = New-Object System.Drawing.Bitmap $bitmap, ([int]($bounds.Width * 0.7)), ([int]($bounds.Height * 0.7))
        $small.Save(($rest -replace 'png$', 'jpg'), [System.Drawing.Imaging.ImageFormat]::Jpeg); $small.Dispose(); $graphics.Dispose(); $bitmap.Dispose()
        $answers.WriteLine('ok')
      }
      default { $answers.WriteLine("error no request called $verb") }
    }
  } catch { $answers.WriteLine("error $($_.Exception.Message -replace '\s+', ' ')") }
}
