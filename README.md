# The Game Note — Infinite Canvas Board App

A **native Linux, Windows and Android alternative to Milanote**, built with Tauri v2, Rust, and React. 

**Local-first, private, and fast.** No subscriptions, no telemetry, no cloud lock-in, and no arbitrary card limits. Your data lives in a local SQLite database on your machine with peer-to-peer and encrypted cloud relay synchronization.

---

## 📦 Downloads & Installation

Pre-built binaries are available on the [GitHub Releases](https://github.com/Anchxt11/the-game-note/releases) page:

### 1. Pop!_OS / Ubuntu / Debian (`.deb`)
Download `GameNote_<version>_amd64.deb` and install via terminal or Eddy:
```bash
sudo dpkg -i GameNote_*_amd64.deb
# or install via apt to auto-resolve dependencies:
sudo apt install ./GameNote_*_amd64.deb
```

### 2. CachyOS / Arch Linux / Universal Linux (`.AppImage`)
Download `GameNote_<version>_amd64.AppImage`, make it executable, and run:
```bash
chmod +x GameNote_*_amd64.AppImage
./GameNote_*_amd64.AppImage
```
*(Tip: You can also manage it with [AppImageLauncher](https://github.com/TheAssassin/AppImageLauncher) for desktop launcher integration).*

### 3. Windows 10 / 11 (`-setup.exe`)
Download `GameNote_<version>_x64-setup.exe` and run it. It installs for your user only, so it needs no administrator rights.
1. The installer isn't code-signed, so SmartScreen may show **"Windows protected your PC"**. Choose **More info → Run anyway**.
2. On first launch, Windows Firewall may ask about network access. Allow **Private networks** to sync with other devices on your Wi-Fi.

### 4. Android (`.apk`)
Download `GameNote-<version>-universal.apk` directly to your phone:
1. Open the downloaded `.apk` file.
2. If prompted, allow **"Install unknown apps"** for your browser or file manager.
3. Tap **Install**.

---

## 🔄 Accounts, Boards & Real-Time Sync

GameNote features an encrypted **Zero-Knowledge Sync Engine** powered by `cr-sqlite` (Conflict-free Replicated Relations). Sync works across Linux, Windows and Android devices seamlessly.

### Your Account and Your Boards
- **Account** — Pick a username when the app opens. It is stored on your device and shown on your comments. There is no password, so it's a name tag rather than a lock.
- **Your board** — Your own space: Home, its nested boards and its wiki. It stays on your device until you share it.
- **Collaborated boards** — Boards other people shared with you. Join as many as you like.

Every board has its own database and its own encryption key, so nothing moves from one to another unless you copy and paste it. The button at the top left (**Boards** on Android) takes you back to the opening screen.

Only the open board syncs live. The others are checked every few minutes and show **New changes** when there is something to see.

### Share a Board
1. Open the board, then **Settings → Share**.
2. Send the link, or show the QR code. Both hold the relay address and the board's key, so **anyone who has them can read and edit the whole board**.
3. The other person chooses **Join a board** on the opening screen, then pastes the link or scans the code.

To use your own board on a second device, choose **It's on my other device** there and use the same link.

### Two Ways to Sync

- **Local Wi-Fi** — Devices on the same network find each other and sync directly, with no internet connection and no cloud quota. Without a relay, people can only join while they are on your Wi-Fi and you have the board open.
- **Cloud relay** — For people on other networks. Enter your relay's address when you create your board, or later in **Settings → Cloud relay**. Your collaborators don't need a relay of their own: they use yours through the link. Opening **Share** puts a full copy of the board on the relay, so people can join while you're offline.

Everything sent through a relay is encrypted with **XChaCha20-Poly1305** before it leaves your device. The relay only passes on ciphertext and cannot read your notes. Pictures are encrypted the same way and travel through the relay once its owner has [turned that on](#pictures-over-the-relay). Otherwise they are only transferred over local Wi-Fi.

### Editing Together
Every comment, to-do and table cell is saved separately, so people can change different things on the same card at the same time. If two people change the *same* text, the newest edit is shown and the card gets a **2 versions** mark. Open it to read, copy or restore the other text. This also works for edits made offline. Undo only takes back your own changes.

### See Who Is Working Where
A small round pin with a person's initial sits on the card they have selected or are editing. If they are inside a nested board, the pin is on that board's card. Pins go away when people move on, close the board or do nothing for five minutes. They are encrypted, sent directly and never saved.

Over the cloud this needs an up-to-date relay. If yours is older, deploy it once more with the steps below. Its address, your links and your boards stay the same.

### Updating from an Earlier Version
Your existing boards stay where they are and keep syncing. If they were synced with other devices, the app asks once whose they are: choose **They're mine** if you started them, or **Someone else's** if you joined them. Everyone has to update: a board only syncs between devices that run the same version of its data format. Until then changes are kept on each device.

---

#### 🚀 Deploy Your Own Free Cloud Relay (Optional / Self-Hosting)
By default, GameNote operates 100% offline and locally so random installs never consume third-party servers. If you want your own personal 24/7 cloud relay for remote sync, you can deploy your own Cloudflare Worker in 1 minute for **$0/month** (Cloudflare free tier includes 100,000 requests/day):

```bash
# 1. Clone the repo and enter the mailbox directory
git clone https://github.com/Anchxt11/the-game-note.git
cd the-game-note/mailbox

# 2. Install dependencies & authenticate with Cloudflare
npm install
npx wrangler login

# 3. Create the storage for pictures (see below; needs R2 turned on in your Cloudflare dashboard)
npx wrangler r2 bucket create gamenote-pictures

# 4. Deploy to your Cloudflare account
npx wrangler deploy
```

Wrangler will output your unique endpoint URL:
```text
Deployed gamenote-mailbox triggers:
  https://gamenote-mailbox.<your-subdomain>.workers.dev
```

Enter that URL when you create your board, or in **Settings → Cloud relay** for a board you already have.

#### Pictures over the Relay
The relay keeps pictures in [Cloudflare R2](https://developers.cloudflare.com/r2/pricing/), so everyone gets them, even while your computer is off. They are encrypted on your device first.

**Setting it up**, also for a relay you already have:
1. Open **R2 object storage** in the [Cloudflare dashboard](https://dash.cloudflare.com/) and turn it on. Cloudflare may ask for a payment method.
2. Get the latest version of this repo (`git pull`, and check that `mailbox/src/pictures.ts` is there) and run the commands above again, from `npm install` on. The output of the last one should list `PICTURES`. The relay's address, your links and your boards stay the same.
3. Have everyone update Game Note. Pictures that are already on your boards are uploaded when somebody who has them opens the board.

**Costs**: R2 is free up to 10 GB, so the relay stops taking new pictures at 9 GB. Change `PICTURE_LIMIT_GB` in `mailbox/wrangler.toml` to allow more. Each picture takes one request to upload and one per device to download, plus now and then one to see what is there. They don't count towards the Durable Objects limit.

**Good to know**: pictures over 25 MB aren't sent. Pictures you delete from a board stay in the storage. To run a relay without pictures, skip `r2 bucket create` and delete the `[[r2_buckets]]` lines in `mailbox/wrangler.toml`.

#### Syncing on Local WIFI/LAN

Requirements:
On Linux, run the following commands in your system

```bash
sudo ufw allow from 192.168.0.0/16 to any port 8766 proto udp comment "The Game Note Discovery (Private LAN only)"

sudo ufw allow from 192.168.0.0/16 to any port 8765 proto tcp comment "The Game Note Sync (Private LAN only)"

```

On Windows, choose **Private networks** when the firewall asks. If you dismissed that prompt, run this in PowerShell as administrator:

```powershell
New-NetFirewallRule -DisplayName "The Game Note Discovery" -Direction Inbound -Protocol UDP -LocalPort 8766 -Profile Private -Action Allow
New-NetFirewallRule -DisplayName "The Game Note Sync" -Direction Inbound -Protocol TCP -LocalPort 8765 -Profile Private -Action Allow
```


---

## ✨ Features

### Canvas Elements
- **Rich Text Notes** — Full heading levels, body text, callout cards, code blocks, quote blocks with decorators.
- **Checklists & Task Lists** — Drag-and-drop reordering, interactive check states, item detach and merge.
- **Organizer Columns** — Flexible vertical layout lanes that cards snap into.
- **Nested Sub-Boards** — Infinite depth board hierarchies with full breadcrumb navigation.
- **Visual Link Cards** — Rich OpenGraph visual bookmark previews (YouTube, Steam, GitHub, blogs).
- **Images & Media** — Local file upload or curated Unsplash stock library search.
- **Annotated Connectors** — Directional arrow lines and links between canvas cards.
- **Data Tables** — Editable multi-column tables with dynamic row and column manipulation.
- **Comments & Annotations** — Floating or pinned annotation cards.

### Interaction & Experience
- **Infinite Canvas** — Smooth 60fps pan and pinch/wheel zoom.
- **Multi-Select & Lasso** — Box select multiple items to move, recolor, or delete in bulk.
- **Undo / Redo** — Full 30-step historical undo/redo stack (`Ctrl+Z` / `Ctrl+Shift+Z`).
- **Clipboard** — System-wide copy, cut, and duplicate (`Ctrl+C`, `Ctrl+X`, `Ctrl+V`, `Ctrl+D`).
- **Unsorted Drawer** — Slide-out tray holding newly dropped or unpositioned items.
- **Search** — Instant SQLite full-text search across all nested boards, notes, and task items.

---

## 💾 Data Storage & Automated Backups

All data, media files, and cryptographic keys are stored locally on your machine in the standard platform directory:
```text
Linux:    ~/.local/share/com.anchit.gameNote/
Windows:  %APPDATA%\com.anchit.gameNote\
```

- `milanote.db` — Main SQLite database (contains all boards, notes, cards, and CRDT change history).
- `files/` — Content-addressed image and media storage.
- `backups/` — Automated rolling daily backups (rotates last 7 days of snapshots).
- `sync_secret.key` — The board's private 32-byte encryption key.
- `spaces.json` — The accounts on this device and the boards each one has.
- `spaces/<id>/` — One folder per additional board, each with its own database, files, backups and key.

You can also create and export a manual database snapshot at any time from **Settings $\rightarrow$ Backups $\rightarrow$ Create & Export Backup**.

---

## 🛠️ Building from Source

### Prerequisites
- [Rust](https://rustup.rs/) (stable toolchain)
- [Node.js](https://nodejs.org/) v18+
- [Tauri v2 dependencies](https://tauri.app/start/prerequisites/) (`libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `librsvg2-dev`)

### Development Mode

```bash
# Clone repository
git clone https://github.com/Anchxt11/the-game-note.git
cd the-game-note

# Install frontend dependencies
npm install

# Run desktop app with hot-reload
npm run tauri dev
```

### Build Desktop Packages (Linux)
```bash
npm run tauri build
```
Binaries will be output to:
- `.deb`: `target/release/bundle/deb/`
- `.AppImage`: `target/release/bundle/appimage/`

### Build the Windows Installer
On Windows, install the [Microsoft C++ Build Tools](https://tauri.app/start/prerequisites/#windows), then:
```bash
npm run tauri build
```
The installer is output to `target/release/bundle/nsis/`.

You don't need a Windows machine: the **Windows** workflow in GitHub Actions builds the installer for every pull request, and attaches it to each published release.

### Build Android APK
Ensure `ANDROID_HOME` and `NDK_HOME` are set in your environment:
```bash
npm run tauri android build -- --apk
```
Unsigned release APK will be generated at:
`src-tauri/gen/android/app/build/outputs/apk/universal/release/`

Sign the APK using `apksigner`:
```bash
apksigner sign --ks release.keystore --out GameNote-universal.apk <path-to-unsigned.apk>
```

---

## 🏗️ Architecture & Tech Stack

| Layer | Technology | Details |
|---|---|---|
| **Shell** | [Tauri v2](https://tauri.app/) | Native windowing, IPC commands, Android wrapper |
| **Frontend** | [React 18](https://react.dev/) + [TypeScript](https://www.typescriptlang.org/) | Infinite canvas engine, CSS variables design system |
| **Database** | [SQLite](https://www.sqlite.org/) + [`rusqlite`](https://github.com/rusqlite/rusqlite) | Local-first relational storage |
| **CRDT Engine** | [`cr-sqlite`](https://github.com/vlcn-io/cr-sqlite) | Conflict-free replicated tables & Hybrid Logical Clocks |
| **Encryption** | RustCrypto (`chacha20poly1305`, `hkdf`, `sha2`) | End-to-end encrypted sync payloads & tokens |
| **Relay** | [Cloudflare Workers](https://workers.cloudflare.com/) + Durable Objects | SQLite-backed ephemeral real-time relay |

---

## 📄 License
MIT License. Free and open source for personal and commercial use.
