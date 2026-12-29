// Batcave's Windows service host, and the few Windows calls Node can't make. Compiled at install by the C# compiler that
// ships with .NET Framework 4 on every Windows (csc.exe), from this file in the signed release: no third-party program.
//
//   BatcaveService.exe                       started by the Service Control Manager as the Batcave service
//   BatcaveService.exe console [--app <dir>] the same host in the foreground (tests): "stop" on stdin, or its end, stops it
//   BatcaveService.exe dir <path> <sddl>     makes the folder with that security, or gives an existing one that security;
//                                            never through a link: a junction anywhere in the path is refused, and
//                                            nothing inside the folder is touched (no inheritance walk)
//   BatcaveService.exe rmtree <path>         deletes a folder and everything in it with an administrator's backup rights
//                                            (the batcave's own folder lets no administrator in otherwise); a link or
//                                            junction inside is deleted itself, never followed
//   BatcaveService.exe sddl <path>           a folder's or file's owner and access list, as SDDL (no link followed)
//   BatcaveService.exe pipe-acl <name> <sddl> sets a named pipe's owner and access list; {self} in the SDDL is this
//                                            process's own account (the gateway runs this on its own pipes)
//   BatcaveService.exe pipe-sddl <name>      a named pipe's owner and access list, as SDDL
//
// The host runs <app>\node.exe <app>\gateway\service-win.mjs, which starts the gateway with an IPC channel and stops it
// with a 'stop' message. The host asks it to stop by writing "stop" on its stdin (a Node program can't catch a Windows
// stop any other way). If it stops by itself, it is started again (2 s, doubling to a minute; back to 2 s after two
// minutes up), as launchd's KeepAlive does on a Mac. Everything it starts is in a job object that dies with the host, so
// a host that is killed leaves no gateway or browser behind. Started with the parameter "forget" (sc start Batcave
// forget, by an uninstall), it removes the batcave's TPM key as the service account, which owns it, and stops.
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

public class BatcaveService : ServiceBase
{
    public static int Main(string[] args)
    {
        try
        {
            if (args.Length == 0) { ServiceBase.Run(new BatcaveService()); return 0; }
            switch (args[0])
            {
                case "console": return Console_(args);
                case "dir": Need(args, 3); Win.Dir(args[1], args[2]); return 0;
                case "rmtree": Need(args, 2); Win.RmTree(args[1]); return 0;
                case "sddl": Need(args, 2); Console.WriteLine(Win.PathSddl(args[1])); return 0;
                case "pipe-acl": Need(args, 3); Win.PipeAcl(args[1], args[2]); return 0;
                case "pipe-sddl": Need(args, 2); Console.WriteLine(Win.PipeSddl(args[1])); return 0;
                default: throw new ArgumentException("unknown command " + args[0]);
            }
        }
        catch (Exception e) { Console.Error.WriteLine("BatcaveService: " + e.Message); return 1; }
    }
    static void Need(string[] a, int n) { if (a.Length != n) throw new ArgumentException("usage: see the top of BatcaveService.cs"); }

    static int Console_(string[] args)
    {
        string app = AppDir();
        for (int i = 1; i + 1 < args.Length; i += 2) if (args[i] == "--app") app = Path.GetFullPath(args[i + 1]);
        Host h = new Host(app, null, Console.Error.WriteLine);
        h.Start();
        string line;
        while ((line = Console.In.ReadLine()) != null && line.Trim() != "stop") { }
        h.Stop();
        return 0;
    }
    static string AppDir() { return Path.GetDirectoryName(Path.GetFullPath(System.Reflection.Assembly.GetExecutingAssembly().Location)); }

