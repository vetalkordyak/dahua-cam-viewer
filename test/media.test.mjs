// Video repackaging for both codecs: live fragments and downloaded clips.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { RtspStream } from '../lib/rtsp.mjs';
import { dhavToMp4 } from '../lib/dhav.mjs';
import { startFakeNvr, dhav, PASSWORD } from './fake-nvr.mjs';

function boxes(b, prefix = '', out = {}) {
  for (let i = 0; i + 8 <= b.length;) {
    let n = b.readUInt32BE(i),
      head = 8;
    const type = b.toString('latin1', i + 4, i + 8),
      name = prefix + type;
    if (n === 1) {
      n = Number(b.readBigUInt64BE(i + 8));
      head = 16;
    }
    assert.ok(n >= head && i + n <= b.length, 'broken box ' + name);
    (out[name] ??= []).push(b.subarray(i + head, i + n));
    if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'moof', 'traf'].includes(type)) boxes(b.subarray(i + head, i + n), name + '/', out);
    i += n;
  }
  return out;
}
const size = entry => [entry.readUInt16BE(32), entry.readUInt16BE(34)];

for (const [codec, tag] of [
  ['h264', 'avc1'],
  ['h265', 'hvc1'],
]) {
  test(`live ${codec} becomes fragmented MP4`, async () => {
    const nvr = await startFakeNvr({ codec }),
      chunks = [];
    const s = new RtspStream({
      host: '127.0.0.1',
      port: nvr.rtspPort,
      user: 'admin',
      password: PASSWORD,
      path: '/cam/realmonitor?channel=1&subtype=1',
    });
    s.on('data', d => chunks.push(d));
    const error = await new Promise(r => {
      s.on('close', r);
      setTimeout(() => s.kill(), 1500);
    });
    nvr.close();
    assert.equal(error, undefined);
    const b = boxes(Buffer.concat(chunks)),
      entry = b['moov/trak/mdia/minf/stbl/stsd'][0].subarray(8);
    assert.equal(entry.toString('latin1', 4, 8), tag);
    assert.deepEqual(size(entry), [320, 180]);
    assert.ok(b.moof.length > 3 && b.moof.length === b.mdat.length);
    const times = b['moof/traf/tfdt'].map(t => Number(t.readBigUInt64BE(4)));
    assert.deepEqual(
      times,
      [...times].sort((x, y) => x - y),
    );
  });
  test(`recording ${codec} becomes plain MP4`, async () => {
    const file = path.join(os.tmpdir(), `clip-test-${process.pid}-${codec}.mp4`),
      fh = await fs.promises.open(file, 'w'),
      src = dhav(codec);
    const parts = Array.from({ length: Math.ceil(src.length / 777) }, (_, i) => src.subarray(i * 777, (i + 1) * 777));
    await dhavToMp4(Readable.from(parts), fh);
    await fh.close();
    const b = boxes(fs.readFileSync(file)),
      T = 'moov/trak/mdia/minf/stbl/';
    fs.rmSync(file);
    assert.equal(b[T + 'stsd'][0].toString('latin1', 12, 16), tag);
    assert.equal(b[T + 'stsz'][0].readUInt32BE(8), 20);
    assert.equal(b[T + 'stss'][0].readUInt32BE(4), 2);
    assert.equal(b['moov/trak/mdia/mdhd'][0].readUInt32BE(16), 20 * 9000);
  });
}
