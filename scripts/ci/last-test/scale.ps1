# The screen as the owner's PC has it: 200 %. Sets the largest screen the
# machine offers, then Windows' own scale for it, without signing out (the
# call the Settings app makes). Says what it got; -Scale 0 only looks.
param([int]$Scale = 200)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class Screens {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string name;
    public ushort spec, driver, size, extra; public uint fields; public int x, y; public uint orientation, fixedOutput;
    public short color, duplex, yres, tt, collate; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string form;
    public ushort log; public uint bits, width, height, flags, hz, a, b, c, d, e, f, g, h; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettingsW(string device, int mode, ref DEVMODE dm);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettingsW(ref DEVMODE dm, uint flags);
  [StructLayout(LayoutKind.Sequential)] public struct LUID { public uint low; public int high; }
  [StructLayout(LayoutKind.Sequential)] struct HEADER { public int type; public uint size; public LUID adapter; public uint id; }
  [StructLayout(LayoutKind.Sequential)] struct GET { public HEADER h; public int min, cur, max; }
  [StructLayout(LayoutKind.Sequential)] struct SET { public HEADER h; public int rel; }
  [DllImport("user32.dll")] static extern int GetDisplayConfigBufferSizes(uint flags, out uint paths, out uint modes);
  [DllImport("user32.dll")] static extern int QueryDisplayConfig(uint flags, ref uint paths, byte[] path, ref uint modes, byte[] mode, IntPtr topology);
  [DllImport("user32.dll")] static extern int DisplayConfigGetDeviceInfo(ref GET get);
  [DllImport("user32.dll")] static extern int DisplayConfigSetDeviceInfo(ref SET set);
  public static string Largest() {
    var best = new DEVMODE(); var dm = new DEVMODE(); dm.size = (ushort)Marshal.SizeOf(typeof(DEVMODE)); var all = new List<string>();
    for (int i = 0; EnumDisplaySettingsW(null, i, ref dm); i++) { all.Add(dm.width + "x" + dm.height); if ((long)dm.width * dm.height > (long)best.width * best.height) best = dm; }
    int said = ChangeDisplaySettingsW(ref best, 0);
    return "screens offered: " + string.Join(" ", new HashSet<string>(all)) + "; now " + best.width + "x" + best.height + " (" + said + ")";
  }
  static readonly int[] Steps = { 100, 125, 150, 175, 200, 225, 250, 300, 350, 400, 450, 500 };
  public static string Scale(int want) {
    uint paths, modes; GetDisplayConfigBufferSizes(2, out paths, out modes);
    if (paths == 0) return "no display path";
    var path = new byte[72 * paths]; var mode = new byte[64 * modes];
    int got = QueryDisplayConfig(2, ref paths, path, ref modes, mode, IntPtr.Zero);
    if (got != 0) return "display paths refused (" + got + ")";
    var adapter = new LUID { low = BitConverter.ToUInt32(path, 0), high = BitConverter.ToInt32(path, 4) }; uint id = BitConverter.ToUInt32(path, 8);
    var get = new GET(); get.h = new HEADER { type = -3, size = (uint)Marshal.SizeOf(typeof(GET)), adapter = adapter, id = id };
    got = DisplayConfigGetDeviceInfo(ref get);
    if (got != 0) return "the scale could not be read (" + got + ")";
    int recommended = -get.min;
    var said = "scale now " + Steps[recommended + get.cur] + " %, up to " + Steps[recommended + get.max] + " %";
    if (want == 0) return said;
    int at = Array.IndexOf(Steps, want) - recommended;
    if (at > get.max) return said + "; " + want + " % is not offered";
    var set = new SET(); set.h = new HEADER { type = -4, size = (uint)Marshal.SizeOf(typeof(SET)), adapter = adapter, id = id }; set.rel = at;
    got = DisplayConfigSetDeviceInfo(ref set);
    return said + "; set to " + want + " % (" + got + ")";
  }
}
'@
[Screens]::Largest()
Start-Sleep 2
[Screens]::Scale($Scale)
