/* IFL Gamecast — replay video export. Browser only; no libraries.
 *
 * Draws the broadcast frame by frame on a canvas (faster than real time, at any resolution), encodes it with the browser's
 * own WebCodecs video encoder (H.264, or VP9 when H.264 isn't available) and writes the MP4 file itself.
 * Games are deterministic from their seed, so the video is rebuilt from the same simulation the site plays.
 *
 *   IFLVideo.supported()                       -> true when this browser can encode video
 *   IFLVideo.PRESETS                           -> the quality choices
 *   IFLVideo.availablePresets()                -> Promise of the presets this machine can encode
 *   IFLVideo.exportVideo(options)              -> Promise<{ blob, info }>   (see exportVideo below)
 */
(function (root) {
'use strict';
const IFL = root.IFL;

// ---------------------------------------------------------------- quality presets (16:9)
const PRESETS = [
  { id: '720p30', label: '720p · 30 fps', width: 1280, height: 720, fps: 30, mbps: 5 },
  { id: '1080p30', label: '1080p · 30 fps', width: 1920, height: 1080, fps: 30, mbps: 9 },
  { id: '1080p60', label: '1080p · 60 fps', width: 1920, height: 1080, fps: 60, mbps: 14 },
  { id: '1440p60', label: '1440p · 60 fps', width: 2560, height: 1440, fps: 60, mbps: 24 },
  { id: '2160p30', label: '4K · 30 fps', width: 3840, height: 2160, fps: 30, mbps: 32 },
  { id: '2160p60', label: '4K · 60 fps (best)', width: 3840, height: 2160, fps: 60, mbps: 50 },
];
const DEFAULT_PRESET = '1080p60';
const supported = () => typeof root.VideoEncoder === 'function' && typeof root.VideoFrame === 'function' && typeof root.Blob === 'function';

// H.264 level from macroblock load, VP9 level from luma sample rate: the lowest level that fits, so hardware decoders accept it
function avcLevel(w, h, fps) {
  const mbs = Math.ceil(w / 16) * Math.ceil(h / 16), rate = mbs * fps;
  for (const [lv, maxRate, maxFrame] of [[0x1f, 108000, 3600], [0x28, 245760, 8192], [0x2a, 522240, 8704], [0x32, 589824, 22080], [0x33, 983040, 36864], [0x34, 2073600, 36864]]) if (rate <= maxRate && mbs <= maxFrame) return lv;
  return 0x34;
}
function vp9Level(w, h, fps) {
  const rate = w * h * fps;
  for (const [lv, max] of [[31, 36864000], [40, 83558400], [41, 160432128], [50, 311951360], [51, 588251136]]) if (rate <= max) return lv;
  return 52;
}
const hex2 = n => n.toString(16).toUpperCase().padStart(2, '0');
function codecCandidates(p) {
  const a = avcLevel(p.width, p.height, p.fps), v = vp9Level(p.width, p.height, p.fps);
  return [
    { kind: 'avc', codec: 'avc1.6400' + hex2(a), name: 'H.264 High' },
    { kind: 'avc', codec: 'avc1.4D00' + hex2(a), name: 'H.264 Main' },
    { kind: 'vp9', codec: 'vp09.00.' + String(v) + '.08', name: 'VP9', level: v },
  ];
}
async function findCodec(p) {
  for (const c of codecCandidates(p)) {
    const cfg = Object.assign({ codec: c.codec, width: p.width, height: p.height, bitrate: p.mbps * 1e6, framerate: p.fps, latencyMode: 'quality' }, c.kind === 'avc' ? { avc: { format: 'avc' } } : {});
    try { const r = await VideoEncoder.isConfigSupported(cfg); if (r && r.supported) return Object.assign({}, c, { config: cfg }); } catch (e) {}
  }
  return null;
}
async function availablePresets() {
  if (!supported()) return [];
  const out = [];
  for (const p of PRESETS) { const c = await findCodec(p); if (c) out.push(Object.assign({}, p, { codecName: c.name })); }
  return out;
}

// ---------------------------------------------------------------- MP4 writer
// Fixed frame rate, no B-frames. The index (moov) goes in front of the media data so the file starts playing right away.
const enc = new TextEncoder();
function bytes(...parts) {
  let n = 0; for (const p of parts) n += p.length;
  const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const u8 = (...v) => Uint8Array.from(v);
const u16 = n => u8((n >> 8) & 255, n & 255);
const u32 = n => u8((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
const u64 = n => bytes(u32(Math.floor(n / 4294967296)), u32(n >>> 0));
const fourcc = s => enc.encode(s);
const zeros = n => new Uint8Array(n);
const u32s = arr => { const out = new Uint8Array(arr.length * 4), dv = new DataView(out.buffer); for (let i = 0; i < arr.length; i++) dv.setUint32(i * 4, arr[i]); return out; };
const u64s = arr => { const out = new Uint8Array(arr.length * 8), dv = new DataView(out.buffer); for (let i = 0; i < arr.length; i++) { dv.setUint32(i * 8, Math.floor(arr[i] / 4294967296)); dv.setUint32(i * 8 + 4, arr[i] >>> 0); } return out; };
const box = (type, ...payload) => { const body = bytes(...payload); return bytes(u32(8 + body.length), fourcc(type), body); };
const fullBox = (type, version, flags, ...payload) => box(type, u8(version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255), ...payload);
const MATRIX = bytes(u32(0x10000), u32(0), u32(0), u32(0), u32(0x10000), u32(0), u32(0), u32(0), u32(0x40000000));

class Mp4Writer {
  constructor(o) {
    this.o = o; this.samples = []; this.pending = []; this.pendingBytes = 0; this.parts = []; this.total = 0; this.description = null; this.lastTs = -1;
  }
  setDescription(d) { if (d && !this.description) this.description = d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength); }
  add(chunk) {
    if (chunk.timestamp <= this.lastTs) throw new Error('The encoder produced frames out of order, which this MP4 writer does not support. Try a lower quality setting.');
    this.lastTs = chunk.timestamp;
    const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data);
    this.samples.push({ size: data.length, key: chunk.type === 'key', ts: chunk.timestamp });
    this.pending.push(data); this.pendingBytes += data.length; this.total += data.length;
    if (this.pendingBytes >= 8 * 1048576) { this.parts.push(new Blob(this.pending)); this.pending = []; this.pendingBytes = 0; } // the browser keeps big Blobs outside memory
  }
  addRaw(c) { // a sample whose bytes are already copied: { data, key, ts }
    if (c.ts <= this.lastTs) throw new Error('The encoder produced frames out of order, which this MP4 writer does not support. Try a lower quality setting.');
    this.lastTs = c.ts;
    this.samples.push({ size: c.data.length, key: c.key, ts: c.ts });
    this.pending.push(c.data); this.pendingBytes += c.data.length; this.total += c.data.length;
    if (this.pendingBytes >= 8 * 1048576) { this.parts.push(new Blob(this.pending)); this.pending = []; this.pendingBytes = 0; }
  }
  get bytes() { return this.total; }
  entry() {
    const o = this.o, name = o.kind === 'avc' ? 'avc1' : 'vp09';
    let cfg;
    if (o.kind === 'avc') { if (!this.description) throw new Error('The encoder did not provide H.264 setup data.'); cfg = box('avcC', this.description); }
    else cfg = fullBox('vpcC', 1, 0, u8(0, o.level, (8 << 4) | (1 << 1) | 0, 1, 1, 1), u16(0)); // profile 0, level, 8-bit 4:2:0, limited range, BT.709, no extra data
    const colr = box('colr', fourcc('nclx'), u16(1), u16(1), u16(1), u8(0)); // tells players this is BT.709, limited range
    const compressor = zeros(32);
    return box(name, zeros(6), u16(1), zeros(16), u16(o.width), u16(o.height), u32(0x480000), u32(0x480000), u32(0), u16(1), compressor, u16(0x18), u16(0xffff), cfg, colr);
  }
  moov(chunkBase) {
    const o = this.o, S = this.samples, n = S.length, TS = 90000;
    const dts = i => Math.round(S[i].ts * TS / 1e6);
    const durs = []; for (let i = 0; i < n; i++) durs.push(i + 1 < n ? dts(i + 1) - dts(i) : Math.round(TS / o.fps));
    const runs = []; for (const d of durs) { const r = runs[runs.length - 1]; if (r && r[1] === d) r[0]++; else runs.push([1, d]); }
    const mediaDur = durs.reduce((a, b) => a + b, 0), movieDur = Math.round(mediaDur / TS * 1000);
    const per = o.samplesPerChunk, chunks = Math.ceil(n / per), rest = n - (chunks - 1) * per;
    const offsets = []; let at = chunkBase, i = 0;
    for (let c = 0; c < chunks; c++) { offsets.push(at); for (let k = 0; k < per && i < n; k++, i++) at += S[i].size; }
    const wide = at > 0xfffffff0;
    const keys = []; S.forEach((s, j) => { if (s.key) keys.push(j + 1); });
    const stsc = chunks === 1 ? [[1, n, 1]] : rest !== per ? [[1, per, 1], [chunks, rest, 1]] : [[1, per, 1]];
    const now = Math.floor(Date.now() / 1000) + 2082844800; // seconds since 1904
    const stbl = box('stbl',
      fullBox('stsd', 0, 0, u32(1), this.entry()),
      fullBox('stts', 0, 0, u32(runs.length), u32s(runs.flat())),
      fullBox('stss', 0, 0, u32(keys.length), u32s(keys)),
      fullBox('stsc', 0, 0, u32(stsc.length), u32s(stsc.flat())),
      fullBox('stsz', 0, 0, u32(0), u32(n), u32s(S.map(s => s.size))),
      wide ? fullBox('co64', 0, 0, u32(offsets.length), u64s(offsets)) : fullBox('stco', 0, 0, u32(offsets.length), u32s(offsets)));
    const minf = box('minf', fullBox('vmhd', 0, 1, zeros(8)), box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1))), stbl);
    const mdia = box('mdia', fullBox('mdhd', 0, 0, u32(now), u32(now), u32(TS), u32(mediaDur), u16(0x55c4), u16(0)),
      fullBox('hdlr', 0, 0, u32(0), fourcc('vide'), zeros(12), enc.encode('IFL Gamecast\0')), minf);
    const trak = box('trak', fullBox('tkhd', 0, 3, u32(now), u32(now), u32(1), u32(0), u32(movieDur), zeros(8), u16(0), u16(0), u16(0), u16(0), MATRIX, u32(o.width * 65536), u32(o.height * 65536)), mdia);
    const mvhd = fullBox('mvhd', 0, 0, u32(now), u32(now), u32(1000), u32(movieDur), u32(0x10000), u16(0x100), u16(0), zeros(8), MATRIX, zeros(24), u32(2));
    return { data: box('moov', mvhd, trak), duration: movieDur / 1000, wide };
  }
  finish() {
    if (this.pending.length) { this.parts.push(new Blob(this.pending)); this.pending = []; }
    if (!this.samples.length) throw new Error('No video was produced.');
    this.o.samplesPerChunk = this.o.samplesPerChunk || 15;
    const ftyp = box('ftyp', fourcc('isom'), u32(512), fourcc('isom'), fourcc('iso2'), this.o.kind === 'avc' ? fourcc('avc1') : fourcc('vp09'), fourcc('mp41'));
    const bigMdat = this.total + 8 > 0xfffffff0, mdatHead = bigMdat ? bytes(u32(1), fourcc('mdat'), u64(this.total + 16)) : bytes(u32(this.total + 8), fourcc('mdat'));
    let m = this.moov(0); // its size does not depend on the offsets, so measure first, then place the media data after it
    const base = ftyp.length + m.data.length + mdatHead.length;
    m = this.moov(base);
    return { blob: new Blob([ftyp, m.data, mdatHead, ...this.parts], { type: 'video/mp4' }), duration: m.duration };
  }
}

