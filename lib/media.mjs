// Video streams for the page and clip export.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { hms } from './nvr.mjs';
import { RtspStream } from './rtsp.mjs';
import { dhavToMp4 } from './dhav.mjs';

const streams = new Set();
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cam-viewer-'));
const clips = new Map();

export const count = () => streams.size;
export function cleanup() {
  for (const s of streams) s.kill();
  fs.rmSync(TMP, { recursive: true, force: true });
}

// Copies a stream of the recorder into `sink`: { write(buffer) -> bool, onDrain(fn), end() }.
// The video is never re-encoded unless the browser cannot play it and ffmpeg happens to be installed.
export function openStream({ nvr, path: rtspPath, transcoder, sink, onError }) {
  const { host, rtspPort: port, rtspTls: secure, user, password } = nvr;
  const source = new RtspStream({ host, port, secure, user, password, path: '/cam/' + rtspPath });
  streams.add(source);
  let ff = null;
  if (transcoder) {
    ff = spawn(
      transcoder,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        'pipe:0',
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-c:a',
        'copy',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-tune',
        'zerolatency',
        '-crf',
        '24',
        '-g',
        '30',
        '-pix_fmt',
        'yuv420p',
        '-vf',
        "scale='min(1920,iw)':-2",
        '-f',
        'mp4',
        '-movflags',
        'empty_moov+default_base_moof+frag_keyframe',
        '-frag_duration',
        '300000',
        '-flush_packets',
        '1',
        'pipe:1',
      ],
      { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
    );
    ff.stdin.on('error', () => {});
    ff.on('error', e => {
      onError(e.message);
      source.kill();
    });
    ff.on('close', () => sink.end());
    ff.stdout.on('data', d => {
      if (!sink.write(d)) {
        ff.stdout.pause();
        sink.onDrain(() => ff.stdout.resume());
      }
    });
  }
  source.on('data', d => {
    if (ff) ff.stdin.write(d);
    else if (!sink.write(d)) {
      source.sock.pause();
      sink.onDrain(() => source.sock.resume());
    }
  });
  source.on('close', e => {
    streams.delete(source);
    if (e) onError(e.message);
    if (ff) ff.stdin.end();
    else sink.end();
  });
  return {
    kill() {
      source.kill();
      ff?.kill('SIGKILL');
    },
  };
}

// "loadfile" returns the recording as a file, many times faster than playing it back.
export async function makeClip({ nvr, ch, date, from, to, signal }) {
  const id = crypto.randomBytes(12).toString('hex'),
    file = path.join(TMP, id + '.mp4');
  const fh = await fs.promises.open(file, 'w');
  try {
    const r = await nvr.get(
      `loadfile.cgi?action=startLoad&channel=${ch}&startTime=${date}%20${hms(from)}&endTime=${date}%20${hms(to)}&subtype=0`,
      signal,
    );
    await dhavToMp4(Readable.fromWeb(r.body), fh);
    await fh.close();
    clips.set(id, file);
    setTimeout(() => dropClip(id), 10 * 60_000).unref();
    return { id, size: fs.statSync(file).size };
  } catch (e) {
    await fh.close().catch(() => {});
    fs.rmSync(file, { force: true });
    throw e;
  }
}
// Every clip can be downloaded once; the caller removes the file.
export function takeClip(id) {
  const f = clips.get(id);
  clips.delete(id);
  return f;
}
function dropClip(id) {
  const f = takeClip(id);
  if (f) fs.rmSync(f, { force: true });
}
