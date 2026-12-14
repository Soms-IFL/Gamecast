/* IFL Gamecast — saved replay videos (zero dependencies).
 * Videos are made in the browser (see public/video.js). An admin can save one on the server; from then on everybody gets
 * it as an instant download and the public API serves it (with Range support, so players can seek).
 * Files live in <data folder>/videos as S<season>-<GAME>.mp4 with a small .json next to each.
 */
'use strict';
const fs = require('fs');
const path = require('path');

module.exports = function createVideos(dir, opts) {
  opts = opts || {};
  const MAX = opts.maxBytes || 3 * 1024 * 1024 * 1024;
  fs.mkdirSync(dir, { recursive: true });

  const validKey = (season, gid) => /^\d{1,6}$/.test(String(season)) && /^[A-Za-z0-9_-]{1,16}$/.test(String(gid));
  const base = (season, gid) => path.join(dir, 'S' + (+season) + '-' + String(gid).toUpperCase());
  const num = (v, lo, hi) => { const n = +v; return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };

  // what is saved for a game, or null
  function info(season, gid) {
    if (!validKey(season, gid)) return null;
    const b = base(season, gid);
    let st, meta;
    try { st = fs.statSync(b + '.mp4'); meta = JSON.parse(fs.readFileSync(b + '.json', 'utf8')); } catch (e) { return null; }
    if (!st.isFile() || st.size !== meta.bytes) return null; // a half-written or replaced file does not count
    return Object.assign({}, meta, { season: +season, gid: String(gid).toUpperCase(), bytes: st.size, etag: 'W/"v-' + st.size.toString(36) + '-' + Math.round(st.mtimeMs).toString(36) + '"' });
  }
  function list() {
    let names = []; try { names = fs.readdirSync(dir); } catch (e) {}
    const out = [];
    for (const n of names) { const m = n.match(/^S(\d+)-([A-Z0-9_-]+)\.json$/); if (m) { const i = info(m[1], m[2]); if (i) out.push(i); } }
    return out.sort((a, b) => b.season - a.season || a.gid.localeCompare(b.gid, undefined, { numeric: true }));
  }
  function remove(season, gid) {
    if (!validKey(season, gid)) return false;
    const b = base(season, gid); let had = false;
    for (const ext of ['.mp4', '.json', '.mp4.part']) { try { fs.unlinkSync(b + ext); had = had || ext !== '.mp4.part'; } catch (e) {} }
    return had;
  }

  // Receive an uploaded MP4 (the request body). Resolves with the saved info, rejects with an Error that has .status.
  function receive(req, season, gid, q) {
    return new Promise((resolve, reject) => {
      const fail = (status, msg) => { const e = new Error(msg); e.status = status; reject(e); };
      if (!validKey(season, gid)) return fail(400, 'Bad season or game id.');
      const len = +req.headers['content-length'];
      if (!(len > 0)) return fail(411, 'The upload needs a Content-Length.');
      if (len > MAX) return fail(413, 'That video is larger than the ' + Math.round(MAX / 1048576) + ' MB limit (IFL_VIDEO_MAX_MB).');
      const b = base(season, gid), part = b + '.mp4.part';
      let got = 0, done = false; const head = [];
      const out = fs.createWriteStream(part);
      const abort = (status, msg) => { if (done) return; done = true; out.destroy(); fs.unlink(part, () => {}); fail(status, msg); };
      req.on('data', c => {
        got += c.length;
        if (got > len || got > MAX) return abort(413, 'The upload is larger than it said it would be.');
        if (head.length < 12) head.push(c.subarray(0, 12 - head.length));
        if (!out.write(c)) { req.pause(); out.once('drain', () => req.resume()); }
      });
      req.on('aborted', () => abort(499, 'The upload was interrupted.'));
      req.on('error', () => abort(499, 'The upload was interrupted.'));
      out.on('error', e => abort(500, 'Could not write the video: ' + e.message));
      req.on('end', () => {
        if (done) return;
        out.end(() => {
          if (done) return;
          if (got !== len) return abort(400, 'The upload was incomplete.');
          const h = Buffer.concat(head);
          if (h.length < 12 || h.toString('latin1', 4, 8) !== 'ftyp') return abort(400, 'That file is not an MP4 video.');
          done = true;
          const meta = {
            bytes: got, savedAt: Date.now(),
            width: num(q.get('w'), 16, 8192), height: num(q.get('h'), 16, 8192), fps: num(q.get('fps'), 1, 240), seconds: num(q.get('seconds'), 0, 86400),
            codec: String(q.get('codec') || '').replace(/[^\w .+-]/g, '').slice(0, 40) || null,
          };
          try { fs.writeFileSync(b + '.json', JSON.stringify(meta)); fs.renameSync(part, b + '.mp4'); }
          catch (e) { fs.unlink(part, () => {}); return fail(500, 'Could not save the video: ' + e.message); }
          resolve(info(season, gid));
        });
      });
    });
  }

  // Serve a saved video with Range support. Returns false when nothing is saved for that game.
  function serve(req, res, season, gid, o) {
    o = o || {};
    const v = info(season, gid); if (!v) return false;
    const file = base(season, gid) + '.mp4';
    const head = {
      'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'ETag': v.etag, 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': (o.download ? 'attachment' : 'inline') + '; filename="' + String(o.filename || 'IFL-S' + v.season + '-' + v.gid + '.mp4').replace(/[^\w.-]/g, '_') + '"',
      'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Disposition, ETag',
    };
    const inm = req.headers['if-none-match'];
    if (inm && inm.split(',').some(x => x.trim() === v.etag)) { res.writeHead(304, head); res.end(); return true; }
    return streamVideo(req, res, file, v.bytes, head);
  }

  // Saved game replays and static films both support seeking.
  function streamVideo(req, res, file, bytes, head) {
    head['Accept-Ranges'] = 'bytes';
    let start = 0, end = bytes - 1, code = 200;
    const rg = req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range).trim());
    if (rg && (rg[1] !== '' || rg[2] !== '')) {
      if (rg[1] === '') { start = Math.max(0, bytes - +rg[2]); } // the last N bytes
      else { start = +rg[1]; if (rg[2] !== '') end = Math.min(end, +rg[2]); }
      if (start > end || start >= bytes) { res.writeHead(416, Object.assign({ 'Content-Range': 'bytes */' + bytes }, head)); res.end(); return true; }
      code = 206; head['Content-Range'] = 'bytes ' + start + '-' + end + '/' + bytes;
    }
    head['Content-Length'] = end - start + 1;
    res.writeHead(code, head);
    if (req.method === 'HEAD') { res.end(); return true; }
    const rs = fs.createReadStream(file, { start, end });
    rs.on('error', () => res.destroy());
    res.on('close', () => rs.destroy());
    rs.pipe(res);
    return true;
  }

  return { info, list, remove, receive, serve, streamVideo, MAX };
};
