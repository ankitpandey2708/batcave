// The locked browser: Chrome started the plain way (same flags as the agents' open browser, which passes
// bot checks), but controlled over a private pipe instead of a network port. Only this process holds the
// pipe, so no other program on the Mac can attach to this browser.
import { spawn } from 'node:child_process';
import { readdirSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export function findChrome() {
  // Playwright's Chrome for Testing: ~/Library/Caches/ms-playwright on a Mac, %LOCALAPPDATA%\ms-playwright on Windows,
  // or where PLAYWRIGHT_BROWSERS_PATH says (Playwright's own setting; the tests give each suite a home of its own)
  const win = process.platform === 'win32';
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH || (win ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'ms-playwright') : join(homedir(), 'Library/Caches/ms-playwright'));
  const builds = readdirSync(base).filter(d => /^chromium-\d+$/.test(d)).sort((a, b) => +b.split('-')[1] - +a.split('-')[1]);
  for (const b of builds) {
    // A Mac's build is chrome-mac-arm64 on Apple silicon, chrome-mac-x64 (or chrome-mac, in older ones) on an Intel Mac
    const dirs = win ? ['chrome-win64'] : process.arch === 'arm64' ? ['chrome-mac-arm64'] : ['chrome-mac-x64', 'chrome-mac'];
    for (const d of dirs) {
      const p = win ? join(base, b, d, 'chrome.exe') : join(base, b, d, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
      if (existsSync(p)) return p;
    }
  }
  throw new Error('no Chrome for Testing build found');
}

export class Browser {
  constructor({ profile, headless = true, downloads }) {
    this.profile = profile; this.headless = headless; this.downloads = downloads;
    this.id = 0; this.pending = new Map(); this.listeners = new Set(); this.buf = '';
  }

  async start() {
    mkdirSync(this.profile, { recursive: true, mode: 0o700 });
    this.noSavedPasswords();
    const bin = process.env.BATCAVE_CHROME || findChrome();   // installed: the batcave's own root-owned copy
    const args = [
      `--user-data-dir=${this.profile}`, '--remote-debugging-pipe',
      '--use-mock-keychain', '--no-first-run', '--no-default-browser-check',
      '--disable-blink-features=AutomationControlled', '--window-size=1440,900',
      '--disable-back-forward-cache', '--disable-features=BackForwardCache',   // a filled form never comes back from history
      // the system it runs on, as Chrome itself says it (a Windows PC that claims to be a Mac is a bot sign)
      `--user-agent=Mozilla/5.0 (${process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : 'Macintosh; Intel Mac OS X 10_15_7'}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/` + (await this.version(bin)) + ' Safari/537.36',
    ];
    if (this.headless) args.push('--headless');
    args.push('about:blank');
    this.proc = spawn(bin, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    this.out = this.proc.stdio[3];
    this.proc.stdio[4].on('data', d => this.onData(d));
    this.proc.on('exit', code => { for (const [, p] of this.pending) p.reject(new Error('browser exited ' + code)); this.pending.clear(); this.exited = true; });
    await this.send('Target.setDiscoverTargets', { discover: true });
    // Downloads land in one folder, named by Chrome's own id until finished, and the gateway hears about each one
    // (it cancels any an agent didn't ask for). Without a folder, downloads stay off.
    await this.send('Browser.setDownloadBehavior', this.downloads ? { behavior: 'allowAndName', downloadPath: this.downloads, eventsEnabled: true } : { behavior: 'deny' });
    return this;
  }

  // Chrome's own password manager stays off in this browser, so it never keeps a second copy of a password.
  noSavedPasswords() {
    const dir = join(this.profile, 'Default'); mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, 'Preferences');
    let prefs = {}; try { prefs = JSON.parse(readFileSync(file, 'utf8')); } catch {}
    prefs.credentials_enable_service = false; prefs.credentials_enable_autosignin = false;
    prefs.profile = { ...(prefs.profile || {}), password_manager_enabled: false };
    prefs.autofill = { ...(prefs.autofill || {}), profile_enabled: false, credit_card_enabled: false };
    writeFileSync(file, JSON.stringify(prefs));
  }

  async version(bin) {
    // Windows: the build's folder holds <version>.manifest beside chrome.exe
    if (process.platform === 'win32') { try { const m = readdirSync(dirname(bin)).map(f => /^(\d+)\.\d+\.\d+\.\d+\.manifest$/.exec(f)).find(Boolean); if (m) return m[1] + '.0.0.0'; } catch {} return '140.0.0.0'; }
    // Read the build's version from its Info.plist so the user agent says the real Chrome version.
    const plist = bin.replace(/MacOS\/[^/]+$/, 'Info.plist');
    let text = ''; try { text = readFileSync(plist, 'utf8'); } catch {}
    const m = text.match(/<key>CFBundleShortVersionString<\/key>\s*<string>(\d+)\./);
    return (m ? m[1] : '140') + '.0.0.0';
  }

  onData(d) {
    this.buf += d.toString('utf8');
    let i;
    while ((i = this.buf.indexOf('\0')) >= 0) {
      const raw = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
      this.onMessage(raw);
    }
  }

  onMessage(raw) {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    if (msg?.id && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id); this.pending.delete(msg.id);
      msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
    } else if (msg?.method) {
      for (const l of this.listeners) l(msg);
    }
  }

  write(text) { this.out.write(text + '\0'); }

  send(method, params = {}, sessionId) {
    const id = ++this.id;
    const msg = { id, method, params }; if (sessionId) msg.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const late = setTimeout(() => { if (this.pending.delete(id)) reject(new Error('timeout ' + method)); }, 30000);
      this.pending.set(id, { resolve: v => { clearTimeout(late); resolve(v); }, reject: e => { clearTimeout(late); reject(e); } });
      this.write(JSON.stringify(msg));
    });
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  waitFor(pred, ms = 10000) {
    return new Promise((resolve, reject) => {
      const off = this.on(m => { if (pred(m)) { off(); clearTimeout(t); resolve(m); } });
      const t = setTimeout(() => { off(); reject(new Error('wait timed out')); }, ms);
    });
  }

  async stop() { if (!this.exited) { try { await this.send('Browser.close'); } catch {} } }
}
