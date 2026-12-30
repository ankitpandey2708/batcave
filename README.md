# Batcave

🦇 Lets AI agents (Claude Code, Codex) sign in to websites, type 2FA codes and hand in your documents, without ever seeing the passwords, codes or files. Runs on your Mac or Windows PC, no cloud; everything is sealed with post-quantum encryption (ML-KEM plus P-256).

**Status:** works on a Mac (Apple silicon, macOS 26+, Google Chrome) and on Windows 11, where some checks on a real PC are still open: [CHECKLIST.md](CHECKLIST.md). Releases come from GitHub, checked against their checksum ([SECURITY.md](SECURITY.md)).

## Install

Mac (Apple silicon), in Terminal:

```
curl -fsSL https://raw.githubusercontent.com/ankitpandey2708/batcave/main/install.sh | bash
```

Windows 10 or 11, in PowerShell:

```
irm https://raw.githubusercontent.com/ankitpandey2708/batcave/main/install.ps1 | iex
```

It asks once for your password or an administrator's approval, then installs the newest release. Run it again to update or repair. `batcave uninstall` removes it.

## How it works

- **Sign-ins.** An agent that hits a login page asks Batcave, which types the saved password, and the 2FA code if you saved the site's key. For "Continue with Google" it signs in to Google first. With nothing saved, it tells the agent which other ways in the page has.
- **The agent never sees the password.** Batcave runs as its own hidden account with its own browser (on Windows, a service under its own account). It types a password only on the site it was saved for, while the agent's tab is paused. Agents can read, click and type, but can't run code in the page or read the password box.
- **Keys stay in the chip.** The Mac's Secure Enclave, or a Windows PC's TPM. A copy of Batcave's files opens on no other machine.
- **Chrome import.** Your saved Chrome passwords come in sorted: banks, email, cloud, admin, social, shopping and government sites stay out unless you add them. On Windows they come from a file you export from Chrome, deleted after the import.
- **Documents.** Scans of passports, ID and tax cards, licences and company papers, sealed the same way. On sites you allow, agents upload them or Batcave types their numbers, and the agent never gets the file or the number.
- **Agents use it unprompted.** A short note in every Claude Code and Codex chat, plus a check in Claude Code that speaks up when a page wants a sign-in. `batcave nudges off` removes both.
- **Updates.** Daily, from this repository's GitHub releases, checked against each release's checksum.

## Commands

| Command | Does |
|---|---|
| `batcave add https://site.com you@mail.com` | Saves a login. You type the password; it's never shown. |
| `batcave add https://new.site.com --same-as https://old.site.com` | Uses one address's logins on another address of the same site, after you type yes. Never replaces a saved login. |
| `batcave how https://site.com google you@mail.com` | How you sign in where there's no password: `google`, `github`, `apple`, `microsoft`, `email`, `phone`, `owner` or `none`. `--from list.txt` for many; `off` forgets. Agents also note the ways they got in; yours wins. |
| `batcave missing` | Sites agents couldn't get into in the last 30 days, with the line that fixes each. |
| `batcave 2fa https://site.com you@mail.com` | Saves the site's authenticator key so Batcave types the codes. `off` forgets it. |
| `batcave codes serve` / `codes from <machine>` | Keeps authenticator keys on a second machine, which sends only codes over Tailscale. `codes stop` ends it. |
| `batcave import` | Brings in Chrome passwords. `--list` shows where each goes first; `--all` takes them all, banks and email included. On Windows: `batcave import <file>`, the file Chrome exports (below). |
| `batcave list` | Saved logins: site and username, never the password. |
| `batcave browser chrome` | Also signs you in inside your everyday Chrome, through a small add-on. Google, bank, payment, government, email and cloud accounts never go there. Risk: another add-on that reads pages could read a password as it's typed. `off` stops it. |
| `batcave browser <port>` | The same for another browser agents drive, by its debugging port. Higher risk: any program running as you can drive that browser. |
| `batcave share https://site.com <port>` | Copies one site's sign-in (never the password) into another browser. The listed sensitive sites are refused. |
| `batcave downloads` | Files agents downloaded in Batcave's browser, and where they are. |
| `batcave docs add "PAN card" front.jpg back.jpg` | Seals a document. `--until <date>`, `--for <company>`, `--number` (typed, never shown), `--replace`. |
| `batcave docs open "PAN card"` | Opens it in the system viewer; the copies delete themselves after 30 minutes. |
| `batcave docs number "PAN card"` | Saves or changes its number. |
| `batcave docs` / `docs remove "PAN card"` | Lists documents and expiry dates / deletes one. |
| `batcave docs allow https://site.com "PAN card"` | Lets agents use that document on that site. A window names the documents and the site; nothing is allowed until you press Allow. `off` stops it. |
| `batcave nudges off` / `on` | Removes or restores the note and check (the skill stays). |
| `batcave remove https://site.com you@mail.com` | Deletes a login. |
| `batcave lock` / `unlock` | Stops every sign-in at once (anyone can lock; only you can unlock). |
| `batcave update` / `updates off` / `updates on` | Updates now / stops or restarts daily updates. |
| `batcave uninstall` | Removes Batcave and everything in it. |

