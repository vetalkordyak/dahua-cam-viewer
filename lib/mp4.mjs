// MP4 writer: fragmented for streaming to the browser, plain for downloaded clips.
const u32 = (...n) => {
  const b = Buffer.alloc(n.length * 4);
  n.forEach((x, i) => b.writeUInt32BE(x >>> 0, i * 4));
  return b;
};
const u64 = n => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(n));
  return b;
};
const u16 = (...n) => {
  const b = Buffer.alloc(n.length * 2);
  n.forEach((x, i) => b.writeUInt16BE(x & 0xffff, i * 2));
  return b;
};
const box = (type, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]);
};
const full = (type, version, flags, ...parts) => box(type, u32(version * 0x1000000 + flags), ...parts);
const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

const ftyp = fragmented =>
  box('ftyp', Buffer.from(fragmented ? 'iso5\x00\x00\x02\x00iso5iso6mp41' : 'isom\x00\x00\x02\x00isomiso2mp41', 'latin1'));

function sampleEntry(t) {
  if (t.type === 'video')
    return box(
      t.codec === 'h265' ? 'hvc1' : 'avc1',
      Buffer.alloc(6),
      u16(1),
      Buffer.alloc(16),
      u16(t.width, t.height),
      u32(0x480000, 0x480000, 0),
      u16(1),
      Buffer.alloc(32),
      u16(24, 0xffff),
      box(t.codec === 'h265' ? 'hvcC' : 'avcC', t.config),
    );
  const d = (tag, ...p) => {
    const b = Buffer.concat(p);
    return Buffer.concat([Buffer.from([tag, b.length]), b]);
  };
  const esds = d(
    3,
    u16(t.id),
    Buffer.from([0]),
    d(4, Buffer.from([0x40, 0x15, 0, 0, 0]), u32(0, 0), d(5, t.config)),
    d(6, Buffer.from([2])),
  );
  return box(
    'mp4a',
    Buffer.alloc(6),
    u16(1),
    Buffer.alloc(8),
    u16(t.channels, 16, 0, 0),
    u32(t.timescale * 65536),
    full('esds', 0, 0, esds),
  );
}
function trak(t, duration, tables) {
  const video = t.type === 'video';
  return box(
    'trak',
    full(
      'tkhd',
      0,
      3,
      u32(0, 0, t.id, 0, Math.round((duration * 1000) / t.timescale), 0, 0),
      u16(0, 0, video ? 0 : 0x100, 0),
      MATRIX,
      u32((t.width || 0) * 65536, (t.height || 0) * 65536),
    ),
    box(
      'mdia',
      full('mdhd', 0, 0, u32(0, 0, t.timescale, duration), u16(0x55c4, 0)),
      full('hdlr', 0, 0, u32(0), Buffer.from(video ? 'vide' : 'soun'), Buffer.alloc(13)),
      box(
        'minf',
        video ? full('vmhd', 0, 1, Buffer.alloc(8)) : full('smhd', 0, 0, u32(0)),
        box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))),
        box('stbl', full('stsd', 0, 0, u32(1), sampleEntry(t)), ...tables),
      ),
    ),
  );
}
const mvhd = ms => full('mvhd', 0, 0, u32(0, 0, 1000, ms, 0x10000), u16(0x100, 0), u32(0, 0), MATRIX, Buffer.alloc(24), u32(9));

export const initSegment = tracks =>
  Buffer.concat([
    ftyp(true),
    box(
      'moov',
      mvhd(0),
      ...tracks.map(t =>
        trak(t, 0, [full('stts', 0, 0, u32(0)), full('stsc', 0, 0, u32(0)), full('stsz', 0, 0, u32(0, 0)), full('stco', 0, 0, u32(0))]),
      ),
      box('mvex', ...tracks.map(t => full('trex', 0, 0, u32(t.id, 1, 0, 0, 0)))),
    ),
  ]);

// samples: { data: Buffer[], size, duration, key }
export function fragment(seq, parts) {
  const build = offsets =>
    box(
      'moof',
      full('mfhd', 0, 0, u32(seq)),
      ...parts.map((p, i) =>
        box(
          'traf',
          full('tfhd', 0, 0x20000, u32(p.track.id)),
          full('tfdt', 1, 0, u64(p.time)),
          full(
            'trun',
            0,
            0x701,
            u32(p.samples.length, offsets[i]),
            ...p.samples.map(s => u32(s.duration, s.size, s.key ? 0x2000000 : 0x1010000)),
          ),
        ),
      ),
    );
  let at = build(parts.map(() => 0)).length + 8;
  const offsets = parts.map(p => {
    const o = at;
    for (const s of p.samples) at += s.size;
    return o;
  });
  return Buffer.concat([build(offsets), box('mdat', ...parts.flatMap(p => p.samples.flatMap(s => s.data)))]);
}

// Plain MP4: media data is written as it comes, the index goes to the end.
export class Mp4File {
  constructor(fh) {
    this.fh = fh;
    this.pos = 0;
    this.tracks = [];
    this.last = null;
    this.pending = [];
    this.pendingSize = 0;
  }
  async start() {
    const f = ftyp(false);
    this.mdat = f.length;
    await this.#write(f, Buffer.concat([u32(1), Buffer.from('mdat'), u64(0)]));
  }
  async #write(...bufs) {
    for (const b of bufs) {
      this.pending.push(b);
      this.pendingSize += b.length;
      this.pos += b.length;
    }
    if (this.pendingSize > 1 << 20) await this.#flush();
  }
  async #flush() {
    const b = Buffer.concat(this.pending);
    this.pending = [];
    this.pendingSize = 0;
    await this.fh.write(b);
  }
  addTrack(t) {
    const x = { ...t, id: this.tracks.length + 1, sizes: [], durations: [], keys: [], chunks: [] };
    this.tracks.push(x);
    return x;
  }
  async add(t, s) {
    if (this.last !== t) {
      t.chunks.push([this.pos, 0]);
      this.last = t;
    }
    t.chunks.at(-1)[1]++;
    t.sizes.push(s.size);
    t.durations.push(s.duration);
    if (s.key) t.keys.push(t.sizes.length);
    await this.#write(...s.data);
  }
  async finish() {
    const size = this.pos - this.mdat;
    const table = (type, rows) => full(type, 0, 0, u32(rows.length), ...rows.map(r => u32(...r)));
    const total = t => t.durations.reduce((a, b) => a + b, 0);
    const traks = this.tracks
      .filter(t => t.sizes.length)
      .map(t => {
        const stts = [],
          stsc = [];
        for (const d of t.durations) stts.at(-1)?.[1] === d ? stts.at(-1)[0]++ : stts.push([1, d]);
        t.chunks.forEach(([, n], i) => stsc.at(-1)?.[1] !== n && stsc.push([i + 1, n, 1]));
        return trak(t, total(t), [
          table('stts', stts),
          ...(t.type === 'video'
            ? [
                table(
                  'stss',
                  t.keys.map(k => [k]),
                ),
              ]
            : []),
          table('stsc', stsc),
          full('stsz', 0, 0, u32(0, t.sizes.length), ...t.sizes.map(n => u32(n))),
          full('co64', 0, 0, u32(t.chunks.length), ...t.chunks.map(([p]) => u64(p))),
        ]);
      });
    await this.#write(box('moov', mvhd(Math.round(Math.max(0, ...this.tracks.map(t => (total(t) * 1000) / t.timescale)))), ...traks));
    await this.#flush();
    await this.fh.write(u64(size), 0, 8, this.mdat + 8);
  }
}