    Host host;
    public BatcaveService() { ServiceName = "Batcave"; CanStop = true; CanShutdown = true; AutoLog = false; }
    protected override void OnStart(string[] args)
    {
        string mode = args.Length > 0 ? args[0] : null;
        if (mode != null && mode != "forget") throw new ArgumentException("unknown start parameter");
        host = new Host(AppDir(), mode, Note);
        if (mode == "forget") { new Thread(Forget) { IsBackground = true }.Start(); return; }
        host.Start();
    }
    void Forget() { ExitCode = host.RunOnce("forget") == 0 ? 0 : 1; Stop(); }
    protected override void OnStop() { RequestAdditionalTime(30000); if (host != null) host.Stop(); }
    protected override void OnShutdown() { OnStop(); }
    void Note(string m) { try { EventLog.WriteEntry("Batcave: " + m); } catch { } }   // no event source registered: then nowhere
}

// Starts the gateway's launcher and keeps it running until asked to stop.
class Host
{
    readonly string app; readonly Action<string> say; readonly string mode;
    readonly object gate = new object();
    Process child; bool stopping; Thread loop; IntPtr job;
    public Host(string app, string mode, Action<string> say) { this.app = app; this.mode = mode; this.say = say; job = Win.KillOnCloseJob(); }

    Process Launch(string verb)
    {
        string node = Path.Combine(app, "node.exe"), script = Path.Combine(app, "gateway", "service-win.mjs");
        if (!File.Exists(node) || !File.Exists(script)) throw new FileNotFoundException("no node.exe or gateway\\service-win.mjs in " + app);
        ProcessStartInfo si = new ProcessStartInfo(node, Quote(script) + (verb == null ? "" : " " + verb));
        si.UseShellExecute = false; si.RedirectStandardInput = true; si.CreateNoWindow = true; si.WorkingDirectory = app;
        Process p = Process.Start(si);
        Win.Assign(job, p);
        return p;
    }
    static string Quote(string s) { return "\"" + s + "\""; }

    public int RunOnce(string verb)
    {
        try { Process p = Launch(verb); p.StandardInput.Close(); if (!p.WaitForExit(60000)) { p.Kill(); return 1; } return p.ExitCode; }
        catch (Exception e) { say(e.Message); return 1; }
    }

    public void Start() { loop = new Thread(Run) { IsBackground = true }; loop.Start(); }
    void Run()
    {
        int wait = 2000;
        while (true)
        {
            DateTime began = DateTime.UtcNow;
            Process p;
            lock (gate) { if (stopping) return; p = child = Launch(null); }
            p.WaitForExit();
            lock (gate) { if (stopping) return; }
            say("the gateway stopped by itself (exit code " + p.ExitCode + "); starting it again");
            if ((DateTime.UtcNow - began).TotalSeconds > 120) wait = 2000;
            for (int slept = 0; slept < wait; slept += 200) { Thread.Sleep(200); lock (gate) { if (stopping) return; } }
            wait = Math.Min(wait * 2, 60000);
        }
    }

    // "stop" to the launcher, which sends 'stop' to the gateway over IPC and waits for it to tidy up. 25 seconds, then
    // the job is closed, which ends whatever is left.
    public void Stop()
    {
        Process p;
        lock (gate) { stopping = true; p = child; }
        if (p != null && !p.HasExited)
        {
            try { p.StandardInput.WriteLine("stop"); p.StandardInput.Close(); } catch { }
            if (!p.WaitForExit(25000)) say("the gateway did not stop in 25 seconds; ending it");
        }
        Win.CloseJob(job);
    }
}

static class Win
{
    const uint READ_CONTROL = 0x20000, WRITE_DAC = 0x40000, WRITE_OWNER = 0x80000;
    const uint OWNER = 1, DACL = 4;
    const uint OPEN_EXISTING = 3, BACKUP_SEMANTICS = 0x02000000, OPEN_REPARSE_POINT = 0x00200000;
    const uint ATTR_DIRECTORY = 0x10, ATTR_REPARSE = 0x400;

