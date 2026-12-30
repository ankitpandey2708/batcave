# Batcave

Lets AI agents (Claude Code, Codex) sign in to websites, type 2FA codes, upload your documents and fill in your cards, addresses and other details, without seeing any of them. Runs locally on a Mac or Windows PC; everything is sealed with ML-KEM plus P-256.

**Status:** Mac (Apple silicon, macOS 26+, Google Chrome) and Windows 10 (1809+) or 11 with a TPM; what is still open is in [CHECKLIST.md](CHECKLIST.md).

## Install

Mac (Apple silicon), in Terminal:

```
curl -fsSL https://raw.githubusercontent.com/ankitpandey2708/batcave/main/install.sh | bash
```

Windows, in PowerShell:

```
irm https://raw.githubusercontent.com/ankitpandey2708/batcave/main/install.ps1 | iex
```

It asks once for your password or an administrator's approval. Run it again to update or repair.

## How it works

- **Sign-ins.** Batcave types the saved password, and the 2FA code if you saved the site's key; for "Continue with Google" it signs in to Google first. With nothing saved, it tells the agent the page's other ways in.
- **Isolation.** Batcave runs as its own hidden account with its own browser (on Windows, a service). It types a password only on the site it was saved for, with the agent's tab paused. Agents can read, click and type, but can't run code in the page or read the password box.
- **Keys in the chip.** Secure Enclave or TPM: a copy of Batcave's files opens on no other machine.
- **Chrome import.** Banks, email, cloud, admin, social, shopping and government sites stay out unless you add them. On Windows, from a file you export from Chrome.
- **Documents.** Scans of passports, ID and tax cards, licences and company papers. On sites you allow, agents upload them or Batcave types their numbers.
- **Cards, addresses, other details.** Items in categories (Document, Card, Address, Bank account, Personal details; `batcave categories add` makes more). On a site you allow, Batcave types one field per box; agents see field names, never values. After a card is typed, any button press on that site for half an hour waits until the agent says you asked for the purchase. In your own Chrome a card is typed only within 15 minutes of your Allow, including into payment frames (Stripe, Razorpay, Braintree, Adyen).
- **Details someone sent you.** Your agent proposes them; after Touch ID or Windows' approval, a Batcave window shows every value. Nothing is saved until you press Save.
- **Nudges.** A note in every Claude Code and Codex chat, and a check in Claude Code when a page wants a sign-in.
- **Updates.** Daily, from this repo's GitHub releases, checked against their checksum.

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
| `batcave items add "Main card" --category Card` | Saves a card, an address or anything else; asks for each field (hidden ones twice, never shown). From an agent's shell: an empty item it may fill with what you told it. |
| `batcave items` / `items set` / `items open` / `items allow` / `items remove` | As for documents: list (names only), type a field again, show the fields on your own screen, allow on a site, delete. |
| `batcave items add ... --owner-asked` | An agent's proposal of details you didn't type (fields on its standard input). It saves nothing until you see every value in Batcave's window and press Save. |
| `batcave categories` / `categories add "Loyalty card" "number:number:hidden" "tier"` | The categories / a new one or new fields. `--pays` and `--cannot-pay` (with a confirming window) are yours; one an agent added counts as able to pay until you say not. |
| `batcave frames` / `frames add https://pay.example --on https://shop.example` | Payment companies' form frames Batcave types into in your Chrome / one more for one shop, after a window shows both addresses. |
| `batcave import cards` / `import addresses` | Mac only: brings in what Chrome saved, each shown and named by you. At macOS's prompt press Allow, never Always Allow. On Windows Chrome locks them with app-bound encryption, so use `batcave items add`. |
| `batcave nudges off` / `on` | Removes or restores the note and check (the skill stays). |
| `batcave remove https://site.com you@mail.com` | Deletes a login. |
| `batcave lock` / `unlock` | Stops every sign-in at once (anyone can lock; only you can unlock). |
| `batcave update` / `updates off` / `updates on` | Updates now / stops or restarts daily updates. |
| `batcave uninstall` | Removes Batcave and everything in it. |

Your commands ask for your password or fingerprint (on Windows: the administrator prompt, then Windows Hello) and need a real terminal, which an agent's shell doesn't have. Exceptions:
- **Ask for nothing (agents can run them):** `docs`, `items`, `categories`, `frames`, adding a new document, item or category, `downloads`, `missing`, `lock`, `import --list` and `nudges`.
- **An agent can start, you confirm:** connecting Chrome (Mac), allowing a document or item on a site, saving an item it proposed. Batcave shows a three-second notice before your computer asks.

Agents use `open`, `see`, `click`, `type`, `login` and the rest through a skill the installer adds. Your rules for agents go in `~/.config/batcave/notes.md`.

## What a Mac asks you

- **Installing:** your password or Touch ID once; allow your terminal to "administer your computer" (for Batcave's hidden account).
- **Importing Chrome passwords:** your password again, then Allow.
- **After that:** nothing, unless you run one of your commands.

## On Windows: Chrome

Chrome on Windows locks its passwords, cards and addresses to itself (app-bound encryption), and Batcave doesn't get past that. `batcave import` takes Chrome's password export instead; cards and addresses go in with `batcave items add`.

1. In Chrome open `chrome://password-manager/settings` and press **Export passwords**. Windows asks for your PIN or password; save the file.
2. Run `batcave import "C:\Users\you\Downloads\Chrome Passwords.csv"` (`--list`, `--all` as on a Mac).
3. After a successful import Batcave overwrites and deletes the file. If it fails, the file stays: it holds every password in plain text, so delete it yourself.

`batcave browser chrome` on Windows shows a code and these steps (Chrome lets no program install an add-on from outside its Web Store):

1. In Chrome, open `chrome://extensions` and switch on **Developer mode** (it must stay on).
2. Press **Load unpacked** and choose the `addon` folder it names.
3. Type the code on the page that opens (good for 10 minutes).

Run it in your own terminal: whoever sees the code could take the add-on's place. The add-on connects to Batcave on 127.0.0.1 over the same paired, encrypted line as on a Mac.

## Where it comes from

Batcave started from [Vault](https://github.com/udayanwalvekar/vault) 0.10.0 by Udayan Walvekar (MIT, see [LICENSE](LICENSE)), and takes in Vault's later changes. On a Mac it is Vault's design and code, renamed; Batcave adds Windows.

Nobody outside has audited it.
