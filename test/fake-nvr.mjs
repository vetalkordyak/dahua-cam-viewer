// A pretend recorder for tests: HTTP API with digest login, RTSP video of a test picture and DHAV files.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import crypto from 'node:crypto';

const md5 = s => crypto.createHash('md5').update(s).digest('hex');
export const PASSWORD = 'se:c ret';
export const DAY = '2026-01-05';

// Access units of an Annex B file: lists of NAL units, one picture each.
export function pictures(codec) {
  const b = fs.readFileSync(new URL(`./fixtures/test.${codec}`, import.meta.url)),
    nals = [],
    out = [];
  let from = -1;
  for (let i = 0; i + 2 < b.length; i++)
    if (!b[i] && !b[i + 1] && b[i + 2] === 1) {
      if (from >= 0) nals.push(b.subarray(from, b[i - 1] ? i : i - 1));
      from = i + 3;
      i += 2;
    }
  nals.push(b.subarray(from));
  let cur = [];
  for (const n of nals) {
    cur.push(n);
    if (codec === 'h264' ? [1, 5].includes(n[0] & 31) : ((n[0] >> 1) & 63) < 32) {
      out.push(cur);
      cur = [];
    }
  }
  return out;
}
export function dhav(codec) {
  return Buffer.concat(
    pictures(codec).map((nals, i) => {
      const data = Buffer.concat(nals.flatMap(n => [Buffer.from([0, 0, 0, 1]), n])),
        h = Buffer.alloc(24),
        t = Buffer.alloc(8);
      h.write('DHAV');
      h[4] = i % 10 ? 0xfc : 0xfd;
      h.writeUInt32LE(data.length + 32, 12);
      h.writeUInt16LE((65000 + i * 100) % 65536, 20); // the counter wraps around on the way
      t.write('dhav');
      return Buffer.concat([h, data, t]);
    }),
  );
}

function rtspSession(sock, codec) {
  let timer,
    seq = 0,
    ts = 4294960000,
    frame = 0;
  const frames = pictures(codec),
    h265 = codec === 'h265';
  const packet = (data, marker) => {
    const h = Buffer.alloc(16);
    h[0] = 0x24;
    h.writeUInt16BE(data.length + 12, 2);
    h[4] = 0x80;
    h[5] = 96 | (marker ? 128 : 0);
    h.writeUInt16BE(seq++ & 0xffff, 6);
    h.writeUInt32BE(ts >>> 0, 8);
    sock.write(Buffer.concat([h, data]));
  };
  const send = () => {
    const nals = frames[frame++ % frames.length];
    nals.forEach((n, i) => {
      const lastNal = i === nals.length - 1,
        head = h265 ? 2 : 1;
      if (n.length < 600) return packet(n, lastNal);
      for (let at = head; at < n.length; at += 600) {
        const type = h265 ? (n[0] >> 1) & 63 : n[0] & 31,
          end = at + 600 >= n.length;
        const f = (at === head ? 128 : 0) | (end ? 64 : 0) | type;
        packet(
          Buffer.concat([
            h265 ? Buffer.from([(n[0] & 0x81) | (49 << 1), n[1], f]) : Buffer.from([(n[0] & 0xe0) | 28, f]),
            n.subarray(at, at + 600),
          ]),
          end && lastNal,
        );
      }
    });
    ts += 9000;
  };
  sock.on('error', () => {}).on('close', () => clearInterval(timer));
  sock.on('data', d => {
    for (const r of d.toString().split('\r\n\r\n').filter(Boolean)) {
      const [, method, url] = r.match(/^(\w+) (\S+)/),
        cseq = (r.match(/CSeq: (\d+)/) || [])[1];
      const reply = (status, headers = '', body = '') =>
        sock.write(`RTSP/1.0 ${status}\r\nCSeq: ${cseq}\r\n${headers}${body ? `Content-Length: ${body.length}\r\n` : ''}\r\n${body}`);
      const a = r.match(/response="(\w+)"/),
        ok = a && a[1] === md5(`${md5(`admin:R:${PASSWORD}`)}:N:${md5(`${method}:${url}`)}`);
      if (method === 'OPTIONS') reply('200 OK');
      else if (!ok) reply('401 Unauthorized', 'WWW-Authenticate: Digest realm="R", nonce="N"\r\n');
      else if (method === 'DESCRIBE')
        reply(
          '200 OK',
          '',
          `v=0\r\nm=video 0 RTP/AVP 96\r\na=control:trackID=0\r\na=rtpmap:96 ${codec.toUpperCase()}/90000\r\nm=audio 0 RTP/AVP 8\r\na=control:trackID=1\r\na=rtpmap:8 PCMA/8000\r\n`,
        );
      else if (method === 'SETUP') reply('200 OK', 'Session: 1;timeout=60\r\nTransport: RTP/AVP/TCP;unicast;interleaved=0-1\r\n');
      else if (method === 'PLAY') {
        reply('200 OK');
        for (let i = 0; i < 5; i++) send();
        timer = setInterval(send, 100);
      } else reply('200 OK');
    }
  });
}

