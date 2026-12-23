<img src="assets/icon.png" width="128" alt="">

# Dahua Cam Viewer

Watch the cameras of a Dahua-compatible recorder (Dahua, IMOU and many rebrands) in a simple window on your own computer. No cloud, no account, no plugins.

- **Live view**: 4 cameras per page, or one camera on the whole window
- **Archive**: timeline, calendar with highlighted days, synchronized playback of 4 cameras
- **Download** any part of a recording as MP4
- **Turn** rotating cameras and jump to saved positions
- Normal and HD quality, sound, full screen
- Interface in English and Ukrainian, chosen by the browser language

![Four cameras live](docs/screenshots/live.png)

<details>
<summary>More screenshots</summary>

**First start**: address, login and password

![Connect your recorder](docs/screenshots/setup.png)

**One camera** with rotation buttons and saved positions

![One camera](docs/screenshots/camera.png)

**Archive** with the calendar and timeline

![Archive](docs/screenshots/archive.png)

</details>

*The pictures show a demo recorder with drawn scenes.*

## Download and run

Nothing to install. Get the file for your system from the [Releases](../../releases/latest) page.

| System | File | How to open |
|---|---|---|
| Windows 10, 11 | `Cameras-…-Windows-x64.zip` | Unpack the archive (right click → **Extract All**), open the folder, double-click **Cameras.bat** |
| Mac (M1 and newer) | `Cameras-…-macOS-arm64.zip` | Double-click to unpack, then open **Cameras** |
| Mac (Intel) | `Cameras-…-macOS-x64.zip` | Same |
| Linux | `Cameras-…-Linux-x64.AppImage` | Right click → Properties → allow executing, then double-click |

Enter the recorder address, login and password. That is all: cameras are found automatically.

**First start.** The files are not signed with a paid certificate, so the system may ask to confirm:

- Windows: **More info** → **Run anyway**.
- Mac: open **System Settings → Privacy & Security**, scroll down and press **Open Anyway**. Then allow access to the local network when asked and press Connect once more if the first attempt failed.

Google Chrome is recommended; Edge, Brave and Chromium work too. The computer must be on the same network as the recorder. The program closes together with its window.

**Where do I find the recorder address?** On the recorder screen: Main menu → Network → TCP/IP. It looks like `192.168.1.108`.

**Tip:** create a separate user on the recorder for this program instead of using `admin`.

## Controls

| Action | How |
|---|---|
| Open one camera / back to all | Click it / `Esc` or `0` |
| Choose a camera on the page | `1`–`4` |
| Other cameras | `‹ ›` or `Page Up` / `Page Down` |
| Turn a camera | Hold an arrow on the screen or keyboard |
| Watch the archive | **Archive**, pick a day, click the timeline |
| Zoom the timeline | Scroll over it |
| Pause, jump 10 s | `Space`, `←` `→` |
| Select a part to download | `I` and `O`, or drag with `Shift` on the timeline |
| Full screen | `F` |
| Rename or hide cameras | **Settings** |

Camera names come from the recorder. A name typed in **Settings** is kept only on this computer.

## Problems

| Problem | What to do |
|---|---|
| "Nothing answers at this address" | Check the address and that you are on the same network. On a Mac also check System Settings → Privacy & Security → Local Network → Cameras |
| "Wrong login or password" | Do not guess: the recorder locks the account for about 30 minutes after several mistakes |
| Picture appears after a few seconds | Normal: the camera sends a full frame only every few seconds |
| "This browser cannot play H.265" | Use Google Chrome, or switch the camera to H.264 on the recorder. If ffmpeg is installed, the video is converted automatically |
| No sound | Only AAC sound is supported; choose AAC for the camera on the recorder |
| "Cameras are open in another window" | Video plays in one window at a time. Press **Watch here** to continue in this one |
| Anything else | Look into `server.log` in the settings folder, see below |

## Privacy and safety

- The page is available only on this computer (`127.0.0.1`).
- The password is protected by the system: Keychain on macOS, DPAPI on Windows, Secret Service on Linux. Where Linux has none, it is kept in a file that only you can read.
- Settings are kept in `%APPDATA%\dahua-cam-viewer` (Windows), `~/Library/Application Support/dahua-cam-viewer` (macOS) or `~/.config/dahua-cam-viewer` (Linux).
- The program never changes recorder settings. It only reads video and turns cameras when you ask.

## Build it yourself

One source for all systems, plain JavaScript without npm dependencies. A package is this source plus the official Node.js runtime.

**On GitHub:** fork the repository and enable Actions. Every push builds all packages (Actions → Build → Artifacts); a tag like `v1.0.0` publishes them on the Releases page.

**On your computer** (needs [Node.js](https://nodejs.org) 22+):

```
npm start                              run from source
npm test                               tests against a fake recorder
node scripts/build.mjs                 package for this system, goes to dist/
node scripts/build.mjs win-x64         Windows package, can be built anywhere
```

macOS packages have to be built on macOS (needs Xcode Command Line Tools), AppImage on Linux.

```
server.mjs          HTTP and WebSocket server
lib/nvr.mjs         recorder API: login, detection, recordings, PTZ
lib/rtsp.mjs        RTSP client, live video and playback -> fragmented MP4
lib/dhav.mjs        downloaded recordings (DHAV) -> MP4
lib/mp4.mjs         MP4 writer
lib/codec.mjs       H.264 / H.265 / AAC headers
lib/config.mjs      settings and password storage
public/             the page; texts are in i18n.js
scripts/            launcher, package builder, Mac shell (Dock icon)
test/               tests, fake recorder, check of built packages
```

Video is not re-encoded, only repackaged, and played through MediaSource. The codec is read from each stream, so H.264 and H.265 can be mixed. Only the current page of cameras is loaded, video plays only in the window opened last, and the server allows at most 12 streams.

Optional `config.json` keys: `port` (8787), `httpPort` (80), `rtspPort` (554), `aspect` (1.7778), `lang` (`auto`, `en`, `uk`).

## License

[MIT](LICENSE). An independent project, not affiliated with or endorsed by Dahua. Product names belong to their owners.
