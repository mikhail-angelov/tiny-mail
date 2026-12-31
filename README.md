<p align="center"><img src="icon.png" alt="Tiny Mail" width="128"></p>

# Tiny Mail

[![Build and release](https://github.com/mikhail-angelov/tiny-mail/actions/workflows/checks.yml/badge.svg)](https://github.com/mikhail-angelov/tiny-mail/actions/workflows/checks.yml)

Tiny Mail is a lightweight IMAP client for macOS. It opens the newest messages first and fetches older pages as you scroll. A bounded SQLite cache keeps recent mail available locally. English and Russian are built in.

![Tiny Mail inbox in English, light theme](docs/inbox-en.png)

## Install

Requires macOS 15 or later on Apple Silicon or Intel.

```sh
brew install --cask mikhail-angelov/tap/tiny-mail
```

You can also download the [latest release](https://github.com/mikhail-angelov/tiny-mail/releases/latest), verify the ZIP against the matching SHA-256 file and drag Tiny Mail into Applications. Choose `arm64` for Apple Silicon or `x86_64` for Intel.

The app is ad-hoc signed and has not been notarized by Apple. macOS may ask you to review the downloaded app in System Settings → Privacy & Security.

## Connect a mailbox

Open **Settings → Accounts → Add Account**. Enter your address to see provider-specific setup instructions.

- Gmail, Yandex Mail and Mail.ru use app passwords. Enable IMAP access in your provider settings where required.
- Personal Outlook.com, Hotmail, Live and MSN accounts use Microsoft device sign-in. Bring your own public Entra application ID. This integration has been tested with simulated authentication responses only.

Switch languages under **Settings → General → Language**. New installations use the macOS language preference, with English as the fallback.

## Using Tiny Mail

- Browse individual folders or the combined inbox. Search on the server across all accounts or narrow the search to one folder.
- Read HTML mail in an isolated frame. Remote images stay blocked until you choose to load them.
- Use Shift-click and Command-click to select messages. Delete moves them to Trash after an eight-second undo period. Servers must support IMAP MOVE.
- Compose, reply, forward and attach files. Drafts are saved locally on this Mac.
- Adjust column widths, choose a light or dark theme, and enable notifications. Manage server rules through your provider’s settings.

Tiny Mail stores one random encryption key in macOS Keychain. Each password or Microsoft refresh token is encrypted separately with AES-256-GCM in the local app data, bound to its account address. The backend unlocks the key once per process. If access is denied, use Refresh to retry. If upgrading directly from a version that stored separate Keychain entries, sign in again for those accounts. Keep the Keychain and app data together when backing up. Cached messages and local drafts are stored on disk. Disconnecting an account removes its local drafts, cached data and credentials. It leaves server mail in place.

## Русский интерфейс

В настройках откройте **General → Language → Русский**. В разделе **Учётные записи** нажмите **Подключить ящик**. После ввода адреса появятся инструкции для вашего провайдера.

![Входящие в Tiny Mail на русском языке, тёмная тема](docs/inbox-ru.png)

Both screenshots use fictional accounts and messages.

## Build from source

Install the Xcode command line tools, Go as specified in [imap/go.mod](imap/go.mod), Node.js 24 and [Tiny.js 0.67.0](https://github.com/tarwin/tinyjsapp/releases/tag/v0.67.0). The default Tiny.js install directory is `~/.tinyjs`. For another location set `TJS` to the path of its `bin/tjs` executable.

```sh
npm ci --ignore-scripts
make test
make release-check
make install
open "/Applications/Tiny Mail.app"
```

Quit Tiny Mail with Command-Q before switching copies. `make install` builds locally, verifies the staged app signature and installs it in `/Applications`. It keeps your accounts, cache and drafts. Use either this installation or Homebrew to manage the app at that path.

For repeated local builds, put the 40-character SHA-1 fingerprint of a dedicated macOS code signing certificate in `~/.config/tiny-mail/signing-identity`. Keep its private key in your login Keychain. Both `make build` and `make install` use that certificate and fail if it becomes unavailable. A self-signed certificate keeps the designated requirement stable, but macOS Keychain still checks the code hash. A changed build can prompt for the shared vault key once even after Always Allow. For a stable team-based Keychain partition, use an Apple-issued signing identity from the same team across releases. An explicit Developer ID in `TINYJS_SIGN_IDENTITY` takes precedence. Without either setting, builds use ad hoc signing.

The WebKit check opens a temporary test window and needs an active macOS desktop. Tests run with synthetic messages and local servers. Runtime dependency notices are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Local agent access

[Connect Codex, Claude Code, Pi or OpenCode](docs/AGENT.md) through the bundled Go MCP server. Open **Settings → MCP** for the current access status, client commands and a prompt for your agent. Choose **Tiny Mail → Enable MCP until quit**. On first use, grant a session or permanent access to all accounts, or deny the request. The client can retrieve mail without more prompts and may send it to a cloud model. Choose **Tiny Mail → Revoke all MCP permissions** to stop access and clear saved grants. The adapter can also prepare an account form or open the provider’s rules page. Complete login and edits yourself.

## Local diagnostics

Run `make logs` after launching Tiny Mail to follow the latest 50 events and new entries. For an incident, note the time and check `~/Library/Logs/com.mikhailangelov.tinymail/events.log` and the previous file `events.log.1`. Each file is limited to 512 KiB.

Each JSON line records a UTC timestamp, app version, random session ID, operation, status and, when available, duration in milliseconds. Look for startup failures, local database errors, helper disconnects, sync failures and recovery, failed commands and operations taking at least five seconds. The logger excludes message content, addresses, URLs, credentials, command arguments and raw error text. Logs stay on this Mac.

## Releases

Pushes to `main`, pull requests and manual runs check types, lint, run tests with coverage, and build and verify the Intel app.

To release, update the version in `tinyjs.json` and push its matching `vX.Y.Z` tag. GitHub Actions runs the same checks on Intel and Apple Silicon, then publishes both ZIPs and their checksums together. After publication, the `publish-homebrew` job updates both checksums and pushes the cask to the [Homebrew tap](https://github.com/mikhail-angelov/homebrew-tap). Set the Actions secret `HOMEBREW_TAP_TOKEN` to a fine-grained token with Contents read and write access only to that repository.
