// Converts a recording in the recorder's own DHAV format into a plain MP4 file.
import { nalKind, videoTrack, aacTrack, adtsConfig } from './codec.mjs';
import { Mp4File } from './mp4.mjs';

const START = '\x00\x00\x01';
function* annexB(b) {
  let from = -1;
  for (let i = b.indexOf(START, 0, 'latin1'); i >= 0; i = b.indexOf(START, i + 3, 'latin1')) {
    if (from >= 0) yield b.subarray(from, b[i - 1] === 0 ? i - 1 : i);
    from = i + 3;
  }
  if (from >= 0 && from < b.length) yield b.subarray(from);
}
// The first NAL unit of a key frame is a parameter set, which tells the codecs apart.
const guessCodec = n => ((n[0] & 31) === 7 || (n[0] & 31) === 9 ? 'h264' : [32, 33, 35].includes((n[0] >> 1) & 63) ? 'h265' : null);

export async function dhavToMp4(source, fh) {
  const out = new Mp4File(fh),
    sets = {};
  let codec,
    video,
    audio,
    open,
    lastMs,
    lastDuration = 6000,
    buf = Buffer.alloc(0);
  await out.start();
  const close = async d => {
    if (open) {
      open.duration = lastDuration = d;
      await out.add(video, open);
      open = null;
    }
  };

  async function frame(type, ms, b) {
    if (type === 0xf0) {
      if (!video) return;
      for (let i = 0; i + 7 < b.length && b[i] === 0xff && (b[i + 1] & 0xf0) === 0xf0;) {
        const size = ((b[i + 3] & 3) << 11) | (b[i + 4] << 3) | (b[i + 5] >> 5),
          head = b[i + 1] & 1 ? 7 : 9;
        if (size <= head || i + size > b.length) return;
        const t = audio || aacTrack(adtsConfig(b.subarray(i)));
        if (!t) return;
        audio ||= out.addTrack(t);
        await out.add(audio, { data: [Buffer.from(b.subarray(i + head, i + size))], size: size - head, duration: 1024 });
        i += size;
      }
      return;
    }
    if (type !== 0xfd && type !== 0xfc && type !== 0xfe) return;
    const data = [];
    let key = false,
      picture = false;
    for (const n of annexB(b)) {
      if (n.length < 3) continue;
      codec ||= guessCodec(n);
      if (!codec) return;
      const k = nalKind(codec, n);
      if (k === 'vps' || k === 'sps' || k === 'pps') sets[k] ||= Buffer.from(n);
      else if (k !== 'skip') {
        key ||= k === 'key';
        picture ||= k !== 'other';
        const l = Buffer.alloc(4);
        l.writeUInt32BE(n.length);
        data.push(l, Buffer.from(n));
      }
    }
    if (!picture) return;
    if (!video) {
      const t = key && videoTrack(codec, sets);
      if (!t) return;
      video = out.addTrack(t);
    }
    if (open) {
      const d = (ms - lastMs + 65536) % 65536;
      await close(d > 0 && d < 3000 ? d * 90 : lastDuration);
    } // gaps between recordings are cut out
    lastMs = ms;
    open = { data, size: data.reduce((a, x) => a + x.length, 0), key };
  }

  for await (const chunk of source) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : Buffer.from(chunk);
    for (;;) {
      const i = buf.indexOf('DHAV', 0, 'latin1');
      if (i < 0) {
        buf = buf.subarray(Math.max(0, buf.length - 3));
        break;
      }
      if (i) buf = buf.subarray(i);
      if (buf.length < 24) break;
      const size = buf.readUInt32LE(12);
      if (size < 32 || size > 32 << 20) {
        buf = buf.subarray(4);
        continue;
      }
      if (buf.length < size) break;
      await frame(buf[4], buf.readUInt16LE(20), buf.subarray(24 + buf[22], size - 8));
      buf = buf.subarray(size);
    }
  }
  await close(lastDuration);
  if (!video) throw new Error('No video in the recording');
  await out.finish();
}
