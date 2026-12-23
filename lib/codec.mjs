// H.264 / H.265 parameter sets: picture size and decoder configuration records for MP4.
class Bits {
  constructor(nal, skip) {
    const out = []; // remove emulation prevention bytes
    for (let i = skip, z = 0; i < nal.length; i++) {
      if (z >= 2 && nal[i] === 3) {
        z = 0;
        continue;
      }
      z = nal[i] === 0 ? z + 1 : 0;
      out.push(nal[i]);
    }
    this.b = out;
    this.p = 0;
  }
  u(n) {
    let v = 0;
    while (n--) {
      v = v * 2 + (((this.b[this.p >> 3] || 0) >> (7 - (this.p & 7))) & 1);
      this.p++;
    }
    return v;
  }
  ue() {
    let z = 0;
    while (!this.u(1) && z < 32) z++;
    return 2 ** z - 1 + this.u(z);
  }
  se() {
    const v = this.ue();
    return v & 1 ? (v + 1) / 2 : -v / 2;
  }
}

function h264Size(sps) {
  const r = new Bits(sps, 1),
    profile = r.u(8);
  r.u(16);
  r.ue();
  let chroma = 1,
    separate = 0;
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128].includes(profile)) {
    chroma = r.ue();
    if (chroma === 3) separate = r.u(1);
    r.ue();
    r.ue();
    r.u(1);
    if (r.u(1))
      for (let i = 0; i < (chroma === 3 ? 12 : 8); i++)
        if (r.u(1))
          for (let j = 0, last = 8, next = 8; j < (i < 6 ? 16 : 64); j++) {
            if (next) next = (last + r.se() + 256) % 256;
            last = next || last;
          }
  }
  r.ue();
  const poc = r.ue();
  if (poc === 0) r.ue();
  else if (poc === 1) {
    r.u(1);
    r.se();
    r.se();
    for (let n = r.ue(); n > 0; n--) r.se();
  }
  r.ue();
  r.u(1);
  const w = (r.ue() + 1) * 16,
    map = r.ue() + 1,
    frameOnly = r.u(1);
  if (!frameOnly) r.u(1);
  r.u(1);
  const c = r.u(1) ? [r.ue(), r.ue(), r.ue(), r.ue()] : [0, 0, 0, 0];
  const sx = separate || chroma === 0 || chroma === 3 ? 1 : 2,
    sy = (chroma === 1 && !separate ? 2 : 1) * (2 - frameOnly);
  return { width: w - (c[0] + c[1]) * sx, height: map * 16 * (2 - frameOnly) - (c[2] + c[3]) * sy };
}

function h265Info(sps) {
  const r = new Bits(sps, 2);
  r.u(4);
  const sub = r.u(3),
    nested = r.u(1),
    ptl = r.b.slice(1, 13); // general profile, tier and level
  r.u(96);
  const present = [];
  for (let i = 0; i < sub; i++) present.push([r.u(1), r.u(1)]);
  if (sub) for (let i = sub; i < 8; i++) r.u(2);
  for (const [p, l] of present) {
    if (p) r.u(88);
    if (l) r.u(8);
  }
  r.ue();
  const chroma = r.ue();
  if (chroma === 3) r.u(1);
  let width = r.ue(),
    height = r.ue();
  if (r.u(1)) {
    const c = [r.ue(), r.ue(), r.ue(), r.ue()];
    width -= (c[0] + c[1]) * (chroma === 1 || chroma === 2 ? 2 : 1);
    height -= (c[2] + c[3]) * (chroma === 1 ? 2 : 1);
  }
  return { width, height, ptl, chroma, luma: r.ue(), chromaDepth: r.ue(), layers: sub + 1, nested };
}

const u16 = n => Buffer.from([n >> 8, n & 255]);

// NAL unit roles; anything else is picture data or metadata that stays in the stream.
export const nalKind = (codec, nal) => {
  if (codec === 'h265') {
    const t = (nal[0] >> 1) & 63;
    return t === 32
      ? 'vps'
      : t === 33
        ? 'sps'
        : t === 34
          ? 'pps'
          : t >= 16 && t <= 21
            ? 'key'
            : t < 32
              ? 'slice'
              : t === 35
                ? 'skip'
                : 'other';
  }
  const t = nal[0] & 31;
  return t === 7 ? 'sps' : t === 8 ? 'pps' : t === 5 ? 'key' : t >= 1 && t < 5 ? 'slice' : t === 9 ? 'skip' : 'other';
};

// Description of a video track, or null until all parameter sets are known.
export function videoTrack(codec, { vps, sps, pps }) {
  if (!sps || !pps || (codec === 'h265' && !vps)) return null;
  if (codec === 'h264') {
    const config = Buffer.concat([
      Buffer.from([1, sps[1], sps[2], sps[3], 0xff, 0xe1]),
      u16(sps.length),
      sps,
      Buffer.from([1]),
      u16(pps.length),
      pps,
    ]);
    return { type: 'video', codec, timescale: 90000, ...h264Size(sps), config };
  }
  const i = h265Info(sps);
  const head = Buffer.from([
    1,
    ...i.ptl,
    0xf0,
    0,
    0xfc,
    0xfc | i.chroma,
    0xf8 | i.luma,
    0xf8 | i.chromaDepth,
    0,
    0,
    (i.layers << 3) | (i.nested << 2) | 3,
    3,
  ]);
  const sets = [
    [32, vps],
    [33, sps],
    [34, pps],
  ].map(([t, n]) => Buffer.concat([Buffer.from([0x80 | t, 0, 1]), u16(n.length), n]));
  return { type: 'video', codec, timescale: 90000, width: i.width, height: i.height, config: Buffer.concat([head, ...sets]) };
}

const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
export function aacTrack(asc) {
  const rate = RATES[((asc[0] & 7) << 1) | (asc[1] >> 7)];
  return rate ? { type: 'audio', codec: 'aac', timescale: rate, channels: (asc[1] >> 3) & 15 || 1, config: Buffer.from(asc) } : null;
}
// ADTS header -> AudioSpecificConfig
export const adtsConfig = b => {
  const type = (b[2] >> 6) + 1,
    rate = (b[2] >> 2) & 15,
    ch = ((b[2] & 1) << 2) | (b[3] >> 6);
  return Buffer.from([(type << 3) | (rate >> 1), ((rate & 1) << 7) | (ch << 3)]);
};