// ---------------------------------------------------------------- small drawing helpers
const FIELD_W = 1200, FIELD_H = 533.3;
const X = a => (a + 10) * 10, Y = y => y * 10;
const lum = hex => { const n = parseInt(hex.slice(1), 16); const c = [n >> 16, (n >> 8) & 255, n & 255].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ink = hex => lum(hex) > 0.4 ? '#111' : '#fff';
const dims = img => (img && img.naturalWidth ? [img.naturalWidth, img.naturalHeight] : [100, 100]);
const lerp = (a, b, p) => a + (b - a) * Math.max(0, Math.min(1, p));
const clamp01 = v => Math.max(0, Math.min(1, v));
const easeOut = p => 1 - Math.pow(1 - clamp01(p), 3);
const qLabel = q => q <= 4 ? ['', '1st', '2nd', '3rd', '4th'][q] : (q === 5 ? 'OT' : 'OT' + (q - 4));
const BARLOW = '"Barlow Condensed", "Arial Narrow", Impact, sans-serif';
const INTER = 'Inter, system-ui, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
const FONTS_NEEDED = ['800 40px "Barlow Condensed"', '700 40px "Barlow Condensed"', 'italic 800 40px "Barlow Condensed"', '900 20px Inter', '800 20px Inter', '700 20px Inter', '600 20px Inter'];
const BIG = ['TOUCHDOWN', 'PICK SIX', 'KICK RETURN TD', 'PUNT RETURN TD', 'FIELD GOAL', 'SAFETY', 'INTERCEPTED', 'FUMBLE', 'MUFFED PUNT', 'BLOCKED', 'BLOCKED PUNT', 'TURNOVER ON DOWNS', 'ONSIDE RECOVERED', 'OVERTIME'];
const CHIP_ORDER = ['TD', 'FG', 'SAFETY', '2PT', 'TO', 'DOWNS', 'MISS', 'FLAG', 'INJ', 'TIMEOUT', 'ONSIDE'];
const CHIP_COLORS = { TD: ['#3fbf62', '#fff'], FG: ['#3fbf62', '#fff'], SAFETY: ['#3fbf62', '#fff'], '2PT': ['#3fbf62', '#fff'], TO: ['#ff6b6b', '#fff'], DOWNS: ['#ff6b6b', '#fff'], MISS: ['#ff6b6b', '#fff'], FLAG: ['#f5c400', '#111'], INJ: ['#f08c3a', '#fff'], TIMEOUT: ['#1d1d21', '#9c9ca5'], ONSIDE: ['#1d1d21', '#9c9ca5'] };

function rr(c, x, y, w, h, r) { c.beginPath(); if (c.roundRect) c.roundRect(x, y, w, h, r); else c.rect(x, y, w, h); }
function setFont(c, style, weight, size, family) { c.font = `${style ? style + ' ' : ''}${weight} ${size}px ${family}`; }
function spacing(c, px) { if ('letterSpacing' in c) c.letterSpacing = px + 'px'; }
function wrap(c, text, maxW, maxLines) {
  const words = String(text).split(/\s+/), lines = []; let cur = '';
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w;
    if (c.measureText(t).width <= maxW || !cur) cur = t; else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) { lines.length = maxLines; let l = lines[maxLines - 1]; while (l.length > 1 && c.measureText(l + '…').width > maxW) l = l.slice(0, -1); lines[maxLines - 1] = l + '…'; }
  return lines;
}
function pathSegs(path) { // ball path: how long each leg takes (matches the site's player)
  const segs = []; let total = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const v = b.m === 'kick' ? 30 : b.m === 'air' ? 22 : 8.5;
    const dur = Math.max(0.18, Math.hypot(b.x - a.x, b.y - a.y) / v) + (b.m === 'kick' ? 0.25 : 0);
    segs.push({ a, b, dur, t0: total }); total += dur;
  }
  return { segs, total };
}
function leaders(g) { // best passer, rusher and receiver so far (both teams)
  const best = key => { let b = null; for (const ti of [0, 1]) for (const p of g.teams[ti].players) { const s = g.ps[p.id]; if (s && (s[key] || 0) > 0 && (!b || s[key] > b.s[key])) b = { p, s, t: g.teams[ti] }; } return b; };
  const out = [], q = best('py'), r = best('ry'), w = best('recy');
  if (q) out.push(['Passing', q.t, q.p.short, `${q.s.pc || 0}/${q.s.pa || 0}, ${q.s.py} yds${q.s.ptd ? ', ' + q.s.ptd + ' TD' : ''}`]);
  if (r) out.push(['Rushing', r.t, r.p.short, `${r.s.ra} car, ${r.s.ry} yds${r.s.rtd ? ', ' + r.s.rtd + ' TD' : ''}`]);
  if (w) out.push(['Receiving', w.t, w.p.short, `${w.s.rec} rec, ${w.s.recy} yds${w.s.rectd ? ', ' + w.s.rectd + ' TD' : ''}`]);
  return out;
}
function playerOfGame(g) {
  const sc = s => (s.py || 0) / 25 + (s.ptd || 0) * 4 - (s.pint || 0) * 2 + (s.ry || 0) / 10 + (s.rtd || 0) * 6 + (s.recy || 0) / 10 + (s.rectd || 0) * 6 + (s.sacks || 0) * 3 + (s.ints || 0) * 4 + (s.tk || 0) * 0.4 + (s.deftd || 0) * 6 + (s.fgm || 0) * 1.5;
  const w = g.score[0] === g.score[1] ? null : (g.score[0] > g.score[1] ? 0 : 1);
  let b = null;
  for (const ti of w == null ? [0, 1] : [w]) for (const p of g.teams[ti].players) { const s = g.ps[p.id]; if (s) { const v = sc(s); if (!b || v > b.v) b = { p, s, v, t: g.teams[ti] }; } }
  if (!b) return null;
  const s = b.s, bits = [];
  if (s.pa) bits.push(`${s.pc}/${s.pa}, ${s.py} pass yds, ${s.ptd || 0} TD`);
  if (s.ra) bits.push(`${s.ry} rush yds${s.rtd ? ', ' + s.rtd + ' TD' : ''}`);
  if (s.rec) bits.push(`${s.rec} rec, ${s.recy} yds${s.rectd ? ', ' + s.rectd + ' TD' : ''}`);
  if (s.sacks) bits.push(`${s.sacks} sack${s.sacks > 1 ? 's' : ''}`);
  if (s.ints) bits.push(`${s.ints} INT`);
  if (s.tk && !bits.length) bits.push(`${s.tk} tackles`);
  if (s.fgm && !bits.length) bits.push(`${s.fgm}/${s.fga} FG`);
  return { team: b.t, name: b.p.name, pos: b.p.pos, line: bits.join(' · ') };
}

// ---------------------------------------------------------------- the broadcast
// Design space is 1920x1080: scoreboard on top, the field (full width, 1200:533.3), the play-by-play strip below.
const DW = 1920, DH = 1080, SB_H = 128, FIELD_TOP = SB_H, FS = DW / FIELD_W, FIELD_PX = FIELD_H * FS, STRIP_TOP = FIELD_TOP + FIELD_PX;
const INTRO_MS = 3600, OUTRO_MS = 4400, FINAL_CARD_MS = 6000;