    [StructLayout(LayoutKind.Sequential)] struct SECURITY_ATTRIBUTES { public int nLength; public IntPtr sd; public int inherit; }
    [StructLayout(LayoutKind.Sequential)] struct FILE_INFO { public uint attrs; public long c, a, w; public uint serial, sizeHigh, sizeLow, links, idHigh, idLow; }
    [StructLayout(LayoutKind.Sequential)] struct BASIC_LIMIT { public long a, b; public uint flags; public UIntPtr min, max; public uint procs; public UIntPtr affinity; public uint prio, sched; }
    [StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS { public ulong a, b, c, d, e, f; }
    [StructLayout(LayoutKind.Sequential)] struct EXTENDED_LIMIT { public BASIC_LIMIT basic; public IO_COUNTERS io; public UIntPtr pm, jm, ppm, pjm; }

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(string s, uint rev, out IntPtr sd, out uint size);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool ConvertSecurityDescriptorToStringSecurityDescriptorW(IntPtr sd, uint rev, uint info, out IntPtr s, out uint len);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool SetKernelObjectSecurity(SafeFileHandle h, uint info, IntPtr sd);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetKernelObjectSecurity(SafeFileHandle h, uint info, byte[] sd, uint len, out uint need);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr sa, uint disp, uint flags, IntPtr t);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateDirectoryW(string path, ref SECURITY_ATTRIBUTES sa);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern uint GetFinalPathNameByHandleW(SafeFileHandle h, StringBuilder b, uint n, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetFileInformationByHandle(SafeFileHandle h, out FILE_INFO i);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool WaitNamedPipeW(string name, uint ms);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr p);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetFileInformationByHandleEx(SafeFileHandle h, int cls, byte[] buf, uint n);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetFileInformationByHandle(SafeFileHandle h, int cls, ref uint info, uint n);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObjectW(IntPtr sa, string name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int cls, ref EXTENDED_LIMIT i, uint n);
    [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr p);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr t);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool LookupPrivilegeValueW(string sys, string name, out long luid);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool AdjustTokenPrivileges(IntPtr t, bool all, ref TOKEN_PRIV p, uint n, IntPtr prev, IntPtr ret);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [StructLayout(LayoutKind.Sequential, Pack = 4)] struct TOKEN_PRIV { public uint count; public long luid; public uint attrs; }

    static Exception Fail(string what) { return new Exception(what + ": " + new Win32Exception(Marshal.GetLastWin32Error()).Message); }

    // An administrator may set a folder's owner to SYSTEM and change a folder it can't open only with these switched on.
    // Not held (a test as a normal user): nothing happens, and only what that user may do is done.
    static void Privileges()
    {
        IntPtr t;
        if (!OpenProcessToken(GetCurrentProcess(), 0x28, out t)) return;   // ADJUST_PRIVILEGES | QUERY
        foreach (string n in new[] { "SeRestorePrivilege", "SeTakeOwnershipPrivilege", "SeBackupPrivilege" })
        {
            TOKEN_PRIV p = new TOKEN_PRIV(); p.count = 1; p.attrs = 2;
            if (LookupPrivilegeValueW(null, n, out p.luid)) AdjustTokenPrivileges(t, false, ref p, 0, IntPtr.Zero, IntPtr.Zero);
        }
        CloseHandle(t);
    }

    static IntPtr Sd(string sddl, out uint info)
    {
        IntPtr sd; uint size;
        sddl = sddl.Replace("{self}", WindowsIdentity.GetCurrent().User.Value);
        if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, 1, out sd, out size)) throw Fail("bad SDDL");
        info = (sddl.StartsWith("O:") ? OWNER : 0) | (sddl.Contains("D:") ? DACL : 0);
        return sd;
    }

    static string Normal(string p)
    {
        if (p.StartsWith(@"\\?\UNC\")) p = @"\\" + p.Substring(8); else if (p.StartsWith(@"\\?\")) p = p.Substring(4);
        return p.TrimEnd('\\');
    }

    // The folder itself, never what a link in its place points to: the last part opened as a link, and the path the
    // handle really has compared with the one asked for (a junction higher up changes it).
    static SafeFileHandle OpenPlain(string path, uint access, out FILE_INFO info)
    {
        SafeFileHandle h = CreateFileW(path, access, 7, IntPtr.Zero, OPEN_EXISTING, BACKUP_SEMANTICS | OPEN_REPARSE_POINT, IntPtr.Zero);
        if (h.IsInvalid) throw Fail("cannot open " + path);
        if (!GetFileInformationByHandle(h, out info)) { h.Dispose(); throw Fail("cannot read " + path); }
        if ((info.attrs & ATTR_REPARSE) != 0) { h.Dispose(); throw new Exception(path + " is a link or junction: refused"); }
        StringBuilder b = new StringBuilder(1024);
        uint n = GetFinalPathNameByHandleW(h, b, 1024, 0);
        if (n == 0 || n >= 1024) { h.Dispose(); throw Fail("cannot read the real path of " + path); }
        if (!string.Equals(Normal(b.ToString()), Normal(Path.GetFullPath(path)), StringComparison.OrdinalIgnoreCase))
        { h.Dispose(); throw new Exception(path + " leads somewhere else (" + Normal(b.ToString()) + "): refused"); }
        return h;
    }

    public static void Dir(string path, string sddl)
    {
        Privileges();
        path = Path.GetFullPath(path);
        uint info; IntPtr sd = Sd(sddl, out info);
        try
        {
            SECURITY_ATTRIBUTES sa = new SECURITY_ATTRIBUTES(); sa.nLength = Marshal.SizeOf(sa); sa.sd = sd;
            // Made now: it has that security from its first moment, so it is only checked to be where it was asked for (a
            // junction higher up would have put it elsewhere). There already: checked the same way, then given that security.
            bool made = CreateDirectoryW(path, ref sa);
            if (!made && Marshal.GetLastWin32Error() != 183) throw Fail("cannot make " + path);   // 183: it exists
            FILE_INFO fi;
            using (SafeFileHandle h = OpenPlain(path, made ? READ_CONTROL : READ_CONTROL | WRITE_DAC | ((info & OWNER) != 0 ? WRITE_OWNER : 0), out fi))
            {
                if ((fi.attrs & ATTR_DIRECTORY) == 0) throw new Exception(path + " is not a folder");
                if (!made && !SetKernelObjectSecurity(h, info, sd)) throw Fail("cannot set the security of " + path);
            }
        }
        finally { LocalFree(sd); }
    }

    static string Read(SafeFileHandle h)
    {
        uint need; GetKernelObjectSecurity(h, OWNER | DACL, null, 0, out need);
        byte[] b = new byte[need];
        if (!GetKernelObjectSecurity(h, OWNER | DACL, b, need, out need)) throw Fail("cannot read the security");
        GCHandle g = GCHandle.Alloc(b, GCHandleType.Pinned);
        try
        {
            IntPtr s; uint len;
            if (!ConvertSecurityDescriptorToStringSecurityDescriptorW(g.AddrOfPinnedObject(), 1, OWNER | DACL, out s, out len)) throw Fail("cannot write SDDL");
            string r = Marshal.PtrToStringUni(s); LocalFree(s); return r;
        }
        finally { g.Free(); }
    }

    public static string PathSddl(string path)
    {
        FILE_INFO fi;
        using (SafeFileHandle h = OpenPlain(Path.GetFullPath(path), READ_CONTROL, out fi)) return Read(h);
    }

    // A client handle on the pipe that asks only for its security: the gateway sees a connection that sends nothing.
    static SafeFileHandle OpenPipe(string name, uint access)
    {
        string full = name.StartsWith(@"\\.\pipe\") ? name : @"\\.\pipe\" + name;
        for (int i = 0; ; i++)
        {
            SafeFileHandle h = CreateFileW(full, access, 0, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero);
            if (!h.IsInvalid) return h;
            if (Marshal.GetLastWin32Error() != 231 || i > 20) throw Fail("cannot open the pipe " + full);   // 231: all instances busy
            WaitNamedPipeW(full, 500);
        }
    }

    public static void PipeAcl(string name, string sddl)
    {
        uint info; IntPtr sd = Sd(sddl, out info);
        try
        {
            using (SafeFileHandle h = OpenPipe(name, READ_CONTROL | WRITE_DAC | ((info & OWNER) != 0 ? WRITE_OWNER : 0)))
                if (!SetKernelObjectSecurity(h, info, sd)) throw Fail("cannot set the pipe's security");
        }
        finally { LocalFree(sd); }
    }

    public static string PipeSddl(string name) { using (SafeFileHandle h = OpenPipe(name, READ_CONTROL)) return Read(h); }

    // Each entry is opened as itself (a link or junction is not followed) with backup rights, its contents listed through
    // that handle and deleted first, then it is marked for deletion through the same handle.
    public static void RmTree(string path)
    {
        Privileges();
        path = Path.GetFullPath(path);
        FILE_INFO fi;
        using (SafeFileHandle top = OpenPlain(path, READ_CONTROL, out fi)) { }   // the folder itself is no link, and is where it says
        Remove(@"\\?\" + path);
    }
    static void Remove(string full)
    {
        SafeFileHandle h = CreateFileW(full, 0x10000 | 0x1 | 0x80 | 0x100000, 7, IntPtr.Zero, OPEN_EXISTING, BACKUP_SEMANTICS | OPEN_REPARSE_POINT, IntPtr.Zero);
        if (h.IsInvalid) { if (Marshal.GetLastWin32Error() == 2) return; throw Fail("cannot open " + full); }
        using (h)
        {
            FILE_INFO fi;
            if (!GetFileInformationByHandle(h, out fi)) throw Fail("cannot read " + full);
            if ((fi.attrs & ATTR_DIRECTORY) != 0 && (fi.attrs & ATTR_REPARSE) == 0)
            {
                byte[] b = new byte[64 * 1024]; int cls = 11;   // FileIdBothDirectoryRestartInfo, then FileIdBothDirectoryInfo
                while (GetFileInformationByHandleEx(h, cls, b, (uint)b.Length))
                {
                    cls = 10;
                    for (int p = 0; ; )
                    {
                        int next = BitConverter.ToInt32(b, p), len = BitConverter.ToInt32(b, p + 60);
                        string name = Encoding.Unicode.GetString(b, p + 104, len);
                        if (name != "." && name != "..") Remove(full + "\\" + name);
                        if (next == 0) break; p += next;
                    }
                }
                if (Marshal.GetLastWin32Error() != 18) throw Fail("cannot list " + full);   // 18: no more files
            }
            uint how = 0x1 | 0x2 | 0x10;   // delete, at once (POSIX), even if read-only
            if (!SetFileInformationByHandle(h, 21, ref how, 4))
            {
                uint yes = 1;   // older Windows: the plain way
                if (!SetFileInformationByHandle(h, 4, ref yes, 4)) throw Fail("cannot delete " + full);
            }
        }
    }

    public static IntPtr KillOnCloseJob()
    {
        IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
        if (job == IntPtr.Zero) return job;
        EXTENDED_LIMIT l = new EXTENDED_LIMIT(); l.basic.flags = 0x2000;   // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        SetInformationJobObject(job, 9, ref l, (uint)Marshal.SizeOf(l));
        return job;
    }
    public static void Assign(IntPtr job, Process p) { if (job != IntPtr.Zero) AssignProcessToJobObject(job, p.Handle); }
    public static void CloseJob(IntPtr job) { if (job != IntPtr.Zero) CloseHandle(job); }
}
