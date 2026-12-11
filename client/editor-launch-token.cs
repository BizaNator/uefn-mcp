// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class UefnLifecycleToken
{
    private const uint ProcessQueryLimitedInformation = 0x1000;
    private const uint TokenAssignPrimary = 0x0001;
    private const uint TokenDuplicate = 0x0002;
    private const uint TokenQuery = 0x0008;
    private const uint CreateUnicodeEnvironment = 0x00000400;
    private const int TokenUser = 1;
    private const int TokenSessionId = 12;
    private const int TokenElevation = 20;
    private const int TokenIntegrityLevel = 25;

    public sealed class Identity
    {
        public string UserSid;
        public int IntegrityLevel;
        public int SessionId;
        public bool Elevated;
        public bool IsMedium { get { return !Elevated && IntegrityLevel >= 0x2000 && IntegrityLevel < 0x3000; } }
    }

    public sealed class StartedEditor
    {
        public int Pid;
        public long StartTicks;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct StartupInfo
    {
        public int Size;
        public string Reserved, Desktop, Title;
        public int X, Y, XSize, YSize, XChars, YChars, FillAttribute, Flags;
        public short ShowWindow, ReservedSize;
        public IntPtr ReservedBytes, StdInput, StdOutput, StdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo
    {
        public IntPtr Process, Thread;
        public int Pid, ThreadId;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern SafeProcessHandle OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(SafeProcessHandle process, uint access, out SafeAccessTokenHandle token);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(SafeAccessTokenHandle token, int type, IntPtr value, int size, out int used);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool DuplicateTokenEx(SafeAccessTokenHandle token, uint access, IntPtr attributes, int level, int type, out SafeAccessTokenHandle primary);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern bool CreateProcessWithTokenW(SafeAccessTokenHandle token, uint logonFlags, string application,
        StringBuilder commandLine, uint flags, IntPtr environment, string directory, ref StartupInfo startup, out ProcessInfo process);
    [DllImport("userenv.dll", SetLastError = true)]
    private static extern bool CreateEnvironmentBlock(out IntPtr environment, SafeAccessTokenHandle token, bool inherit);
    [DllImport("userenv.dll")]
    private static extern bool DestroyEnvironmentBlock(IntPtr environment);
    [DllImport("user32.dll")]
    private static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);

    private static Win32Exception LastError(string operation)
    {
        int code = Marshal.GetLastWin32Error();
        return new Win32Exception(code, operation + " failed (Win32 " + code + ")");
    }

    private static SafeAccessTokenHandle OpenToken(int pid, uint access)
    {
        using (SafeProcessHandle process = OpenProcess(ProcessQueryLimitedInformation, false, pid))
        {
            if (process.IsInvalid) throw LastError("OpenProcess");
            SafeAccessTokenHandle token;
            if (!OpenProcessToken(process, access, out token)) throw LastError("OpenProcessToken");
            return token;
        }
    }

    private static int ReadTokenInt(SafeAccessTokenHandle token, int kind)
    {
        IntPtr buffer = Marshal.AllocHGlobal(sizeof(int));
        try
        {
            int size;
            if (!GetTokenInformation(token, kind, buffer, sizeof(int), out size)) throw LastError("GetTokenInformation");
            return Marshal.ReadInt32(buffer);
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    // TokenUser and TokenIntegrityLevel both begin with a SID_AND_ATTRIBUTES.
    private static string ReadTokenSid(SafeAccessTokenHandle token, int kind)
    {
        int size;
        GetTokenInformation(token, kind, IntPtr.Zero, 0, out size);
        if (size <= 0) throw LastError("GetTokenInformation");
        IntPtr buffer = Marshal.AllocHGlobal(size);
        try
        {
            if (!GetTokenInformation(token, kind, buffer, size, out size)) throw LastError("GetTokenInformation");
            return new SecurityIdentifier(Marshal.ReadIntPtr(buffer)).Value;
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    private static Identity Inspect(SafeAccessTokenHandle token)
    {
        string integrity = ReadTokenSid(token, TokenIntegrityLevel);
        return new Identity {
            UserSid = ReadTokenSid(token, TokenUser),
            IntegrityLevel = int.Parse(integrity.Substring(integrity.LastIndexOf('-') + 1)),
            SessionId = ReadTokenInt(token, TokenSessionId),
            Elevated = ReadTokenInt(token, TokenElevation) != 0
        };
    }

    public static Identity ReadProcess(int pid)
    {
        using (SafeAccessTokenHandle token = OpenToken(pid, TokenQuery)) return Inspect(token);
    }

    private static int DesktopShellPid()
    {
        IntPtr shell = GetShellWindow();
        int pid;
        if (shell == IntPtr.Zero || GetWindowThreadProcessId(shell, out pid) == 0 || pid <= 0)
            throw new InvalidOperationException("The active desktop shell could not be identified");
        return pid;
    }

    private static void VerifyDesktopToken(Identity identity, string expectedSid, int expectedSession)
    {
        if (identity.UserSid != expectedSid || identity.SessionId != expectedSession)
            throw new InvalidOperationException("Desktop shell belongs to another Windows user or session");
        if (!identity.IsMedium) throw new InvalidOperationException("Desktop shell must run at medium integrity");
    }

    public static void CheckDesktop(string userSid, int sessionId)
    {
        VerifyDesktopToken(ReadProcess(DesktopShellPid()), userSid, sessionId);
    }

    public static StartedEditor StartFromDesktop(string exe, string arguments, string userSid, int sessionId)
    {
        using (SafeAccessTokenHandle shell = OpenToken(DesktopShellPid(), TokenQuery | TokenDuplicate))
        {
            VerifyDesktopToken(Inspect(shell), userSid, sessionId);
            SafeAccessTokenHandle primary;
            if (!DuplicateTokenEx(shell, TokenAssignPrimary | TokenDuplicate | TokenQuery, IntPtr.Zero, 2, 1, out primary))
                throw LastError("DuplicateTokenEx");
            using (primary)
            {
                IntPtr environment;
                if (!CreateEnvironmentBlock(out environment, primary, false)) throw LastError("CreateEnvironmentBlock");
                try
                {
                    StartupInfo startup = new StartupInfo { Size = Marshal.SizeOf(typeof(StartupInfo)) };
                    ProcessInfo process;
                    StringBuilder command = new StringBuilder("\"" + exe + "\" " + arguments);
                    if (!CreateProcessWithTokenW(primary, 0, exe, command, CreateUnicodeEnvironment, environment, Path.GetDirectoryName(exe), ref startup, out process))
                        throw LastError("CreateProcessWithTokenW");
                    try
                    {
                        long created, exited, kernel, user;
                        if (!GetProcessTimes(process.Process, out created, out exited, out kernel, out user)) throw LastError("GetProcessTimes");
                        return new StartedEditor { Pid = process.Pid, StartTicks = DateTime.FromFileTimeUtc(created).Ticks };
                    }
                    finally { CloseHandle(process.Thread); CloseHandle(process.Process); }
                }
                finally { DestroyEnvironmentBlock(environment); }
            }
        }
    }
}
