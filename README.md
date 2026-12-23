# Dahua Cam Viewer

Watch the cameras of a Dahua-compatible recorder (Dahua, IMOU and many rebrands) in a simple window on your own computer. No cloud, no account, no plugins.

- **Live view**: 4 cameras per page, or one camera on the whole window
- **Archive**: timeline, calendar with highlighted days, synchronized playback of 4 cameras
- **Download** any part of a recording as MP4
- **Turn** rotating cameras and jump to saved positions
- Normal and HD quality, sound, full screen
- Interface in English and Ukrainian, chosen by the browser language

## Install (macOS, Linux)

1. Download this project: green **Code** button → **Download ZIP**, then unpack it. Keep the folder where it will stay.
2. Open **Terminal**, type `bash ` (with a space), drag the file `install.sh` from the folder into the window and press **Enter**.
3. A window opens. Enter the recorder address, login and password. That is all: cameras are found automatically.

Next time use the **Cameras** shortcut on the desktop.

If Node.js or ffmpeg is missing, the installer offers to get it from the official packages of your system. On a Mac this needs [Homebrew](https://brew.sh).

Google Chrome, Edge, Brave or Chromium is recommended. The computer must be on the same network as the recorder.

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
| "Nothing answers at this address" | Check the address and that you are on the same network |
| "Wrong login or password" | Do not guess: the recorder locks the account for about 30 minutes after several mistakes |
| Picture appears after a few seconds | Normal: the camera sends a full frame only every few seconds |
| Slow HD or archive | Your browser cannot play H.265, so the video is converted on the fly. Try Chrome with hardware acceleration |
| macOS: no picture | Start the program with the shortcut, not in another way: macOS gives network access to Terminal, which the shortcut uses |
| "Cameras are open in another window" | Video plays in one window at a time. Press **Watch here** to continue in this one |
| Anything else | Look into `server.log` in the program folder |

## Privacy and safety

- The page is available only on this computer (`127.0.0.1`).
- The password is stored in the system keychain, or in the file `.password` that only you can read if there is no keychain. While video is playing, it is visible in the arguments of the `ffmpeg` process to other users of the same computer.
- Settings are in `config.json`. Both files are excluded from git.
- The program never changes recorder settings. It only reads video and turns cameras when you ask.

## For developers

No npm dependencies. Node.js 18+ and ffmpeg 5+.

```
server.mjs          HTTP and WebSocket server
lib/nvr.mjs         recorder API: login, detection, recordings, PTZ
lib/media.mjs       ffmpeg streams and clip export
lib/config.mjs      settings and password storage
public/             the page; texts are in i18n.js
scripts/            launcher and desktop shortcut
```

`npm start` runs the program, `npm test` runs the tests against a fake recorder.

Video is not re-encoded: ffmpeg repackages RTSP into fragmented MP4, and the page plays it through MediaSource. The codec is read from each stream, so H.264 and H.265 can be mixed; a stream the browser cannot play is converted to H.264. Only the current page of cameras is loaded, video plays only in the window opened last, and the server allows at most 12 streams.

Optional `config.json` keys: `port` (8787), `httpPort` (80), `rtspPort` (554), `aspect` (1.7778), `lang` (`auto`, `en`, `uk`), `ffmpeg` (path).