export async function startFakeNvr({ codec = 'h264' } = {}) {
  const state = { calls: [], failedLogins: 0 };
  function answer(u) {
    const q = u.searchParams,
      a = q.get('action');
    if (u.pathname.endsWith('magicBox.cgi')) return 'type=FAKE-NVR';
    if (u.pathname.endsWith('configManager.cgi'))
      return q.get('name') === 'ChannelTitle'
        ? Array.from({ length: 6 }, (_, i) => `table.ChannelTitle[${i}].Name=${i > 2 ? 'IPC' : 'Cam ' + (i + 1)}`).join('\r\n')
        : Array.from({ length: 6 }, (_, i) => `table.RemoteDevice.uuid:System_CONFIG_NETCAMERA_INFO_${i}.Enable=${i < 5}`).join('\r\n');
    if (u.pathname.endsWith('ptz.cgi')) {
      if (a === 'getStatus') return q.get('channel') === '2' ? 'status.MoveStatus=Idle' : 'Error';
      if (a === 'getPresets') return 'presets[0].Index=1\r\npresets[0].Name=Gate';
      state.calls.push(`${a} ${q.get('code')}`);
      return 'OK';
    }
    if (a === 'factory.create') return 'result=7';
    if (a === 'findFile')
      return q.get('condition.StartTime').slice(0, 10) > DAY || q.get('condition.EndTime').slice(0, 10) < DAY ? null : 'OK';
    if (a === 'findNextFile')
      return (
        'found=2\r\n' +
        [
          ['10:00:00', '10:00:30'],
          ['10:00:31', '10:01:00'],
        ]
          .map(([s, e], i) => `items[${i}].StartTime=${DAY} ${s}\r\nitems[${i}].EndTime=${DAY} ${e}\r\nitems[${i}].VideoStream=Main`)
          .join('\r\n')
      );
    return 'OK';
  }
  const nvr = http.createServer((req, res) => {
    const h = req.headers.authorization,
      get = k => h.match(new RegExp(`${k}="?([^",]+)`))[1];
    const good =
      h && get('response') === md5([md5(`admin:R:${PASSWORD}`), 'N', get('nc'), get('cnonce'), 'auth', md5('GET:' + req.url)].join(':'));
    if (!good) {
      if (h) state.failedLogins++;
      return res.writeHead(401, { 'WWW-Authenticate': 'Digest realm="R", qop="auth", nonce="N", opaque="O"' }).end();
    }
    const u = new URL(req.url, 'http://x');
    if (u.pathname.endsWith('loadfile.cgi')) return res.end(dhav(codec));
    const text = answer(u);
    text === null ? res.writeHead(400).end('Error') : res.end(text);
  });
  const rtsp = net.createServer(sock => rtspSession(sock, codec));
  await Promise.all([nvr, rtsp].map(x => new Promise(r => x.listen(0, '127.0.0.1', r))));
  return Object.assign(state, {
    httpPort: nvr.address().port,
    rtspPort: rtsp.address().port,
    close() {
      nvr.closeAllConnections?.();
      nvr.close();
      rtsp.close();
    },
  });
}
