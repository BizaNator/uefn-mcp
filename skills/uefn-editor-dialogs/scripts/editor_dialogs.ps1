# uefn-mcp CLIENT backend for get_editor_dialogs / dismiss_editor_dialog.
#
# Lists the visible top-level windows of the UEFN editor process(es) as one JSON line.
# A modal dialog blocks the editor game thread, so relay calls time out while it is open.
# Dialogs often open on another monitor or behind other apps, so a screenshot of the
# editor monitor alone misses them. Window enumeration does not need the game thread.
#
# Read-only unless -Raise or -Close is given. GetWindowText on another process's window
# reads the cached caption and sends no message, so a hung editor cannot block this script.
# -Raise and -Close only act on windows owned by the editor process(es) found here.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File editor_dialogs.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File editor_dialogs.ps1 -Raise 1234,5678
#   powershell -NoProfile -ExecutionPolicy Bypass -File editor_dialogs.ps1 -Close 1234
#
# -Raise toggles HWND_TOPMOST then HWND_NOTOPMOST so the window lands on top without
# staying pinned (a background process cannot SetForegroundWindow).
# -Close posts WM_CLOSE only when the title is "Custom Material Detected" (the one
# single-button notice). The main editor window, Verse Build / Validation Errors,
# Save Content, Make Assets Private, and every other title are refused.
param(
    [int]$EditorPid = 0,
    [string]$ProcessName = 'UnrealEditorFortnite-Win64-Shipping',
    [string]$Raise = '',
    [string]$Close = ''
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

$source = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class UefnMcpEditorWindows
{
    public delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hwnd);

    public class Win
    {
        public long Hwnd; public uint Pid; public string Title; public string ClassName;
        public int Left; public int Top; public int Right; public int Bottom;
        public bool Enabled; public long Owner;
    }

    public static List<Win> List(uint[] pids)
    {
        var wanted = new HashSet<uint>(pids);
        var found = new List<Win>();
        EnumWindows((h, l) =>
        {
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            if (!wanted.Contains(pid) || !IsWindowVisible(h)) return true;
            var title = new StringBuilder(512);
            GetWindowText(h, title, title.Capacity);
            var cls = new StringBuilder(256);
            GetClassName(h, cls, cls.Capacity);
            RECT r;
            GetWindowRect(h, out r);
            found.Add(new Win
            {
                Hwnd = h.ToInt64(), Pid = pid, Title = title.ToString(), ClassName = cls.ToString(),
                Left = r.Left, Top = r.Top, Right = r.Right, Bottom = r.Bottom,
                Enabled = IsWindowEnabled(h), Owner = GetWindow(h, 4).ToInt64()
            });
            return true;
        }, IntPtr.Zero);
        return found;
    }

    public static bool Owns(uint[] pids, long hwnd)
    {
        var h = new IntPtr(hwnd);
        if (!IsWindow(h)) return false;
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        return Array.IndexOf(pids, pid) >= 0;
    }

    public static bool Raise(long hwnd)
    {
        // SWP_NOSIZE | SWP_NOMOVE | SWP_SHOWWINDOW
        var h = new IntPtr(hwnd);
        bool a = SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x43);
        bool b = SetWindowPos(h, new IntPtr(-2), 0, 0, 0, 0, 0x43);
        return a && b;
    }

    // Empty string means WM_CLOSE was posted. Any other string is a refusal.
    // Title check is here so a caller cannot close the main window or a dialog
    // the catalogue refuses, even if it passes that hwnd to -Close.
    public static string CloseIfSafe(long hwnd)
    {
        var h = new IntPtr(hwnd);
        if (!IsWindow(h)) return "not a window";
        var text = new StringBuilder(512);
        GetWindowText(h, text, text.Capacity);
        var title = text.ToString().Trim();
        if (!string.Equals(title, "Custom Material Detected", StringComparison.OrdinalIgnoreCase))
            return "not a known safe notice";
        // WM_CLOSE, posted so a busy editor cannot block this call.
        if (!PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero)) return "PostMessage failed";
        return "";
    }
}
'@

function Split-Hwnds([string]$text) {
    $list = @()
    foreach ($part in ($text -split '[,; ]+')) {
        if ($part -match '^\d+$') { $list += [long]$part }
    }
    return ,$list
}

$out = [ordered]@{
    ok          = $true
    processName = $ProcessName
    processes   = @()
    windows     = @()
    raised      = @()
    closed      = @()
    refused     = @()
}

try {
    if ($EditorPid -gt 0) {
        $procs = @(Get-Process -Id $EditorPid -ErrorAction SilentlyContinue)
    } else {
        $procs = @(Get-Process -Name $ProcessName -ErrorAction SilentlyContinue)
    }
    $out.processes = @($procs | ForEach-Object { [ordered]@{ pid = $_.Id; name = $_.ProcessName } })
    if ($procs.Count -gt 0) {
        Add-Type -TypeDefinition $source -Language CSharp
        [uint32[]]$pids = @($procs | ForEach-Object { [uint32]$_.Id })

        foreach ($h in (Split-Hwnds $Raise)) {
            if ([UefnMcpEditorWindows]::Owns($pids, $h)) {
                if ([UefnMcpEditorWindows]::Raise($h)) { $out.raised += $h }
                else { $out.refused += [ordered]@{ hwnd = $h; reason = 'SetWindowPos failed' } }
            } else {
                $out.refused += [ordered]@{ hwnd = $h; reason = 'not an editor window' }
            }
        }
        foreach ($h in (Split-Hwnds $Close)) {
            if (-not [UefnMcpEditorWindows]::Owns($pids, $h)) {
                $out.refused += [ordered]@{ hwnd = $h; reason = 'not an editor window' }
            } else {
                $reason = [UefnMcpEditorWindows]::CloseIfSafe($h)
                if ($reason -eq '') { $out.closed += $h }
                else { $out.refused += [ordered]@{ hwnd = $h; reason = $reason } }
            }
        }

        $out.windows = @([UefnMcpEditorWindows]::List($pids) | ForEach-Object {
            [ordered]@{
                hwnd      = $_.Hwnd
                pid       = $_.Pid
                title     = $_.Title
                className = $_.ClassName
                rect      = [ordered]@{ left = $_.Left; top = $_.Top; right = $_.Right; bottom = $_.Bottom }
                enabled   = $_.Enabled
                owner     = $_.Owner
            }
        })
    }
} catch {
    $out.ok = $false
    $out.error = $_.Exception.Message
}

[Console]::Out.WriteLine((ConvertTo-Json -InputObject $out -Depth 6 -Compress))
