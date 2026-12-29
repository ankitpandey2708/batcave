// Windows Hello on Windows: the owner's face, fingerprint or PIN, asked by Windows itself (Windows.Security.Credentials.UI.
// UserConsentVerifier), on top of the administrator prompt that started the owner's side (setup/batcave-root.mjs). The
// prompt is Windows' own window (the "Making sure it's you" dialog, drawn by Windows' credential host), and what decides is
// the face, finger or PIN, which no program can give. Where the PC has no Windows Hello set up, the administrator prompt
// alone decides, as sudo does on a Mac without Touch ID.
//
// A desktop program must go through IUserConsentVerifierInterop with a window of its own (the plain
// RequestVerificationAsync is for store apps: from a desktop program it hangs or shows behind). The window is the owner
// side's own console window, so the dialog comes up in front of it. Called through Windows PowerShell with a few lines of
// C#, and no WinRT types: the factory, the call and the wait go through the interfaces' own tables, so nothing has to be
// compiled against Windows' metadata.
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const SYS = process.env.SystemRoot || 'C:\\Windows';
const PS = join(SYS, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

// IAsyncOperation<UserConsentVerificationResult>, by WinRT's rule for a generic interface's IID: SHA-1 of WinRT's namespace
// GUID and "pinterface({9fc2b0bb-e446-44e2-aa61-9cab8f636af2};enum(Windows.Security.Credentials.UI.UserConsentVerificationResult;i4))"
// (the same rule gives IAsyncOperation<bool> its known cdb5efb3-5788-509d-9be1-71ccb8a3362a: test/owner.mjs checks both).
export const ASYNC_RESULT_IID = 'fd596ffd-2318-558f-9dbe-d21df43764a5';

const CS = `
using System; using System.Runtime.InteropServices; using System.Threading;
public static class BatcaveHello {
  [DllImport("combase.dll")] static extern int WindowsCreateString([MarshalAs(UnmanagedType.LPWStr)] string s, int n, out IntPtr h);
  [DllImport("combase.dll")] static extern int WindowsDeleteString(IntPtr h);
  [DllImport("combase.dll")] static extern int RoGetActivationFactory(IntPtr cls, ref Guid iid, out IntPtr f);
  [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Req(IntPtr self, IntPtr hwnd, IntPtr msg, ref Guid riid, out IntPtr op);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int QI(IntPtr self, ref Guid iid, out IntPtr o);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int GetInt(IntPtr self, out int v);
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Avail(IntPtr self, out IntPtr op);
  static Delegate Slot(IntPtr p, int i, Type t) { return Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(Marshal.ReadIntPtr(p), i * IntPtr.Size), t); }
  static IntPtr Factory(string iid) {
    string name = "Windows.Security.Credentials.UI.UserConsentVerifier"; IntPtr cls; WindowsCreateString(name, name.Length, out cls);
    Guid g = new Guid(iid); IntPtr f; int hr = RoGetActivationFactory(cls, ref g, out f); WindowsDeleteString(cls);
    if (hr != 0) throw new Exception("factory " + hr.ToString("x8"));
    return f;
  }
  // Waits for an IAsyncOperation<enum> and gives its result, or -1 if it did not finish in time, -2 if it failed.
  static int Wait(IntPtr op, int seconds) {
    Guid info = new Guid("00000036-0000-0000-C000-000000000046"); IntPtr ai;
    if (((QI)Slot(op, 0, typeof(QI)))(op, ref info, out ai) != 0) return -2;
    DateTime end = DateTime.UtcNow.AddSeconds(seconds); int status = 0;
    while (true) { ((GetInt)Slot(ai, 7, typeof(GetInt)))(ai, out status); if (status != 0) break; if (DateTime.UtcNow > end) return -1; Thread.Sleep(100); }
    if (status != 1) return -2;
    int r; if (((GetInt)Slot(op, 8, typeof(GetInt)))(op, out r) != 0) return -2;
    return r;
  }
  // UserConsentVerifierAvailability: 0 Available, 1 DeviceNotPresent, 2 NotConfiguredForUser, 3 DisabledByPolicy, 4 DeviceBusy.
  public static int Check() {
    IntPtr f = Factory("AF4F3F91-564C-4DDC-B8B5-973447627C65");   // IUserConsentVerifierStatics: CheckAvailabilityAsync is its first
    IntPtr op; if (((Avail)Slot(f, 6, typeof(Avail)))(f, out op) != 0) return -2;
    return Wait(op, 20);
  }
  // UserConsentVerificationResult: 0 Verified, 1 DeviceNotPresent, 2 NotConfiguredForUser, 3 DisabledByPolicy, 4 DeviceBusy,
  // 5 RetriesExhausted, 6 Canceled.
  public static int Ask(string message, string riid) {
    IntPtr f = Factory("39E050C3-4E74-441A-8DC0-B81104DF949C");   // IUserConsentVerifierInterop
    IntPtr msg; WindowsCreateString(message, message.Length, out msg);
    Guid g = new Guid(riid); IntPtr op;
    int hr = ((Req)Slot(f, 6, typeof(Req)))(f, GetConsoleWindow(), msg, ref g, out op);
    WindowsDeleteString(msg);
    if (hr != 0) return -2;
    return Wait(op, 180);
  }
}`;
const SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition $env:BATCAVE_HELLO_CS
try { if ($env:BATCAVE_HELLO_MODE -eq 'ask') { [BatcaveHello]::Ask($env:BATCAVE_HELLO_MESSAGE, $env:BATCAVE_HELLO_RIID) } else { [BatcaveHello]::Check() } } catch { -2 }`;

const AVAILABILITY = ['Available', 'DeviceNotPresent', 'NotConfiguredForUser', 'DisabledByPolicy', 'DeviceBusy'];
const RESULT = ['Verified', 'DeviceNotPresent', 'NotConfiguredForUser', 'DisabledByPolicy', 'DeviceBusy', 'RetriesExhausted', 'Canceled'];

// env: what the child gets, and nothing else (the owner side passes its clean set: nothing from the owner's own settings,
// such as a profiler a .NET program would load, reaches a program it starts as administrator).
function run(mode, message, env) {
  return new Promise(done => {
    // Not hidden: PowerShell shares the owner side's console, so GetConsoleWindow is the window the owner is looking at.
    const p = spawn(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')],
      { env: { ...env, BATCAVE_HELLO_CS: CS, BATCAVE_HELLO_MODE: mode, BATCAVE_HELLO_MESSAGE: message || '', BATCAVE_HELLO_RIID: ASYNC_RESULT_IID }, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = ''; p.stdout.on('data', d => out += d);
    p.on('error', () => done(-2)); p.on('close', () => { const n = parseInt(out.trim().split(/\s+/).pop(), 10); done(Number.isInteger(n) ? n : -2); });
  });
}

// 'Available', 'DeviceNotPresent', 'NotConfiguredForUser', 'DisabledByPolicy', 'DeviceBusy', or 'unknown'. Asks nothing.
export async function helloAvailable(env = process.env) { const n = await run('check', '', env); return AVAILABILITY[n] || 'unknown'; }
// 'Verified', 'Canceled', 'RetriesExhausted', ... 'timed out', or 'failed'. Shows Windows' own dialog with the message.
export async function helloAsk(message, env = process.env) { const n = await run('ask', message, env); return n === -1 ? 'timed out' : RESULT[n] || 'failed'; }