Your commands ask for your password or fingerprint and need a real terminal, which an agent's shell doesn't have. On Windows they ask through Windows' administrator prompt, then Windows Hello where it is set up, and what you type for them goes into the window that opens. Run them in Windows Terminal or PowerShell. Exceptions:
- **Ask for nothing, so agents can run them too:** `docs`, `docs add` without `--number` or `--replace`, `downloads`, `missing`, `lock`, `import --list` and `nudges`.
- **An agent can start these for you, and you still confirm:** connecting Chrome (on a Mac), and allowing a document on a site.

Agents use `open`, `see`, `click`, `type`, `login` and the rest through a skill the installer adds. Your own rules for agents (which account for work, where codes arrive) go in `~/.config/batcave/notes.md`.

## What a Mac asks you

- **Installing:** your password or Touch ID once; allow your terminal to "administer your computer" (needed to make Batcave's hidden account).
- **Importing Chrome passwords:** your password again, then Allow.
- **After that:** nothing, unless you run one of your commands.

## On Windows: Chrome

Chrome on Windows locks its saved passwords to Chrome itself (app-bound encryption), and Batcave doesn't get past that. So `batcave import` takes the file you export from Chrome instead:

1. In Chrome open `chrome://password-manager/settings` and press **Export passwords**. Windows asks for your PIN or password; save the file.
2. Run `batcave import "C:\Users\you\Downloads\Chrome Passwords.csv"` (add `--list` to see where each site goes first, `--all` to take them all). Risky kinds stay out, by the same lists as on a Mac.
3. When the import has worked, Batcave overwrites the file and deletes it, and says so. If it didn't work, the file stays: it holds every password in plain text, so delete it yourself if you don't try again. A file that isn't Chrome's export is refused.

`batcave browser chrome` on Windows shows a code and these steps, which are yours to do: Chrome on Windows lets no program add an add-on that isn't from its Web Store (only an administrator's policy on a managed PC can), and Batcave doesn't drive Chrome's own pages by screen automation to get round that.

1. In Chrome, open `chrome://extensions` and switch on **Developer mode** (top right). It has to stay on: Chrome switches off add-ons loaded this way without it.
2. Press **Load unpacked** and choose the `addon` folder it names.
3. Type the code on the page that opens (good for 10 minutes).

An agent can't start this on Windows: whoever sees the code can take the add-on's place, so you run it in your own terminal. No native messaging host and nothing in the registry: the add-on connects to Batcave on this PC (127.0.0.1) over the same paired, encrypted line as on a Mac.

## Where it comes from

Batcave started from [Vault](https://github.com/udayanwalvekar/vault) 0.10.0 by Udayan Walvekar (MIT, see [LICENSE](LICENSE)). On a Mac it is Vault's design and code, renamed; Batcave adds Windows.

Nobody outside has audited it. [SECURITY.md](SECURITY.md) says what it protects against and what it doesn't.
