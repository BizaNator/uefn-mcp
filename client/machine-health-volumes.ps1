# Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
# Resolve only the installed app and known UEFN project descriptors. The worker receives sizes only.
$ErrorActionPreference = 'Stop'
$inputData = ConvertFrom-Json $env:UEFN_HEALTH_VOLUME_INPUT
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class PresenceVolume {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern uint GetDriveType(string root);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool GetVolumePathName(string path, StringBuilder volume, uint capacity);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern uint GetFinalPathNameByHandle(SafeFileHandle file, StringBuilder path, uint capacity, uint flags);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool GetDiskFreeSpaceEx(string path, out ulong free, out ulong capacity, out ulong totalFree);

    public static string LocalVolume(string path) {
        if (String.IsNullOrEmpty(path) || path.Length > 480 || !System.Text.RegularExpressions.Regex.IsMatch(path, @"^[A-Za-z]:[\\/]")) return null;
        string root = System.IO.Path.GetPathRoot(path);
        if (!IsLocal(GetDriveType(root))) return null;
        StringBuilder mount = new StringBuilder(512);
        if (!GetVolumePathName(path, mount, (uint)mount.Capacity) || !IsLocal(GetDriveType(mount.ToString()))) return null;
        // A handle resolves junctions and aliases to the underlying volume, even with different drive letters.
        const uint ShareAll = 7, OpenExisting = 3, BackupSemantics = 0x02000000, VolumeNameGuid = 1;
        using (SafeFileHandle file = CreateFile(path, 0, ShareAll, IntPtr.Zero, OpenExisting, BackupSemantics, IntPtr.Zero)) {
            if (file.IsInvalid) return null;
            StringBuilder name = new StringBuilder(512);
            uint length = GetFinalPathNameByHandle(file, name, (uint)name.Capacity, VolumeNameGuid);
            if (length == 0 || length >= name.Capacity) return null;
            string resolved = name.ToString();
            if (!resolved.StartsWith(@"\\?\Volume{", StringComparison.OrdinalIgnoreCase)) return null;
            int end = resolved.IndexOf('}');
            return end > 0 ? resolved.Substring(0, end + 1) + "\\" : null;
        }
    }

    private static bool IsLocal(uint drive) { return drive == 2 || drive == 3; }

    public static ulong[] Size(string volume) {
        ulong free, capacity, totalFree;
        if (!GetDiskFreeSpaceEx(volume, out free, out capacity, out totalFree) || capacity == 0 || free > capacity) return null;
        return new ulong[] { free, capacity };
    }
}
'@

$sizes = @{}
function Read-Size($volume) {
    if (!$volume) { return }
    if (!$sizes.ContainsKey($volume)) {
        $bytes = [PresenceVolume]::Size($volume)
        if ($null -ne $bytes) {
            $sizes[$volume] = @{ free_gb = [double]$bytes[0] / 1e9; total_gb = [double]$bytes[1] / 1e9 }
        }
    }
    return $sizes[$volume]
}

$partial = $false
$remainingEntries = 512
function Find-Projects($folder, $limit, $filter) {
    if (!($folder -and [PresenceVolume]::LocalVolume($folder) -and [IO.Directory]::Exists($folder))) { return }
    $walk = [IO.Directory]::EnumerateFileSystemEntries($folder).GetEnumerator()
    try {
        for ($i = 0; $i -lt $limit; $i++) {
            if (!$walk.MoveNext()) { return }
            if ($script:remainingEntries -eq 0) { $script:partial = $true; return }
            $script:remainingEntries--
            if (& $filter $walk.Current) { $walk.Current }
        }
        if ($walk.MoveNext()) { $script:partial = $true }
    } finally { $walk.Dispose() }
}

$projects = @{}
function Save-Project($file) {
    if (!$file -or !([string]$file).EndsWith('.uefnproject', [StringComparison]::OrdinalIgnoreCase)) { return }
    $volume = [PresenceVolume]::LocalVolume($file)
    if (!$volume -or ![IO.File]::Exists($file)) { return }
    $metric = Read-Size $volume
    if ($null -eq $metric) { $script:partial = $true; return }
    $projects[$volume] = $metric
}

function Read-ProjectHint($hint) {
    if (!$hint) { return }
    if (([string]$hint).EndsWith('.uefnproject', [StringComparison]::OrdinalIgnoreCase)) { Save-Project $hint; return }
    foreach ($file in @(Find-Projects $hint 128 { param($p) $p.EndsWith('.uefnproject', [StringComparison]::OrdinalIgnoreCase) })) {
        Save-Project $file
    }
}

$app = $null
$system = $null
if ($inputData.app) {
    $volume = [PresenceVolume]::LocalVolume($inputData.app)
    if ($volume -and [IO.File]::Exists($inputData.app)) { $app = Read-Size $volume }
}
if ($inputData.system) {
    $volume = [PresenceVolume]::LocalVolume($inputData.system)
    if ($volume -and [IO.Directory]::Exists($inputData.system)) { $system = Read-Size $volume }
}

try { Read-ProjectHint $inputData.project } catch { $partial = $true }
try { Read-ProjectHint $inputData.activeProject } catch { $partial = $true }

# UEFN's normal creation directory, including a relocated Windows Documents folder.
$documents = if ($inputData.projectHome) { $inputData.projectHome } else { [Environment]::GetFolderPath('MyDocuments') }
if ($documents) {
    try {
        $projectFolder = [IO.Path]::Combine($documents, 'Fortnite Projects')
        foreach ($entry in @(Find-Projects $projectFolder 128 { param($p) [PresenceVolume]::LocalVolume($p) -and [IO.Directory]::Exists($p) })) {
            Read-ProjectHint $entry
        }
    } catch { $partial = $true }
}

# The existing editor log's project-open marker identifies .uefnproject paths outside Documents.
# Read the head where startup records are written, with strict count and byte ceilings.
if ($inputData.logs) {
    try {
        $logs = @(Find-Projects $inputData.logs 64 { param($p) [IO.Path]::GetFileName($p) -match '^UnrealEditorFortnite(_\d+)?\.log$' })
        if ($logs.Count -gt 6) { $partial = $true }
        foreach ($log in ($logs | Sort-Object { [IO.File]::GetLastWriteTimeUtc($_) } -Descending | Select-Object -First 6)) {
            if (![PresenceVolume]::LocalVolume($log)) { continue }
            try {
                $stream = [IO.File]::Open($log, 'Open', 'Read', [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete)
                try {
                    $bytes = [byte[]]::new(1048576)
                    $count = $stream.Read($bytes, 0, $bytes.Length)
                    $head = [Text.Encoding]::UTF8.GetString($bytes, 0, $count)
                    $match = [regex]::Matches($head, "LogValkyrie: Opening project '([^'`r`n]+\.uefnproject)'") | Select-Object -Last 1
                    if ($match) { Save-Project $match.Groups[1].Value }
                    elseif ($stream.Length -gt $bytes.Length) { $partial = $true }
                } finally { $stream.Dispose() }
            } catch { $partial = $true }
        }
    } catch { $partial = $true }
}

$ordered = @($projects.Values | Sort-Object -Property @{ Expression = { $_.free_gb } }, @{ Expression = { $_.total_gb } })
$epicLocal = [bool]($inputData.epic -and [PresenceVolume]::LocalVolume($inputData.epic) -and [IO.Directory]::Exists($inputData.epic))
@{
    app = $app
    system = $system
    projects = @($ordered | Select-Object -First 16)
    truncated = ($partial -or $ordered.Count -gt 16)
    epicLocal = $epicLocal
} | ConvertTo-Json -Depth 4 -Compress