class Show {
  constructor(o, logos, share) { // share: another Show of the same game, to reuse its simulation
    this.o = o; this.logos = logos;
    const gopts = { playoff: !!o.playoff, rosters: o.rosters, out: o.out || [], venue: o.venue || undefined };
    this.full = share ? share.full : IFL.simulateGame(o.home, o.away, o.seed, gopts);
    this.stage = share ? share.stage : (o.stage || IFL.stageOf({ gid: o.gid, playoff: o.playoff }));
    this.tl = share ? share.tl : IFL.timeline(this.full.events, this.stage);
    this.N = this.full.events.length;
    const last = this.tl[this.N - 1];
    this.total = last.start + last.dur;
    this.game = new IFL.Game(o.home, o.away, Object.assign({ seed: o.seed }, gopts));
    this.H = this.game.teams[0]; this.A = this.game.teams[1];
    this.teams = [this.H, this.A];
    this.reset();
  }
  reset() {
    this.game = new IFL.Game(this.o.home, this.o.away, Object.assign({ seed: this.o.seed }, { playoff: !!this.o.playoff, rosters: this.o.rosters, out: this.o.out || [], venue: this.o.venue || undefined }));
    this.H = this.game.teams[0]; this.A = this.game.teams[1]; this.teams = [this.H, this.A];
    this.idx = 0; this.began = -1; this.snap = this.game.snapshot(); this.started = false;
    this.trail = []; this.lastPoss = null; this.lines = null; this.ps = null; this.names = null; this.airIdx = -1;
    this.ball = { x: 50, y: 26.65, h: 0, ang: 90 }; this.sit = ''; this.last = null;
    this.flag = null; this.flagShown = false;
    this.low = []; this.big = []; this.fd = []; this.overlay = null; this.drivesSeen = 0; this.finalAt = null; this.winnerIdx = null;
  }
  holdMs(i, min) { return Math.max(min, this.tl[i].post * 0.9); }
  // events start (begin) and finish (complete) in order; this mirrors what the site's player does at the same moments
  advance(t) {
    while (this.idx < this.N) {
      const sg = this.tl[this.idx], ev = this.full.events[this.idx];
      if (this.began !== this.idx && t >= sg.start) this.begin(ev);
      if (t >= sg.start + sg.pre + sg.act) { if (this.began !== this.idx) this.begin(ev); this.complete(ev, sg); continue; }
      break;
    }
  }
  begin(ev) {
    this.began = this.idx; this.flag = null; this.flagShown = false;
    if (this.overlay === 'half' && ev.kind !== 'period') this.overlay = null;
    const snap = ev.pre;
    if (ev.kind === 'period' || (ev.kind === 'info' && /coin toss/.test(ev.text))) this.trail = [];
    if (snap.phase === 'kickoff' || snap.phase === 'freekick') this.trail = [];
    if (this.lastPoss !== null && snap.phase === 'play' && snap.poss !== this.lastPoss) this.trail = [];
    this.lines = snap.phase === 'play' ? snap : null;
    this.sit = qLabel(ev.qtr) + ' ' + IFL.fmtClock(ev.clockStart) + (ev.preText ? ' · ' + ev.preText : '');
    this.ps = ev.path && ev.path.length > 1 ? pathSegs(ev.path) : null;
    const nm = ev.text.match(/[A-Z]. [A-Z][A-Za-z'-]+/g) || [];
    const pick = (ev.text.match(/INTERCEPTED by ([A-Z]. [A-Z][A-Za-z'-]+)/) || [])[1];
    const passFail = /incomplete|thrown away|spiked/.test(ev.text);
    this.names = { before: nm[0] || null, after: pick || (passFail ? null : nm[1] || null) };
    this.airIdx = this.ps ? this.ps.segs.findIndex(x => x.b.m === 'air' || x.b.m === 'kick') : -1;
    if (ev.kind === 'kickoff' || ev.kind === 'punt' || ev.kind === 'fg' || ev.kind === 'pat') this.names.before = null;
    if (this.ps) this.ball = { x: ev.path[0].x, y: ev.path[0].y, h: 0, ang: 0 };
  }
  complete(ev, sg) {
    const e = sg.start + sg.pre + sg.act, i = this.idx;
    this.game.step();
    this.started = true;
    const color = this.teams[ev.pre.poss].colors[0];
    if (this.ps) for (let k = 1; k < ev.path.length; k++) { const a = ev.path[k - 1], b = ev.path[k]; this.trail.push({ x1: X(a.x), y1: Y(a.y), x2: X(b.x), y2: Y(b.y), color, air: b.m === 'air' || b.m === 'kick' }); }
    if (ev.flag) this.flag = { f: ev.flag, t0: null };
    const post = ev.post; this.snap = post;
    this.lines = post.phase === 'play' ? post : null;
    if (this.ps) { const pos = this.pathPos(1); this.ball = { x: pos.x, y: pos.y, h: 0, ang: pos.ang }; }
    if (post.phase === 'play' || post.phase === 'pat' || post.phase === 'kickoff' || post.phase === 'freekick') {
      this.ball = post.phase === 'kickoff' || post.phase === 'freekick' ? { x: post.kickAbs, y: 26.65, h: 0, ang: 90 } : { x: post.ballAbs, y: post.ballY, h: 0, ang: 0 };
    }
    if (post.phase === 'play') this.lastPoss = post.poss;
    this.last = { text: ev.text, tags: ev.tags || [] };
    this.ps = null;
    // on-field graphics (same rules as the site)
    const scoreLine = `${this.A.abbr} ${post.score[1]} – ${this.H.abbr} ${post.score[0]}`;
    if (ev.banner === 'FINAL') { this.finalAt = e; this.winnerIdx = post.score[0] === post.score[1] ? -1 : (post.score[0] > post.score[1] ? 0 : 1); }
    if (ev.banner && ev.banner !== 'FINAL' && ev.banner !== 'HALFTIME') {
      if (BIG.includes(ev.banner)) {
        const t = ev.scoring != null ? this.teams[ev.scoring] : (ev.banner === 'OVERTIME' ? null : this.teams[post.poss]);
        const fill = ev.scoring != null && /TOUCHDOWN|TD|PICK SIX|SAFETY/.test(ev.banner);
        const sub = ev.scoring != null ? `${t.full} · ${scoreLine}` : t ? `${t.full} ball` : 'Both teams get the ball';
        this.big.push({ from: e, until: e + this.holdMs(i, 1400), t1: ev.banner, t2: sub, team: t, fill });
      } else {
        let t1 = ev.banner, t2 = '', cls = '', team = this.teams[ev.pre.poss];
        if (ev.banner === 'FLAG') { cls = 'flag'; t1 = 'Flag'; const ft = ev.flag && ev.flag.team != null ? this.teams[ev.flag.team] : null; t2 = (ev.flag && ev.flag.name ? ev.flag.name : 'Penalty') + (ft ? ' · ' + ft.abbr : ''); team = ft || team; }
        else if (ev.banner === 'INJURY' && ev.injury) { t1 = 'Injury'; team = this.teams.find(x => x.id === ev.injury.team) || team; t2 = `${ev.injury.pos} ${ev.injury.short} · ${ev.injury.part}`; }
        else if (ev.scoring != null) { team = this.teams[ev.scoring]; t2 = scoreLine; }
        else if (ev.banner === 'TWO-MINUTE WARNING') t2 = scoreLine;
        else if (ev.banner === 'KICKOFF') { t2 = ev.text.split('.')[0]; team = null; }
        else t2 = team ? team.full : '';
        this.low.push({ from: e, until: e + this.holdMs(i, 1300), t1, t2, team, cls });
      }
    } else if (!ev.banner) {
      const a = ev.pre, b = ev.post;
      if (a.phase === 'play' && b.phase === 'play' && a.poss === b.poss && b.down === 1 && b.ball !== a.ball && a.qtr === b.qtr && !(ev.kind === 'kickoff' || ev.kind === 'punt')) this.fd.push({ from: e, until: e + 1400, team: this.teams[b.poss] });
    }
    const done = this.game.drives.filter(d => d.result);
    if (done.length > this.drivesSeen) {
      const d = done[done.length - 1];
      if (!/End of/.test(d.result || '')) {
        const t = this.teams[d.team], delay = ev.banner && BIG.includes(ev.banner) ? this.holdMs(i, 1400) * 0.55 : 0;
        this.low.push({ from: e + delay, until: e + delay + this.holdMs(i, 1800), t1: t.abbr + ' Drive', t2: `${d.plays} play${d.plays === 1 ? '' : 's'}, ${d.yds} yd${Math.abs(d.yds) === 1 ? '' : 's'}, ${IFL.fmtClock(d.top)} · ${d.result}`, team: t, cls: '' });
      }
    }
    this.drivesSeen = done.length;
    if (ev.kind === 'period' && ev.banner === 'HALFTIME') this.overlay = 'half';
    this.idx++;
  }
  pathPos(p) {
    const ps = this.ps, t = clamp01(p) * ps.total;
    let sg = ps.segs[ps.segs.length - 1], lt = 1;
    for (const g of ps.segs) { if (t <= g.t0 + g.dur) { sg = g; lt = (t - g.t0) / g.dur; break; } }
    lt = clamp01(lt);
    const x = sg.a.x + (sg.b.x - sg.a.x) * lt, y = sg.a.y + (sg.b.y - sg.a.y) * lt;
    const air = sg.b.m === 'air' || sg.b.m === 'kick', h = air ? (sg.b.h || 2) * 4 * lt * (1 - lt) : 0;
    return { x, y, h, ang: Math.atan2(sg.b.y - sg.a.y, sg.b.x - sg.a.x) * 180 / Math.PI, seg: sg, lt, air };
  }
}

// ---------------------------------------------------------------- change detection
// Wraps a 2D context and folds every drawing call and every state change (colours, fonts, positions, images...) into a hash.
// Two frames drawn with the same commands have the same pixels, so a frame whose hash equals the previous one's can be skipped
// and the previous frame simply stays on screen longer. This is exact: nothing is compared by looking at pixels.
function recordingContext(ctx) {
  let h1 = 0, h2 = 0, grads = 0;
  const ids = new WeakMap(), real = new WeakMap(), names = new Map(), cache = new Map();
  let nextId = 1;
  const reset = () => { h1 = 0x811c9dc5 | 0; h2 = 0x1b873593 | 0; grads = 0; };
  const mixN = n => { h1 = Math.imul(h1 ^ n, 16777619); h2 = (Math.imul(h2 ^ (n + 0x9e3779b9 | 0), 0x85ebca6b) ^ (h2 >>> 15)) | 0; };
  const nameId = k => { let i = names.get(k); if (i == null) names.set(k, i = names.size + 1); return i; };
  function mix(v) {
    switch (typeof v) {
      case 'number': mixN((v * 4096) | 0); return;
      case 'string': mixN(v.length); for (let i = 0; i < v.length; i++) mixN(v.charCodeAt(i)); return;
      case 'boolean': mixN(v ? 1 : 2); return;
      case 'undefined': mixN(3); return;
      case 'object': {
        if (v === null) { mixN(4); return; }
        if (Array.isArray(v)) { mixN(5000 + v.length); for (let i = 0; i < v.length; i++) mix(v[i]); return; }
        if (typeof Path2D !== 'undefined' && v instanceof Path2D) { mixN(777); return; } // only ever built from constant shapes
        let id = ids.get(v); if (id == null) ids.set(v, id = nextId++);
        mixN(id); return;
      }
      default: mixN(9);
    }
  }
  const unwrap = v => (v && typeof v === 'object' && real.has(v) ? real.get(v) : v);
  const proxy = new Proxy(ctx, {
    get(t, k) {
      const v = t[k];
      if (typeof v !== 'function') return v;
      let w = cache.get(k);
      if (!w) {
        const id = nameId(k);
        if (k === 'measureText') w = text => t.measureText(text); // reading a width changes nothing
        else if (k === 'createLinearGradient' || k === 'createRadialGradient') {
          w = (...a) => {
            mixN(id); for (let i = 0; i < a.length; i++) mix(a[i]);
            const g = t[k](...a), seq = 100000 + grads++;
            const wrap = { addColorStop(o, c) { mixN(7777); mix(o); mix(c); g.addColorStop(o, c); } };
            real.set(wrap, g); ids.set(wrap, seq);
            return wrap;
          };
        } else w = (...a) => { mixN(id); for (let i = 0; i < a.length; i++) { const x = a[i]; mix(x); } return t[k](...a.map(unwrap)); };
        cache.set(k, w);
      }
      return w;
    },
    set(t, k, val) {
      mixN(nameId(k) + 5000); // a gradient's id is its creation order in the frame, so it repeats from frame to frame
      if (val && typeof val === 'object' && real.has(val)) mixN(ids.get(val)); else mix(val);
      t[k] = unwrap(val); return true;
    },
  });
  return { ctx: proxy, reset, sig: () => (h1 >>> 0) * 2097152 + ((h2 >>> 0) >>> 11) };
}

// ---------------------------------------------------------------- the painter
class Painter {
  constructor(canvas, show, W, H, opts) {
    this.cv = canvas; this.c = canvas.getContext('2d', { alpha: false });
    this.rec = opts && opts.detectChanges ? recordingContext(this.c) : null; if (this.rec) this.c = this.rec.ctx;
    this.show = show; this.W = W; this.H = H; this.S = W / DW;
    this.logos = show.logos;
    this.buildField();
  }
  logo(t) { return this.logos[t.id] || null; }
  crest(c, t, x, y, size) { // team logo, or a colour badge with the abbreviation
    const img = this.logo(t);
    if (img) { const [iw, ih] = dims(img), k = Math.min(size / iw, size / ih), w = iw * k, h = ih * k; c.drawImage(img, x + (size - w) / 2, y + (size - h) / 2, w, h); return; }
    rr(c, x, y, size, size, size * 0.1); c.fillStyle = t.colors[0]; c.fill();
    c.fillStyle = t.colors[1]; c.fillRect(x, y + size - Math.max(2, size / 12), size, Math.max(2, size / 12));
    c.fillStyle = ink(t.colors[0]); setFont(c, '', 800, size * 0.4, BARLOW); c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(t.abbr, x + size / 2, y + size / 2 - size * 0.03);
  }
  // the grass, end zones, lines and numbers never change, so they are drawn once
  buildField() {
    const S = this.S, cv = document.createElement('canvas');
    cv.width = Math.round(DW * S); cv.height = Math.ceil(FIELD_PX * S);
    const c = cv.getContext('2d'), k = FS * S; c.scale(k, k);
    const { H, A } = this.show;
    for (let i = 0; i < 20; i++) { c.fillStyle = i % 2 ? '#28632c' : '#2c6c31'; c.fillRect(X(i * 5), 0, 50, FIELD_H); }
    const ez = (x, t, rot) => {
      c.fillStyle = t.colors[0]; c.fillRect(x, 0, 100, FIELD_H);
      c.globalAlpha = 0.9; c.fillStyle = t.colors[1]; c.fillRect(rot < 0 ? x + 88 : x, 0, 12, FIELD_H); c.globalAlpha = 1;
      const img = this.logo(t), avail = img ? 300 : 480, cx = rot < 0 ? x + 44 : x + 56;
      c.save(); c.translate(cx, 266.6); c.rotate(rot * Math.PI / 180); c.globalAlpha = 0.95;
      setFont(c, '', 800, 62, BARLOW); spacing(c, 6); c.textAlign = 'center'; c.textBaseline = 'middle';
      const label = t.name.toUpperCase(), w = c.measureText(label).width; if (w > avail) c.scale(avail / w, 1);
      c.fillStyle = ink(t.colors[0]); c.fillText(label, 0, 0); spacing(c, 0); c.restore();
      if (img) for (const cy of [62, 471]) { c.save(); c.translate(cx, cy); c.rotate(rot * Math.PI / 180); const [iw, ih] = dims(img), kk = Math.min(72 / iw, 72 / ih); c.drawImage(img, -iw * kk / 2, -ih * kk / 2, iw * kk, ih * kk); c.restore(); }
    };
    ez(0, H, -90); ez(1100, A, 90);
    c.strokeStyle = 'rgba(255,255,255,.9)'; c.lineCap = 'butt';
    for (let yd = 0; yd <= 100; yd += 5) { c.lineWidth = (yd === 0 || yd === 100) ? 4 : 2; c.beginPath(); c.moveTo(X(yd), 0); c.lineTo(X(yd), FIELD_H); c.stroke(); }
    c.lineWidth = 4; c.strokeRect(1, 1, 1198, 531.3);
    c.lineWidth = 1.6;
    for (let yd = 1; yd < 100; yd++) { if (yd % 5 === 0) continue; for (const hy of [Y(0.6), Y(23.58), Y(29.75 - 0.7), Y(53.3 - 1.3)]) { c.beginPath(); c.moveTo(X(yd), hy); c.lineTo(X(yd), hy + 7); c.stroke(); } }
    c.fillStyle = 'rgba(255,255,255,.9)'; setFont(c, '', 700, 44, BARLOW); c.textAlign = 'center'; c.textBaseline = 'middle';
    for (let yd = 10; yd <= 90; yd += 10) {
      const n = String(yd <= 50 ? yd : 100 - yd);
      c.fillText(n, X(yd), Y(12) - 10);
      c.save(); c.translate(X(yd), Y(53.3 - 12) + 10); c.rotate(Math.PI); c.fillText(n, 0, 0); c.restore();
    }
    const home = this.logo(H);
    if (home) {
      c.beginPath(); c.arc(X(50), Y(26.65), 74, 0, Math.PI * 2); c.fillStyle = 'rgba(255,255,255,.9)'; c.fill(); c.lineWidth = 5; c.strokeStyle = H.colors[0]; c.stroke();
      const [iw, ih] = dims(home), kk = Math.min(116 / iw, 116 / ih); c.drawImage(home, X(50) - iw * kk / 2, Y(26.65) - ih * kk / 2, iw * kk, ih * kk);
    } else {
      c.save(); c.translate(X(50) - 34, Y(26.65) - 40); c.scale(2, 2); c.globalAlpha = 0.88;
      c.fillStyle = '#fff'; c.fill(new Path2D('M17 1 L32 6 V19 C32 29 25 35 17 39 C9 35 2 29 2 19 V6 Z'));
      c.fillStyle = H.colors[0]; c.fill(new Path2D('M17 4 L29 8 V19 C29 27.5 23.5 32.5 17 35.8 C10.5 32.5 5 27.5 5 19 V8 Z'));
      c.fillStyle = H.colors[1]; c.fill(new Path2D('M17 4 L29 8 V15 H5 V8 Z'));
      c.fillStyle = ink(H.colors[0]); setFont(c, '', 800, 11.5, BARLOW); c.textAlign = 'center'; c.textBaseline = 'alphabetic'; c.fillText('IFL', 17, 27.5); c.restore();
    }
    this.fieldLayer = cv;
  }

  signature() { return this.rec ? this.rec.sig() : null; } // equal for two frames drawn identically
  // ---- one frame at game time t (ms; negative = intro)
  frame(t) {
    const c = this.c, show = this.show, S = this.S;
    if (this.rec) this.rec.reset();
    c.setTransform(S, 0, 0, S, 0, 0); c.globalAlpha = 1; c.fillStyle = '#08080a'; c.fillRect(0, 0, DW, DH);
    if (t < 0) { this.drawSplash(c, 'intro', (t + INTRO_MS) / INTRO_MS); return; }
    show.advance(t);
    this.drawField(c, t);
    this.drawGraphics(c, t);
    this.drawBoard(c, t);
    this.drawStrip(c);
    if (show.overlay === 'half') this.drawCard(c, 'half', 1);
    if (show.finalAt != null) {
      const k = t - show.finalAt;
      if (k < OUTRO_MS) this.drawSplash(c, 'outro', k / OUTRO_MS); else this.drawCard(c, 'final', clamp01((k - OUTRO_MS) / 300));
    }
  }
  drawField(c, t) {
    const show = this.show, S = this.S;
    c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(this.fieldLayer, 0, Math.round(FIELD_TOP * S));
    c.setTransform(S * FS, 0, 0, S * FS, 0, FIELD_TOP * S);
    const snap = show.lines;
    if (snap && snap.phase === 'play' && !snap.over) {
      if (snap.ball >= 80) { c.globalAlpha = 0.09; c.fillStyle = '#ff2d2d'; c.fillRect(snap.attackRight ? X(80) : X(0), 0, 200, FIELD_H); c.globalAlpha = 1; }
    }
    for (const s of show.trail) {
      c.beginPath(); c.moveTo(s.x1, s.y1); c.lineTo(s.x2, s.y2); c.strokeStyle = s.color; c.lineWidth = s.air ? 2.5 : 4; c.lineCap = 'round'; c.globalAlpha = 0.8; c.setLineDash(s.air ? [7, 6] : []); c.stroke();
    }
    c.setLineDash([]); c.globalAlpha = 1; c.lineCap = 'butt';
    if (snap && snap.phase === 'play' && !snap.over) {
      const goal = snap.ball + snap.togo >= 100, xa = X(snap.ballAbs), xb = X(snap.fdAbs);
      c.globalAlpha = 0.9; c.fillStyle = '#2f7bff'; c.fillRect(xa - 2, 0, 4, FIELD_H);
      if (!goal) { c.globalAlpha = 0.95; c.fillStyle = '#ffd400'; c.fillRect(xb - 2, 0, 4, FIELD_H); }
      c.globalAlpha = 1;
      c.beginPath(); c.moveTo(xa, 9); c.lineTo(goal ? xa : xb, 9); c.strokeStyle = '#ff8a00'; c.lineWidth = 2; c.setLineDash([4, 3]); c.stroke(); c.setLineDash([]);
      const stick = x => { rr(c, x - 2.5, 1, 5, 18, 1.5); c.fillStyle = '#ff8a00'; c.fill(); c.strokeStyle = '#000'; c.lineWidth = 0.8; c.stroke(); };
      stick(xa); if (!goal) stick(xb);
      rr(c, xa - 11, 23, 22, 20, 3); c.fillStyle = '#ff8a00'; c.fill(); c.strokeStyle = '#000'; c.lineWidth = 0.8; c.stroke();
      c.fillStyle = '#111'; setFont(c, '', 800, 16, BARLOW); c.textAlign = 'center'; c.textBaseline = 'alphabetic'; c.fillText(String(snap.down), xa, 22 + 15.5);
    }
    // penalty flag
    if (show.flag) {
      const f = show.flag.f, px = X(f.abs), py = Y(Math.max(3, Math.min(50, (f.y || 26.65) - 3)));
      let lift = 0, rot = 0;
      if (show.flag.t0 != null) { const p = easeOut((t - show.flag.t0) / 400); lift = (1 - p) * 60; rot = (1 - p) * -40; }
      c.save(); c.translate(px, py - lift); c.rotate(rot * Math.PI / 180);
      c.beginPath(); c.moveTo(0, 0); c.lineTo(18, -6); c.lineTo(0, -12); c.closePath(); c.fillStyle = '#f5c400'; c.fill(); c.strokeStyle = '#8a6d00'; c.lineWidth = 1.2; c.stroke();
      c.beginPath(); c.moveTo(0, 0); c.lineTo(0, 10); c.lineWidth = 2; c.stroke(); c.restore();
    }
    // ball (and the name tag over the ball carrier)
    let b = show.ball, tag = null;
    if (show.began === show.idx && show.idx < show.N) {
      const sg = this.show.tl[show.idx], ev = show.full.events[show.idx], lt = t - sg.start;
      if (show.ps && lt >= sg.pre) {
        const p = sg.act ? clamp01((lt - sg.pre) / sg.act) : 1, pos = show.pathPos(p);
        b = { x: pos.x, y: pos.y, h: pos.h, ang: pos.ang };
        const idx = show.ps.segs.indexOf(pos.seg), inAir = pos.air, afterThrow = show.airIdx >= 0 && (idx > show.airIdx || (idx === show.airIdx && pos.lt >= 1));
        const name = inAir && pos.lt < 1 ? null : afterThrow ? show.names.after : show.names.before;
        if (name && p < 1) tag = { name, x: pos.x, y: pos.y };
      }
      if (ev.flag && !show.flagShown && sg.act && (lt - sg.pre) / sg.act > 0.35) { show.flagShown = true; show.flag = { f: ev.flag, t0: sg.start + sg.pre + sg.act * 0.35 }; }
      else if (ev.flag && !show.flagShown && !sg.act && lt >= sg.pre) { show.flagShown = true; show.flag = { f: ev.flag, t0: sg.start + sg.pre }; }
    }
    const px = X(b.x), py = Y(b.y), sc = 1 + b.h / 12;
    c.save(); c.globalAlpha = b.h > 0 ? Math.max(0.25, 1 - b.h / 30) : 1; c.beginPath(); c.ellipse(px, py, 9, 5, 0, 0, Math.PI * 2); c.fillStyle = 'rgba(0,0,0,.35)'; c.fill(); c.restore();
    c.save(); c.translate(px, py - b.h * 2.2); c.rotate((b.ang || 0) * Math.PI / 180); c.scale(sc, sc);
    c.beginPath(); c.ellipse(0, 0, 9, 5.6, 0, 0, Math.PI * 2); c.fillStyle = '#8b4a22'; c.fill(); c.strokeStyle = '#3d1d08'; c.lineWidth = 1.2; c.stroke();
    c.beginPath(); c.moveTo(-4, 0); c.lineTo(4, 0); c.strokeStyle = '#fff'; c.stroke(); c.restore();
    if (tag) {
      setFont(c, '', 800, 13, INTER); c.textAlign = 'center'; c.textBaseline = 'alphabetic';
      const w = c.measureText(tag.name).width + 14, ty = Math.max(4, Y(tag.y) - 42);
      rr(c, X(tag.x) - w / 2, ty, w, 22, 1.5); c.fillStyle = 'rgba(0,0,0,.78)'; c.fill(); c.fillStyle = '#fff'; c.fillText(tag.name, X(tag.x), ty + 15.5);
    }
    c.setTransform(S, 0, 0, S, 0, 0);
  }
  // lower-thirds and big cards: fade in over 0.22s and out over the last 0.22s
  slot(list, t) {
    let cur = null; for (const e of list) if (e.from <= t && (!cur || e.from >= cur.from)) cur = e;
    if (!cur || t >= cur.until) return null;
    return { e: cur, a: Math.min(clamp01((t - cur.from) / 220), clamp01((cur.until - t) / 220)), p: clamp01((t - cur.from) / 300) };
  }
  drawGraphics(c, t) {
    const show = this.show, fieldBottom = FIELD_TOP + FIELD_PX;
    const big = this.slot(show.big, t);
    if (big) {
      const e = big.e, team = e.team, fill = e.fill, h = 150, crestSize = team ? 104 : 0;
      setFont(c, 'italic', 800, 78, BARLOW); const w1 = c.measureText(e.t1.toUpperCase()).width;
      setFont(c, '', 700, 24, INTER); const w2 = c.measureText(e.t2).width;
      const w = 20 + (crestSize ? crestSize + 24 : 0) + Math.max(w1, w2) + 44, cx = DW / 2, cy = FIELD_TOP + FIELD_PX / 2, sc = 0.92 + 0.08 * easeOut(big.p);
      c.save(); c.globalAlpha = big.a; c.translate(cx, cy); c.scale(sc, sc); c.translate(-w / 2, -h / 2);
      c.shadowColor = 'rgba(0,0,0,.4)'; c.shadowBlur = 40; c.shadowOffsetY = 12;
      rr(c, 0, 0, w, h, 2); c.fillStyle = fill ? team.colors[0] : '#121213'; c.fill(); c.shadowColor = 'transparent';
      c.fillStyle = team ? (fill ? team.colors[1] : team.colors[0]) : '#f4f4f5'; c.fillRect(0, 0, 12, h);
      let x = 12 + 20; if (team) { this.crest(c, team, x, (h - crestSize) / 2, crestSize); x += crestSize + 24; }
      const txt = fill ? ink(team.colors[0]) : '#fff';
      c.textAlign = 'left'; c.textBaseline = 'alphabetic'; c.fillStyle = txt; setFont(c, 'italic', 800, 78, BARLOW); spacing(c, 0.5); c.fillText(e.t1.toUpperCase(), x, h / 2 + 22); spacing(c, 0);
      c.globalAlpha = big.a * 0.8; setFont(c, '', 700, 24, INTER); c.fillText(e.t2, x, h / 2 + 62); c.restore();
    }
    const lowCard = (s, side, border, crestTeam, t1, t2) => {
      const h = 76, cs = 52; setFont(c, 'italic', 800, 30, BARLOW); const w1 = c.measureText(t1.toUpperCase()).width; setFont(c, '', 600, 21, INTER); const w2 = c.measureText(t2).width;
      const w = 8 + 12 + (crestTeam ? cs + 14 : 6) + Math.max(w1, w2) + 28, rise = (1 - easeOut(s.p)) * 16;
      const x = side === 'left' ? 24 : DW - 24 - w, y = fieldBottom - 24 - h + rise;
      c.save(); c.globalAlpha = s.a; c.shadowColor = 'rgba(0,0,0,.3)'; c.shadowBlur = 20; c.shadowOffsetY = 6;
      rr(c, x, y, w, h, 2); c.fillStyle = '#121213'; c.fill(); c.shadowColor = 'transparent'; c.fillStyle = border; c.fillRect(x, y, 8, h);
      let tx = x + 8 + 12; if (crestTeam) { this.crest(c, crestTeam, tx, y + (h - cs) / 2, cs); tx += cs + 14; } else tx += 6;
      c.textAlign = 'left'; c.textBaseline = 'alphabetic'; c.fillStyle = '#fff'; setFont(c, 'italic', 800, 30, BARLOW); c.fillText(t1.toUpperCase(), tx, y + 35);
      c.globalAlpha = s.a * 0.8; setFont(c, '', 600, 21, INTER); c.fillText(t2, tx, y + 62); c.restore();
    };
    const low = this.slot(show.low, t);
    if (low) { const e = low.e; lowCard(low, 'left', e.cls === 'flag' ? '#f5c400' : (e.team ? e.team.colors[0] : '#f4f4f5'), e.team, e.t1, e.t2); }
    const fd = this.slot(show.fd, t);
    if (fd) lowCard(fd, 'right', '#ffd400', null, '1st Down', fd.e.team.abbr);
  }
  drawBoard(c, t) {
    const show = this.show, snap = show.snap, g = show.game, over = !!snap.over, pre = !show.started;
    c.fillStyle = '#111113'; c.fillRect(0, 0, DW, SB_H);
    c.fillStyle = '#18181b'; c.fillRect(720, 0, 480, SB_H);
    c.fillStyle = '#26262b'; c.fillRect(720, 0, 1, SB_H); c.fillRect(1200, 0, 1, SB_H); c.fillRect(0, SB_H - 1, DW, 1);
    const side = (team, i, away) => {
      const left = away, cs = 84, cx = left ? 28 : DW - 28 - cs, nameX = left ? 132 : DW - 132, align = left ? 'left' : 'right';
      const won = over && snap.score[i] > snap.score[1 - i], lost = over && snap.score[i] < snap.score[1 - i];
      this.crest(c, team, cx, (SB_H - cs) / 2, cs);
      c.textAlign = align; c.textBaseline = 'alphabetic';
      c.fillStyle = '#9c9ca5'; setFont(c, '', 700, 19, INTER); c.fillText(team.city, nameX, 46);
      c.fillStyle = '#f4f4f5'; setFont(c, '', 900, 42, INTER); spacing(c, -0.4); c.fillText(team.name, nameX, 86); spacing(c, 0);
      const nw = c.measureText(team.name).width;
      for (let k = 0; k < 3; k++) { c.fillStyle = k < snap.to[i] ? '#f5c400' : '#232327'; rr(c, left ? nameX + k * 28 : nameX - 22 - k * 28, 100, 22, 6, 2); c.fill(); }
      if (snap.poss === i && snap.phase === 'play' && !over) { const px = left ? nameX + nw + 26 : nameX - nw - 26; c.beginPath(); c.ellipse(px, 72, 12, 7.5, 0, 0, Math.PI * 2); c.fillStyle = '#8b4a22'; c.fill(); c.strokeStyle = '#5a2c10'; c.lineWidth = 1.5; c.stroke(); }
      setFont(c, '', 800, 104, BARLOW); c.fillStyle = lost ? '#9c9ca5' : '#f4f4f5'; c.textBaseline = 'alphabetic';
      const sx = left ? 656 : DW - 656; c.textAlign = left ? 'right' : 'left'; c.fillText(String(snap.score[i]), sx, 104);
      if (won) { setFont(c, '', 800, 34, INTER); c.fillStyle = '#f4f4f5'; c.textAlign = left ? 'left' : 'right'; c.fillText(left ? '◂' : '▸', left ? sx + 14 : sx - 14, 94); }
    };
    side(show.A, 1, true); side(show.H, 0, false);
    // centre: quarter, clock, down & distance
    let q, clock = snap.clock, dd = '', rz = false;
    if (over) { q = 'Final' + (snap.qtr >= 5 ? ' / OT' : ''); clock = 0; }
    else {
      q = pre ? 'Pregame' : (snap.phase === 'kickoff' && snap.qtr === 3 && snap.clock === 900 ? 'Halftime' : qLabel(snap.qtr) + (snap.qtr <= 4 ? ' Quarter' : ''));
      if (show.began === show.idx && show.idx < show.N) {
        const sg = show.tl[show.idx], ev = show.full.events[show.idx], lt = t - sg.start;
        if (ev.pre.qtr === ev.post.qtr) clock = lt < sg.pre ? lerp(ev.pre.clock, ev.snapClock, sg.pre ? lt / sg.pre : 1) : lerp(ev.snapClock, ev.post.clock, sg.act ? (lt - sg.pre) / sg.act : 1);
      }
      if (snap.phase === 'play') {
        const tm = show.teams[snap.poss], goal = snap.ball + snap.togo >= 100;
        const sp = snap.ball === 50 ? '50' : snap.ball < 50 ? tm.abbr + ' ' + snap.ball : show.teams[1 - snap.poss].abbr + ' ' + (100 - snap.ball);
        dd = `${['', '1st', '2nd', '3rd', '4th'][snap.down]} & ${goal ? 'Goal' : snap.togo} · ${sp}`; rz = snap.ball >= 80;
      } else if (snap.phase === 'pat') dd = 'Extra Point';
      else if (!pre && (snap.phase === 'kickoff' || snap.phase === 'freekick')) dd = 'Kickoff';
    }
    c.textAlign = 'center'; c.textBaseline = 'alphabetic';
    c.fillStyle = '#f4f4f5'; setFont(c, '', 900, 21, INTER); spacing(c, 0.5); c.fillText(q.toUpperCase(), 960, 34); spacing(c, 0);
    setFont(c, '', 800, 68, BARLOW); c.fillText(over ? '0:00' : (pre ? '15:00' : IFL.fmtClock(clock)), 960, 92);
    if (dd) { c.fillStyle = rz ? '#ff2a2a' : '#d4d4d8'; setFont(c, '', 800, 21, INTER); c.fillText(dd, 960, 118); }
  }
  drawStrip(c) {
    const show = this.show, top = STRIP_TOP, h = DH - top;
    c.fillStyle = '#111113'; c.fillRect(0, top, DW, h + 2); c.fillStyle = '#26262b'; c.fillRect(0, top, DW, 1);
    const last = show.last;
    c.textBaseline = 'middle'; c.textAlign = 'left'; c.fillStyle = '#9c9ca5'; setFont(c, '', 900, 17, INTER); spacing(c, 0.3);
    const sit = (show.sit || '').toUpperCase();
    const sitLines = wrap(c, sit, 300, 2), cy = top + h / 2;
    sitLines.forEach((l, i) => c.fillText(l, 30, cy + (i - (sitLines.length - 1) / 2) * 24)); spacing(c, 0);
    if (!last) return;
    let x = 380; setFont(c, '', 900, 15, INTER);
    const chips = last.tags.filter((tg, i, a) => CHIP_ORDER.includes(tg) && a.indexOf(tg) === i);
    for (const tg of chips) { const label = tg === 'TO' ? 'TURNOVER' : tg, w = c.measureText(label).width + 16, col = CHIP_COLORS[tg]; rr(c, x, cy - 13, w, 26, 2); c.fillStyle = col[0]; c.fill(); c.fillStyle = col[1]; c.textAlign = 'center'; c.fillText(label, x + w / 2, cy + 1); x += w + 8; }
    c.textAlign = 'left'; c.fillStyle = '#f4f4f5'; setFont(c, '', 600, 27, INTER);
    const lines = wrap(c, last.text, DW - 30 - x, 2);
    lines.forEach((l, i) => c.fillText(l, x, cy + (i - (lines.length - 1) / 2) * 34));
  }
  // diagonal team-versus-team splash for the intro, and the winner splash at the final whistle
  drawSplash(c, kind, p) {
    const show = this.show, A = show.A, H = show.H, o = show.o;
    const intro = kind === 'intro', bowl = show.stage === 'bowl', tie = show.winnerIdx === -1;
    const W = DW, Hh = DH;
    let a1, b1;
    if (intro) { const slide = p < 0.16 ? 1 - easeOut(p / 0.16) : p > 0.84 ? easeOut((p - 0.84) / 0.16) : 0; a1 = slide; b1 = slide; }
    else { const slide = p < 0.16 ? 1 - easeOut(p / 0.16) : p > 0.9 ? easeOut((p - 0.9) / 0.1) : 0; a1 = slide; b1 = slide; }
    const split = intro ? [0.64, 0.40] : [0.72, 0.48];
    const left = intro ? A : (show.winnerIdx === 1 ? A : H), right = intro ? H : (show.winnerIdx === 1 ? H : A);
    c.fillStyle = '#08080a'; c.fillRect(0, 0, W, Hh);
    const panel = (team, isLeft, off, dim) => {
      c.save(); c.translate(isLeft ? -off * W * 1.05 : off * W * 1.05, isLeft ? -off * Hh * 0.35 : off * Hh * 0.35);
      c.beginPath();
      if (isLeft) { c.moveTo(-4, -4); c.lineTo(W * split[0], -4); c.lineTo(W * split[1], Hh + 4); c.lineTo(-4, Hh + 4); } else { c.moveTo(W * split[0], -4); c.lineTo(W + 4, -4); c.lineTo(W + 4, Hh + 4); c.lineTo(W * split[1], Hh + 4); }
      c.closePath(); c.fillStyle = team.colors[0]; c.fill(); c.save(); c.clip();
      c.globalAlpha = 0.06; c.fillStyle = '#fff'; for (let x = -Hh; x < W + Hh; x += 26) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x + 4, 0); c.lineTo(x + 4 - Hh * 0.47, Hh); c.lineTo(x - Hh * 0.47, Hh); c.closePath(); c.fill(); } c.globalAlpha = 1;
      if (dim) { c.fillStyle = 'rgba(30,30,30,.6)'; c.fillRect(0, 0, W, Hh); } c.restore();
      const big = (!intro && !dim) ? 1.2 : 1, cs = 260 * big, dy = intro ? 0 : 40;
      const bx = isLeft ? W * 0.04 : W * 0.96 - cs;
      this.crest(c, team, bx, Hh / 2 - cs / 2 - dy, cs);
      const nx = isLeft ? bx + cs + 36 : bx - 36, maxW = isLeft ? W * (intro ? 0.47 : 0.62) - nx : nx - W * (intro ? 0.585 : 0.62);
      c.textAlign = isLeft ? 'left' : 'right'; c.textBaseline = 'alphabetic'; c.fillStyle = ink(team.colors[0]);
      c.globalAlpha = 0.85; setFont(c, '', 800, 34, INTER); spacing(c, 1); c.fillText(team.city.toUpperCase(), nx, Hh / 2 - 60 - dy); spacing(c, 0); c.globalAlpha = 1;
      let fs = 130 * (dim ? 0.7 : 1); setFont(c, 'italic', 800, fs, BARLOW); const nw = c.measureText(team.name.toUpperCase()).width; if (nw > maxW) { fs *= maxW / nw; setFont(c, 'italic', 800, fs, BARLOW); }
      c.fillText(team.name.toUpperCase(), nx, Hh / 2 + 50 - dy);
      c.restore();
    };
    panel(left, true, a1, !intro && !tie && false);
    panel(right, false, b1, !intro && !tie);
    // seam, VS / score and caption
    if (intro) {
      const sp = clamp01((p - 0.12) / 0.12), op = p > 0.82 ? 1 - clamp01((p - 0.82) / 0.1) : 1;
      c.save(); c.globalAlpha = op; c.strokeStyle = '#fff'; c.lineWidth = 6; c.shadowColor = 'rgba(255,255,255,.8)'; c.shadowBlur = 12; c.beginPath(); c.moveTo(W * split[0], 0); c.lineTo(W * split[0] + (W * split[1] - W * split[0]) * sp, Hh * sp); c.stroke(); c.restore();
      const vp = p < 0.16 ? 0 : p < 0.28 ? easeOut((p - 0.16) / 0.12) : p > 0.82 ? 1 - clamp01((p - 0.82) / 0.1) : 1;
      if (vp > 0) { c.save(); c.translate(W * 0.52, Hh / 2); c.scale(vp, vp); c.beginPath(); c.arc(0, 0, 90, 0, Math.PI * 2); c.fillStyle = bowl ? '#7a5a14' : '#121213'; c.fill(); c.lineWidth = 6; c.strokeStyle = '#fff'; c.stroke(); c.fillStyle = bowl ? '#f3d27a' : '#fff'; setFont(c, 'italic', 800, 84, BARLOW); c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('VS', 0, 4); c.restore(); }
    } else {
      const vp = p < 0.18 ? 0 : p < 0.3 ? easeOut((p - 0.18) / 0.12) : p > 0.9 ? 1 - clamp01((p - 0.9) / 0.1) : 1;
      if (vp > 0) {
        const sc = show.game.score, hi = Math.max(sc[0], sc[1]), lo = Math.min(sc[0], sc[1]);
        c.save(); c.translate(W * 0.5, 230); c.scale(vp, vp); rr(c, -150, -70, 300, 140, 3); c.fillStyle = bowl ? '#3d2c08' : '#121213'; c.fill(); c.lineWidth = 5; c.strokeStyle = bowl ? '#f3d27a' : '#fff'; c.stroke();
        c.fillStyle = bowl ? '#f3d27a' : '#fff'; c.textAlign = 'center'; c.textBaseline = 'middle'; setFont(c, '', 800, 96, BARLOW); c.fillText(`${hi}–${lo}`, 0, -8); setFont(c, '', 900, 20, INTER); spacing(c, 1); c.fillText(show.game.qtr >= 5 ? 'FINAL / OT' : 'FINAL', 0, 48); spacing(c, 0); c.restore();
      }
    }
    // caption pill
    let lab;
    if (intro) lab = bowl ? 'The IFL Bowl' : show.stage === 'semi' ? 'IFL Playoffs · Semifinal' : (o.caption || '');
    else lab = tie ? 'Final · Tie game' : bowl ? `${o.seasonLabel || ''} IFL Bowl Champions`.trim() : show.stage === 'semi' ? 'Advances to the IFL Bowl' : (o.caption || 'Final');
    const word = !intro ? (tie ? 'FINAL' : bowl ? 'CHAMPIONS' : 'WIN') : null;
    if (word) { const wp = clamp01((p - 0.18) / 0.14) * (p > 0.9 ? 1 - clamp01((p - 0.9) / 0.1) : 1); c.save(); c.globalAlpha = wp; c.textAlign = 'left'; c.textBaseline = 'alphabetic'; const g = c.createLinearGradient(0, Hh / 2 + 70, 0, Hh / 2 + 190); g.addColorStop(0, '#fff6d5'); g.addColorStop(0.45, '#f3d27a'); g.addColorStop(1, '#c99a2e'); c.fillStyle = g; setFont(c, 'italic', 800, 150, BARLOW); spacing(c, 2); c.shadowColor = 'rgba(0,0,0,.5)'; c.shadowBlur = 12; c.shadowOffsetY = 4; c.fillText(word, W * 0.04 + 260 * 1.2 + 36, Hh / 2 + 190 - 40); c.restore(); }
    if (lab) { const lp = intro ? (p < 0.2 ? 0 : p < 0.3 ? clamp01((p - 0.2) / 0.1) : p > 0.82 ? 1 - clamp01((p - 0.82) / 0.1) : 1) : clamp01((p - 0.2) / 0.12) * (p > 0.9 ? 1 - clamp01((p - 0.9) / 0.1) : 1); c.save(); c.globalAlpha = lp; setFont(c, '', 900, 30, INTER); spacing(c, 1.5); const w = c.measureText(lab.toUpperCase()).width + 70; rr(c, W / 2 - w / 2, Hh - 150, w, 62, 3); c.fillStyle = bowl ? '#3d2c08' : '#121213'; c.fill(); c.fillStyle = bowl ? '#f3d27a' : '#fff'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(lab.toUpperCase(), W / 2, Hh - 119); spacing(c, 0); c.restore(); }
  }
  // halftime and final summary card, centred on the field
  drawCard(c, kind, a) {
    const show = this.show, g = show.game, A = show.A, H = show.H, final = kind === 'final', bowl = show.stage === 'bowl', champ = final && bowl && g.score[0] !== g.score[1];
    const pog = final ? playerOfGame(g) : null, lead = leaders(g);
    const rows = (pog ? 1 : 0) + lead.length, w = 1240, h = 64 + 190 + (champ ? 110 : 0) + (rows ? 30 + rows * 52 : 0) + 20, x = (DW - w) / 2, y = Math.max(FIELD_TOP + 16, FIELD_TOP + FIELD_PX / 2 - h / 2);
    c.save(); c.globalAlpha = a;
    c.fillStyle = 'rgba(0,0,0,.55)'; c.fillRect(0, FIELD_TOP, DW, FIELD_PX);
    c.shadowColor = 'rgba(0,0,0,.45)'; c.shadowBlur = 50; c.shadowOffsetY = 16; rr(c, x, y, w, h, 3); c.fillStyle = '#111113'; c.fill(); c.shadowColor = 'transparent';
    c.fillStyle = champ ? '#5a420e' : '#121213'; c.fillRect(x, y, w, 64);
    c.fillStyle = champ ? '#f3d27a' : '#fff'; setFont(c, '', 900, 24, INTER); spacing(c, 1); c.textBaseline = 'middle'; c.textAlign = 'left';
    c.fillText(final ? 'FINAL' + (g.qtr >= 5 ? ' / OT' : '') : 'HALFTIME', x + 28, y + 33); c.textAlign = 'right'; c.fillText(String(show.o.caption || '').toUpperCase(), x + w - 28, y + 33); spacing(c, 0);
    let yy = y + 64;
    const team = (t, left) => { const cs = 120, cx = left ? x + 60 : x + w - 60 - cs; this.crest(c, t, cx, yy + 36, cs); c.fillStyle = '#f4f4f5'; c.textAlign = left ? 'left' : 'right'; setFont(c, '', 900, 36, INTER); c.textBaseline = 'alphabetic'; c.fillText(t.name, left ? cx + cs + 24 : cx - 24, yy + 100); c.fillStyle = '#9c9ca5'; setFont(c, '', 700, 22, INTER); c.fillText(t.city, left ? cx + cs + 24 : cx - 24, yy + 70); };
    team(A, true); team(H, false);
    c.fillStyle = '#f4f4f5'; c.textAlign = 'center'; c.textBaseline = 'alphabetic'; setFont(c, '', 800, 112, BARLOW); c.fillText(`${g.score[1]} – ${g.score[0]}`, x + w / 2, yy + 128);
    c.fillStyle = '#9c9ca5'; setFont(c, '', 900, 20, INTER); spacing(c, 1); c.fillText(final ? 'FINAL' : 'HALF', x + w / 2, yy + 160); spacing(c, 0);
    yy += 190;
    if (champ) { const ch = show.teams[g.score[0] > g.score[1] ? 0 : 1]; c.fillStyle = '#f3d27a'; setFont(c, 'italic', 800, 56, BARLOW); c.textAlign = 'center'; c.fillText(ch.full.toUpperCase(), x + w / 2, yy + 52); c.fillStyle = '#9c9ca5'; setFont(c, '', 800, 20, INTER); spacing(c, 1); c.fillText(`${show.o.seasonLabel || ''} IFL BOWL CHAMPIONS`.trim(), x + w / 2, yy + 86); spacing(c, 0); yy += 110; }
    if (rows) {
      c.fillStyle = '#26262b'; c.fillRect(x + 28, yy, w - 56, 1); yy += 18;
      const line = (label, t, name, detail) => { c.textAlign = 'left'; c.textBaseline = 'middle'; c.fillStyle = '#9c9ca5'; setFont(c, '', 900, 18, INTER); spacing(c, 0.8); c.fillText(label.toUpperCase(), x + 40, yy + 26); spacing(c, 0); this.crest(c, t, x + 318, yy + 9, 34); c.fillStyle = '#f4f4f5'; setFont(c, '', 800, 26, INTER); c.fillText(name, x + 366, yy + 26); const nw = c.measureText(name).width; c.fillStyle = '#9c9ca5'; setFont(c, '', 600, 24, INTER); c.fillText(detail, x + 366 + nw + 20, yy + 26); yy += 52; };
      if (pog) line('Player of the game', pog.team, pog.name + ' · ' + pog.pos, pog.line);
      for (const [label, t, name, detail] of lead) line(label, t, name, detail);
    }
    c.restore();
  }
}

// ---------------------------------------------------------------- loading
function nextTick() { return new Promise(res => { const ch = new MessageChannel(); ch.port1.onmessage = () => { ch.port1.close(); res(); }; ch.port2.postMessage(0); }); } // not slowed down in background tabs
async function loadFonts() { try { await Promise.all(FONTS_NEEDED.map(f => Promise.race([document.fonts.load(f), new Promise(r => setTimeout(r, 4000))]))); } catch (e) {} }
async function loadLogos(urls, teams) {
  const out = {};
  await Promise.all(teams.map(async t => {
    const u = urls && urls[t.id]; if (!u) return;
    const img = new Image(); img.src = u.replace(/([?&])w=\d+/, '$1w=384');
    try { await img.decode(); out[t.id] = img; } catch (e) {}
  }));
  return out;
}
const dur = show => (INTRO_MS + show.total + OUTRO_MS + FINAL_CARD_MS) / 1000;
function estimate(o, preset) { // rough numbers for the dialog before anything is rendered
  const sg = IFL.simulateGame(o.home, o.away, o.seed, { playoff: !!o.playoff, rosters: o.rosters, out: o.out || [], venue: o.venue || undefined });
  const stage = o.stage || IFL.stageOf({ gid: o.gid, playoff: o.playoff }), tl = IFL.timeline(sg.events, stage), last = tl[tl.length - 1];
  const seconds = (INTRO_MS + last.start + last.dur + OUTRO_MS + FINAL_CARD_MS) / 1000;
  return { seconds, frames: Math.round(seconds * preset.fps), bytes: seconds * preset.mbps * 1e6 / 8 * 0.8 };
}

/* exportVideo(options)
 *   home, away, seed, playoff, out, venue, rosters, stage ('reg' | 'semi' | 'bowl')   the game, as the site's player gets it
 *   logos        { TEAMID: url }          caption / seasonLabel   small texts on the cards
 *   preset       one of PRESETS (or an object with width, height, fps, mbps)
 *   onProgress   ({ frame, frames, seconds, rendered, fps, eta, bytes })
 *   signal       an AbortSignal to cancel
 *   maxSeconds   only render the first N seconds (for tests)
 *   constantFrameRate   true = encode every frame (the default skips frames that are identical to the one before and holds
 *                       the previous frame instead: same picture, a variable frame rate, much faster)
 *   lanes        how many encoders work on different parts of the game at once (default: from the CPU count)
 * Resolves with { blob, info: { width, height, fps, codec, seconds, bytes, lanes, encodedFrames } }.
 *
 * How it goes fast: the encoder is the slow part, not the drawing. The game is cut into 4-second pieces, each starting on a
 * keyframe, and several encoders work on different pieces at the same time; the pieces are joined in order. Frames that would
 * look exactly like the one before are not encoded at all. If the parallel run fails, it is repeated with one encoder, and then
 * in software. */
async function exportVideo(o) {
  if (!supported()) throw new Error('This browser cannot encode video. Use a current Chrome, Edge, Safari or Firefox, on https:// or localhost.');
  const p = o.preset || PRESETS.find(x => x.id === DEFAULT_PRESET), signal = o.signal;
  const codec = await findCodec(p);
  if (!codec) throw new Error('This computer cannot encode ' + p.label + '. Pick a lower quality.');
  await loadFonts();
  const home = IFL.getTeam(o.home), away = IFL.getTeam(o.away);
  const logos = await loadLogos(o.logos, [home, away]);
  const opts = Object.assign({}, o, { rosters: o.rosters || IFL.DEFAULT_ROSTERS });
  const base = new Show(opts, logos); // the simulation and timeline, shared by every lane
  const seconds = Math.min(o.maxSeconds || 1e9, dur(base)), frames = Math.max(1, Math.round(seconds * p.fps)), startT = -INTRO_MS, step = 1000 / p.fps;
  const gop = p.fps * 2, segFrames = gop * 2, nSeg = Math.ceil(frames / segFrames);
  const refine = o.refineEvery > 0 ? o.refineEvery : 30; // a picture that stays still is encoded again every 0.5 s: the encoder sharpens it a little each time, as it would over repeated frames (measured: same quality as encoding every frame)
  const cfr = !!o.constantFrameRate, hc = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
  let lanes = o.lanes || (hc >= 8 ? 4 : hc >= 4 ? 3 : 2);
  if (p.width >= 3840 && !o.lanes) lanes = Math.min(lanes, 3); // 4K canvases are big
  lanes = Math.max(1, Math.min(lanes, nSeg));
  const aborted = () => signal && signal.aborted;
  const sameBytes = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };

  const pass = async (config, nLanes) => {
    const mux = new Mp4Writer({ kind: codec.kind, level: codec.level, width: p.width, height: p.height, fps: p.fps, samplesPerChunk: p.fps >> 1 });
    const segs = Array.from({ length: nSeg }, () => ({ chunks: [], submitted: 0, got: 0, closed: false }));
    let failure = null, nextSeg = 0, nextFlush = 0, framesDone = 0, encodedFrames = 0, bytesOut = 0, desc = null, lastReport = 0;
    const t0 = performance.now(), fail = e => { failure = failure || e; };
    const flushReady = () => { // hand finished pieces to the muxer, in order
      while (nextFlush < nSeg) { const sg = segs[nextFlush]; if (!(sg.closed && sg.got >= sg.submitted)) break; for (const c of sg.chunks) mux.addRaw(c); sg.chunks = null; nextFlush++; }
    };
    const report = force => {
      const now = performance.now(); if (!force && now - lastReport < 120) return; lastReport = now;
      const el = (now - t0) / 1000, rate = framesDone / Math.max(0.001, el);
      if (o.onProgress) o.onProgress({ frame: framesDone, frames, seconds, rendered: framesDone / p.fps, fps: rate, eta: (frames - framesDone) / Math.max(0.1, rate), bytes: bytesOut, lanes: nLanes, encodedFrames });
    };
    const lane = async () => {
      const encoder = new VideoEncoder({
        output: (chunk, meta) => {
          try {
            const d = new Uint8Array(chunk.byteLength); chunk.copyTo(d);
            if (meta && meta.decoderConfig && meta.decoderConfig.description) {
              const dd = new Uint8Array(meta.decoderConfig.description.buffer ? new Uint8Array(meta.decoderConfig.description.buffer, meta.decoderConfig.description.byteOffset, meta.decoderConfig.description.byteLength) : new Uint8Array(meta.decoderConfig.description));
              if (!desc) { desc = dd; mux.setDescription(dd); } else if (!sameBytes(desc, dd)) throw new Error('The encoders did not agree on their setup, so the pieces cannot be joined.');
            }
            const sg = segs[Math.floor(Math.round(chunk.timestamp * p.fps / 1e6) / segFrames)];
            sg.chunks.push({ data: d, key: chunk.type === 'key', ts: chunk.timestamp }); sg.got++; bytesOut += d.length;
            flushReady();
          } catch (e) { fail(e); }
        },
        error: fail,
      });
      encoder.configure(config);
      const canvas = document.createElement('canvas'); canvas.width = p.width; canvas.height = p.height;
      const show = new Show(opts, logos, base), painter = new Painter(canvas, show, p.width, p.height, { detectChanges: !cfr });
      try {
        for (;;) {
          const s = nextSeg++; if (s >= nSeg) break;
          const k0 = s * segFrames, k1 = Math.min(frames, k0 + segFrames), sg = segs[s];
          show.reset(); let last = null, held = 0;
          for (let k = k0; k < k1; k++) {
            if (aborted()) throw new DOMException('Cancelled', 'AbortError');
            if (failure) throw failure;
            painter.frame(startT + k * step);
            const sig = cfr ? null : painter.signature(), key = k % gop === 0;
            if (cfr || key || k === frames - 1 || sig !== last || held >= refine) { // every frame that differs from the one before, plus a keyframe every 2 s and the last frame
              const frame = new VideoFrame(canvas, { timestamp: Math.round(k * 1e6 / p.fps), duration: Math.round(1e6 / p.fps) });
              try { encoder.encode(frame, { keyFrame: key }); } finally { frame.close(); }
              sg.submitted++; encodedFrames++; last = sig; held = 0;
              while (encoder.encodeQueueSize > 6 && !failure && !aborted()) await new Promise(r => { encoder.addEventListener('dequeue', r, { once: true }); setTimeout(r, 50); });
            }
            else held++;
            framesDone++;
            if (k % 16 === 15) { report(false); await nextTick(); }
          }
          sg.closed = true; flushReady();
        }
        await encoder.flush();
      } finally { try { encoder.close(); } catch (e) {} }
    };
    const results = await Promise.allSettled(Array.from({ length: nLanes }, () => lane()));
    const bad = results.find(r => r.status === 'rejected');
    if (bad) { const e = bad.reason; if (e && e.name === 'AbortError') throw e; throw failure || e; }
    if (failure) throw failure;
    flushReady();
    if (nextFlush < nSeg) throw new Error('The encoder did not return every frame.');
    report(true);
    const r = mux.finish();
    return { blob: r.blob, info: { width: p.width, height: p.height, fps: p.fps, codec: codec.name, seconds: r.duration, bytes: r.blob.size, lanes: nLanes, encodedFrames, frames, constantFrameRate: cfr } };
  };
  const sw = Object.assign({}, codec.config, { hardwareAcceleration: 'prefer-software' });
  const attempts = [[codec.config, lanes]];
  if (lanes > 1) attempts.push([codec.config, 1]);
  if (codec.config.hardwareAcceleration !== 'prefer-software') attempts.push([sw, 1]);
  let lastErr = null;
  for (let i = 0; i < attempts.length; i++) {
    try { return await pass(attempts[i][0], attempts[i][1]); }
    catch (e) { // a hardware encoder can report support and still fail (too many sessions, odd frames): try again more cautiously
      if (e && e.name === 'AbortError') throw e;
      lastErr = e;
      if (o.onProgress) o.onProgress({ frame: 0, frames: 1, seconds, rendered: 0, fps: 0, eta: 0, bytes: 0, retry: true });
    }
  }
  throw lastErr;
}

// a single frame, for previews and tests
async function renderFrame(o, ms, preset) {
  await loadFonts();
  const home = IFL.getTeam(o.home), away = IFL.getTeam(o.away), p = preset || PRESETS[1];
  const show = new Show(Object.assign({}, o, { rosters: o.rosters || IFL.DEFAULT_ROSTERS }), await loadLogos(o.logos, [home, away]));
  const canvas = document.createElement('canvas'); canvas.width = p.width; canvas.height = p.height;
  const painter = new Painter(canvas, show, p.width, p.height);
  for (let t = 0; t < ms - 200; t += 100) show.advance(t); // run the show's clock up to this moment, as the real export does
  for (let t = Math.max(0, ms - 200); t < ms; t += 33) painter.frame(t);
  painter.frame(ms);
  return canvas;
}

root.IFLVideo = { supported, PRESETS, DEFAULT_PRESET, availablePresets, exportVideo, estimate, renderFrame, _internals: { Show, Painter, loadFonts, loadLogos, findCodec, Mp4Writer, INTRO_MS, dur } };
})(typeof window !== 'undefined' ? window : self);
