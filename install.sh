#!/bin/bash
# One-step installer for macOS and Linux: gets Node.js and ffmpeg if needed, makes a desktop shortcut, opens the app.
cd "$(dirname "$0")" || exit 1
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"

need=()
node -e 'process.exit(+process.versions.node.split(".")[0] >= 18 ? 0 : 1)' 2>/dev/null || need+=(node)
# ffmpeg 5 or newer: older versions use other option names
v=$(ffmpeg -version 2>/dev/null | sed -nE '1s/^ffmpeg version n?([0-9]+).*/\1/p')
{ command -v ffmpeg >/dev/null && [ "${v:-99}" -ge 5 ]; } || need+=(ffmpeg)

if [ ${#need[@]} -gt 0 ]; then
  echo "Missing: ${need[*]}"
  sudo=; [ "$(id -u)" = 0 ] || sudo=sudo
  if command -v brew >/dev/null; then cmd="brew install ${need[*]}"
  elif command -v apt-get >/dev/null; then cmd="$sudo apt-get update && $sudo apt-get install -y ${need[*]/#node/nodejs}"
  elif command -v dnf >/dev/null; then cmd="$sudo dnf install -y ${need[*]/%ffmpeg/ffmpeg-free}"; cmd=${cmd/ node/ nodejs}
  elif command -v pacman >/dev/null; then cmd="$sudo pacman -S --needed ${need[*]/#node/nodejs}"
  else
    echo "Install Homebrew first (https://brew.sh), then run this file again."
    exit 1
  fi
  echo "This will run: $cmd"
  read -r -p "Press Enter to continue or Ctrl+C to cancel. " </dev/tty 2>/dev/null
  bash -c "$cmd" || { echo "Installation failed, see the messages above."; exit 1; }
fi

node -e 'process.exit(+process.versions.node.split(".")[0] >= 18 ? 0 : 1)' 2>/dev/null \
  || { echo "Node.js 18 or newer is required. Get it from https://nodejs.org and run this file again."; exit 1; }
node scripts/shortcut.mjs && node scripts/launch.mjs
