// ffmpeg: repackages RTSP into fragmented MP4 for the browser and exports clips.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { hms } from './nvr.mjs';

const children = new Set();
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cam-viewer-'));
const clips = new Map();
let exporting = 0;

export const count = () => children.size;
export const isBusy = () => children.size > 0 || exporting > 0;
export function cleanup() {
  for (const p of children) p.kill('SIGKILL');
  fs.rmSync(TMP, { recursive: true, force: true });
}

// Recorders use self-signed certificates. Newer ffmpeg verifies them unless told otherwise;
// older versions do not verify and reject the unknown option.
const tlsOptions = {};
function tlsArgs(ffmpeg) {
  return (tlsOptions[ffmpeg] ??= /tls_verify/.test(spawnSync(ffmpeg, ['-hide_banner', '-h', 'demuxer=rtsp']).stdout)
    ? ['-tls_verify', '0']
    : []);
}

// The video is copied as is; transcoding is only for browsers that cannot play H.265.
export function openStream({ ffmpeg, nvr, tls, path: rtspPath, transcode, onError }) {
  const auth = `${encodeURIComponent(nvr.user)}:${encodeURIComponent(nvr.password)}`;
  const p = spawn(
    ffmpeg,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      // Do not add "-fflags nobuffer": it drops the first keyframe and delays the picture by a whole GOP.
      '-probesize',
      '500000',
      '-analyzeduration',
      '1000000',
      '-rtsp_transport',
      'tcp',
      '-timeout',
      '10000000',
      ...(tls ? tlsArgs(ffmpeg) : []),
      '-i',
      `${tls ? 'rtsps' : 'rtsp'}://${auth}@${nvr.host}:${nvr.rtspPort}/cam/${rtspPath}`,
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-c:a',
      'aac',
      '-b:a',
      '64k', // cameras may send G.711, which MP4 cannot hold
      ...(transcode
        ? [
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
          ]
        : ['-c:v', 'copy']),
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
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  children.add(p);
  let err = '';
  p.stderr.on('data', d => (err = (err + d).slice(-2000)));
  p.on('error', e => {
    children.delete(p);
    onError(e.message);
  });
  p.on('close', code => {
    children.delete(p);
    if (code && err) onError(err.trim());
  });
  return p;
}

const remux = (ffmpeg, src, dst, tag, signal) =>
  new Promise((ok, bad) => {
    const p = spawn(
      ffmpeg,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-y',
        '-i',
        src,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '64k',
        ...tag,
        '-movflags',
        '+faststart',
        dst,
      ],
      { stdio: 'ignore', signal },
    );
    children.add(p);
    p.on('error', e => {
      children.delete(p);
      bad(e);
    });
    p.on('close', c => {
      children.delete(p);
      c ? bad(new Error('ffmpeg exit code ' + c)) : ok();
    });
  });

// "loadfile" returns the recording as a file, many times faster than playing it back.
export async function makeClip({ ffmpeg, nvr, ch, date, from, to, signal }) {
  const id = crypto.randomBytes(12).toString('hex');
  const dav = path.join(TMP, id + '.dav'),
    mp4 = path.join(TMP, id + '.mp4');
  exporting++;
  try {
    const r = await nvr.get(
      `loadfile.cgi?action=startLoad&channel=${ch}` + `&startTime=${date}%20${hms(from)}&endTime=${date}%20${hms(to)}&subtype=0`,
      signal,
    );
    await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(dav), { signal });
    if (fs.statSync(dav).size < 1000) throw new Error('Empty recording');
    // Apple players need the hvc1 tag for H.265; ffmpeg refuses it for H.264, then go without.
    await remux(ffmpeg, dav, mp4, ['-tag:v', 'hvc1'], signal).catch(e => {
      if (signal.aborted) throw e;
      return remux(ffmpeg, dav, mp4, [], signal);
    });
    clips.set(id, mp4);
    setTimeout(() => dropClip(id), 10 * 60_000).unref();
    return { id, size: fs.statSync(mp4).size };
  } catch (e) {
    fs.rmSync(mp4, { force: true });
    throw e;
  } finally {
    exporting--;
    fs.rmSync(dav, { force: true });
  }
}
export const clipFile = id => clips.get(id);
export function dropClip(id) {
  const f = clips.get(id);
  clips.delete(id);
  if (f) fs.rmSync(f, { force: true });
}
