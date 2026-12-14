/* IFL Simulator — client. Talks to server.js when hosted; falls back to exhibition-only when opened as a file. */
(function () {
'use strict';
const T = IFL.TEAMS;
const $ = s => document.querySelector(s);
const el = (tag, attrs, html) => { const e = document.createElement(tag); if (attrs) for (const k in attrs) e.setAttribute(k, attrs[k]); if (html != null) e.innerHTML = html; return e; };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const lum = hex => { const n = parseInt(hex.slice(1), 16); const c = [n >> 16, (n >> 8) & 255, n & 255].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ink = hex => lum(hex) > 0.4 ? '#111' : '#fff';
const store = {
  get(k, sess) { try { return JSON.parse((sess ? sessionStorage : localStorage).getItem(k)); } catch (e) { return null; } },
  set(k, v, sess) { try { (sess ? sessionStorage : localStorage).setItem(k, JSON.stringify(v)); } catch (e) {} },
  del(k, sess) { try { (sess ? sessionStorage : localStorage).removeItem(k); } catch (e) {} },
};
const fmt = IFL.fmtClock;
const qLabel = q => q <= 4 ? ['', '1st', '2nd', '3rd', '4th'][q] : (q === 5 ? 'OT' : 'OT' + (q - 4));
const teamById = id => T.find(t => t.id === id);
// ---------------------------------------------------------------- logos & crests
// Logos come from public/logos (server lists them at /api/logos). Teams without one get a colour badge.
let LOGOS = {};
async function loadLogos() {
  if (window.IFL_BOOT && IFL_BOOT.logos) { LOGOS = IFL_BOOT.logos; return; } // written into the page by the server
  try { const r = await fetch('/api/logos', { cache: 'no-store' }); if (r.ok) { LOGOS = await r.json(); return; } } catch (e) {}
  // opened as a file (no server): probe a few likely names
  const probe = src => new Promise(res => { const i = new Image(); i.onload = () => res(src); i.onerror = () => res(null); i.src = src; });
  await Promise.all(T.map(async t => {
    const svg = await probe('logos/' + encodeURIComponent(t.full) + '.svg');
    if (svg) { LOGOS[t.id] = svg; return; }
    for (const n of [t.id, t.name.toLowerCase().replace(/ /g, '-'), t.city.toLowerCase().replace(/ /g, '-')]) { const ok = await probe('logos/' + n + '.png'); if (ok) { LOGOS[t.id] = ok; return; } }
  }));
}
// small inline mark: logo if present, else colour square
// Logos are served at three sizes; pick the smallest that stays sharp on a 2x screen (PNG only; other formats are sent as they are)
const logoSrc = (t, px) => { const u = LOGOS[t.id]; if (!u || !/\.png\?/i.test(u)) return u; return u.replace(/([?&])w=\d+/, '$1w=' + (px <= 48 ? 128 : px <= 110 ? 256 : 384)); };
const sw = (t, sz) => LOGOS[t.id] ? `<img class="lgi" src="${logoSrc(t, Math.max(18, sz || 0))}" alt="" decoding="async" style="width:${Math.max(18, sz || 0)}px;height:${Math.max(18, sz || 0)}px">` : `<span class="sw" style="background:${t.colors[0]}${sz ? `;width:${sz}px;height:${sz}px` : ''}"></span>`;
// team crest: logo if present, else rounded badge with the abbreviation
function crest(t, size) {
  size = size || 40;
  if (LOGOS[t.id]) return `<span class="crest img" style="width:${size}px;height:${size}px"><img src="${logoSrc(t, size)}" alt="${esc(t.full)}" decoding="async"></span>`;
  return `<span class="crest" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.36)}px;background:${t.colors[0]};color:${ink(t.colors[0])};box-shadow:inset 0 -${Math.max(2, Math.round(size / 12))}px 0 ${t.colors[1]}">${t.abbr}</span>`;
}
// regular-season record so far in the current season (aired games only)
// teams playing this season (expansion teams join when the next season starts)
function seasonDivisions() { const S = NET.state && NET.state.season; return IFL.divisionsFor(S && S.teams ? S.teams : (S ? IFL.ORIGINAL_TEAMS : IFL.TEAMS.map(t => t.id))); }
function divOfTeam(id) { return seasonDivisions().find(d => d.teams.includes(id)) || IFL.DIVISIONS.find(d => d.teams.includes(id)); }
function inSeason(id) { const S = NET.state && NET.state.season; return !S || !S.teams || S.teams.includes(id); }
function recordOf(id) {
  const r = { w: 0, l: 0, t: 0 };
  for (const g of seasonGames()) {
    if (!g.result || g.playoff || (g.home !== id && g.away !== id)) continue;
    const [h, a] = g.result.score, mine = g.home === id ? h : a, theirs = g.home === id ? a : h;
    if (mine > theirs) r.w++; else if (mine < theirs) r.l++; else r.t++;
  }
  return r;
}
const recStr = r => `${r.w}-${r.l}${r.t ? '-' + r.t : ''}`;
const raf = cb => { let fired = false; const f = () => { if (fired) return; fired = true; cb(); }; return { a: requestAnimationFrame(f), b: setTimeout(f, 50) }; };
const caf = id => { if (id) { cancelAnimationFrame(id.a); clearTimeout(id.b); } };
const lerp = (a, b, p) => a + (b - a) * Math.max(0, Math.min(1, p));

// time helpers
function fmtWhen(ms) {
  const d = new Date(ms), n = new Date(serverNow());
  const day0 = x => { const y = new Date(x); y.setHours(0, 0, 0, 0); return y.getTime(); };
  const dd = Math.round((day0(d) - day0(n)) / 86400000);
  const tm = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (dd === 0) return 'Today ' + tm;
  if (dd === 1) return 'Tomorrow ' + tm;
  if (dd === -1) return 'Yesterday ' + tm;
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + ', ' + tm;
}
function fmtIn(ms) {
  if (ms < 0) ms = 0;
  const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  if (h >= 24) { const d = Math.floor(h / 24); return d + 'd ' + (h % 24) + 'h'; }
  if (h) return h + 'h ' + String(m).padStart(2, '0') + 'm';
  return m + ':' + String(x).padStart(2, '0');
}

// where a game is played: "Boulder Dome, Miskauga" (+ "neutral site" when the home team isn't the host)
function venueText(v, home, short) {
  if (!v) return home.city;
  const where = v.name ? (short ? v.name : `${v.name}, ${v.town}`) : v.town;
  return where + (v.host !== home.id ? (short ? ' (neutral)' : ' · neutral site') : '');
}

// ---------------------------------------------------------------- server connection
const NET = { online: false, state: null, offset: 0, rev: 0, history: null };
function serverNow() { return Date.now() + NET.offset; }
async function poll() {
  try {
    // the first state request was already started in the page's <head> (see IFL_BOOT in server.js)
    const boot = window.IFL_BOOT && IFL_BOOT.state; if (boot) IFL_BOOT.state = null;
    let t0 = Date.now(), r = boot ? await boot : null, t1;
    if (r && r.ok) { t0 = IFL_BOOT.t0; t1 = r.t1 || Date.now(); }
    else { t0 = Date.now(); r = await fetch('/api/state' + (NET.rev ? '?rev=' + NET.rev : ''), { cache: 'no-store' }); }
    if (!r.ok) throw new Error('bad');
    const s = await r.json();
    if (!t1) t1 = Date.now();
    // the full state is shared between viewers, so the server clock arrives in a header (the tiny "unchanged" reply carries it in the body)
    NET.offset = (+r.headers.get('X-Server-Now') || s.now) + (t1 - t0) / 2 - t1;
    NET.online = true;
    if (!s.unchanged) { NET.state = s; NET.rev = s.rev; NET.history = null; onState(); }
  } catch (e) {
    if (!NET.online) { NET.online = false; onState(); }
  }
}
function curRosters() { return NET.state && NET.state.season && NET.state.season.rosters ? NET.state.season.rosters : IFL.DEFAULT_ROSTERS; }
const seasonCache = {};
async function seasonDetail(n) {
  if (NET.state && NET.state.season && NET.state.season.number === n) return NET.state.season;
  if (!seasonCache[n]) { const r = await fetch('/api/history/' + n, { cache: 'no-cache' }); seasonCache[n] = await r.json(); } // archived seasons never change: the browser keeps them and revalidates
  return seasonCache[n];
}
async function seasonRosters(n) { try { return (await seasonDetail(n)).rosters || IFL.DEFAULT_ROSTERS; } catch (e) { return IFL.DEFAULT_ROSTERS; } }
function seasonGames() { return NET.state && NET.state.season ? NET.state.season.games : []; }
function liveGame() { const n = serverNow(); return seasonGames().find(g => g.airStart != null && g.airStart <= n && n < g.airStart + g.dur) || null; }
function nextGame() { const n = serverNow(); return seasonGames().filter(g => g.airStart != null && g.airStart > n && !g.result).sort((a, b) => a.airStart - b.airStart)[0] || null; }
// What the broadcast has shown so far for a game on air: { score: [home, away], qtr, n, over }.
// Worked out from the game's own deterministic simulation and the broadcast clock, with the same rule the player uses
// (a play counts once it has finished airing), so the Home page, ticker and scoreboards never depend on whether the
// Gamecast player happens to have caught up yet.
const liveSims = new Map();
function liveState(g) {
  if (!g || g.airStart == null) return null;
  const key = (g.simVersion??1) + '|' + g.gid + '|' + g.seed + '|' + (g.out || []).join(',') + '|' + (g.venue ? g.venue.host + g.venue.town : '');
  let s = liveSims.get(key);
  if (!s) {
    const sim = IFL.simulateGame(g.home, g.away, g.seed, { simVersion:g.simVersion, playoff: !!g.playoff, rosters: curRosters(), out: g.out || [], venue: g.venue || undefined });
    s = { sim, tl: IFL.timeline(sim.events, IFL.stageOf(g)) };
    liveSims.set(key, s); if (liveSims.size > 6) liveSims.delete(liveSims.keys().next().value);
  }
  const el = serverNow() - g.airStart, tl = s.tl;
  let n = 0; while (n < tl.length && tl[n].start + tl[n].pre + tl[n].act <= el) n++;
  const ev = n ? s.sim.events[n - 1] : null;
  return { score: ev ? ev.post.score.slice() : [0, 0], qtr: ev ? ev.post.qtr : 1, n, over: n >= tl.length };
}
const liveQText = (ls, long) => !ls || !ls.n ? (long ? 'Kickoff' : '') : ls.over ? 'Final' : long ? (ls.qtr <= 4 ? qLabel(ls.qtr) + ' Quarter' : 'Overtime') : qLabel(ls.qtr);
// Keep every live score on the page current (hero, scoreboards): elements carry data-live="gid" data-side="0|1",
// or data-liveq="gid" (data-long for "3rd Quarter" instead of "3rd").
function patchLiveScores() {
  const els = document.querySelectorAll('[data-live],[data-liveq]'); if (!els.length) return;
  const memo = {}, games = seasonGames();
  const st = gid => (gid in memo ? memo[gid] : (memo[gid] = liveState(games.find(x => x.gid === gid))));
  els.forEach(e => {
    const ls = st(e.dataset.live || e.dataset.liveq); if (!ls) return;
    const v = e.dataset.live ? String(ls.score[+e.dataset.side]) : liveQText(ls, 'long' in e.dataset);
    if (e.textContent !== v) e.textContent = v;
  });
}
function lastFinished() { const n = serverNow(); return seasonGames().filter(g => g.airStart != null && g.airStart + g.dur <= n).sort((a, b) => b.airStart - a.airStart)[0] || null; }
function gameLabel(g) { return g.label ? g.label : 'Week ' + g.week; }

// ---------------------------------------------------------------- tabs
const tabs = Array.from(document.querySelectorAll('#tabs button'));
const requestedTab = () => tabs.find(b => b.dataset.v === location.hash.replace(/^#\/?/, ''))?.dataset.v;
tabs.forEach(b => b.onclick = () => showView(b.dataset.v));
window.addEventListener('hashchange', () => showView(requestedTab() || 'home'));
let view = 'game';
function showView(v, jumpToArchive = false) {
  view = v;
  if (location.protocol !== 'file:' && location.hash !== '#/'+v) history.replaceState(null, '', '#/'+v);
  document.querySelectorAll('#tabs button').forEach(x => x.classList.toggle('on', x.dataset.v === v));
  document.querySelectorAll('.view').forEach(x => x.classList.toggle('on', x.id === 'v-' + v));
  if (v === 'home') renderHome();
  if (v === 'season') renderSeason();
  if (v === 'history') renderHistory(jumpToArchive);
  if (v === 'timeline') renderTimeline();
  if (v === 'former') renderFormer();
  if (v === 'records') renderRecords();
  if (v === 'teams') renderTeams();
  if (v === 'map') renderMap();
  if (v === 'admin') renderAdmin();
  store.set('ifl-tab', v);
  if (NET.online) renderEvBanner();
  if (v !== 'game' && Theater.on) Theater.exit();
}

// ---------------------------------------------------------------- field drawing
const SVGNS = 'http://www.w3.org/2000/svg';
const field = $('#field');
const X = a => (a + 10) * 10;
const Y = y => y * 10;
const setA = (e, k, v) => { if (typeof v === 'string' && v.startsWith('var(')) e.style.setProperty(k, v); else e.setAttribute(k, v); };
function s(tag, attrs, parent) { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) setA(e, k, attrs[k]); (parent || field).appendChild(e); return e; }
let L = {};
function drawField(home, away) {
  field.innerHTML = '';
  const gr = s('g', {});
  for (let i = 0; i < 20; i++) s('rect', { x: X(i * 5), y: 0, width: 50, height: 533.3, fill: i % 2 ? 'var(--grass-b)' : 'var(--grass-a)' }, gr);
  L.rz = s('rect', { x: 0, y: 0, width: 200, height: 533.3, fill: '#ff2d2d', opacity: 0 }, gr); // red zone tint
  const ez = (x, t, rot) => {
    s('rect', { x, y: 0, width: 100, height: 533.3, fill: t.colors[0] }, gr);
    s('rect', { x: rot < 0 ? x + 88 : x, y: 0, width: 12, height: 533.3, fill: t.colors[1], opacity: .9 }, gr);
    // wordmark in the middle; logos (if any) get their own space near each sideline, never overlapping
    const hasLogo = !!LOGOS[t.id], avail = hasLogo ? 300 : 480;
    const cx = rot < 0 ? x + 44 : x + 56; // keep clear of the inner stripe
    const tx = s('text', { x: cx, y: 266.6, fill: ink(t.colors[0]), 'font-family': 'Barlow Condensed', 'font-weight': 800, 'font-size': 62, 'text-anchor': 'middle', 'dominant-baseline': 'central', 'letter-spacing': 6, transform: `rotate(${rot} ${cx} 266.6)`, opacity: .95 }, gr);
    tx.textContent = t.name.toUpperCase();
    L.fit = L.fit || [];
    L.fit.push(() => { // measured fit: shrink the name only if it's too long for the space
      tx.removeAttribute('textLength'); tx.removeAttribute('lengthAdjust');
      let w = 0; try { w = tx.getComputedTextLength(); } catch (e) {}
      if (!w) w = t.name.length * 36;
      if (w > avail) { tx.setAttribute('textLength', avail); tx.setAttribute('lengthAdjust', 'spacingAndGlyphs'); }
    });
    if (hasLogo) for (const cy of [62, 471]) s('image', { href: logoSrc(t, 100), x: cx - 36, y: cy - 36, width: 72, height: 72, preserveAspectRatio: 'xMidYMid meet', transform: `rotate(${rot} ${cx} ${cy})` }, gr);
  };
  L.fit = [];
  ez(0, home, -90); ez(1100, away, 90);
  const lines = s('g', { stroke: 'rgba(255,255,255,.9)', 'stroke-width': 2 }, gr);
  for (let yd = 0; yd <= 100; yd += 5) s('line', { x1: X(yd), y1: 0, x2: X(yd), y2: 533.3, 'stroke-width': (yd === 0 || yd === 100) ? 4 : 2 }, lines);
  s('rect', { x: 1, y: 1, width: 1198, height: 531.3, fill: 'none', 'stroke-width': 4 }, lines);
  for (let yd = 1; yd < 100; yd++) {
    if (yd % 5 === 0) continue;
    for (const hy of [Y(0.6), Y(23.58), Y(29.75 - 0.7), Y(53.3 - 1.3)]) s('line', { x1: X(yd), y1: hy, x2: X(yd), y2: hy + 7, 'stroke-width': 1.6 }, lines);
  }
  const nums = s('g', { fill: 'rgba(255,255,255,.9)', 'font-family': 'Barlow Condensed', 'font-weight': 700, 'font-size': 44, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, gr);
  for (let yd = 10; yd <= 90; yd += 10) {
    const n = yd <= 50 ? yd : 100 - yd;
    const t1 = s('text', { x: X(yd), y: Y(12) - 10 }, nums); t1.textContent = n;
    const t2 = s('text', { x: X(yd), y: Y(53.3 - 12) + 10, transform: `rotate(180 ${X(yd)} ${Y(53.3 - 12) + 10})` }, nums); t2.textContent = n;
  }
  // midfield: home logo if available, otherwise the IFL shield
  if (LOGOS[home.id]) {
    // light disc behind the logo so any colour scheme stands out on the grass
    s('circle', { cx: X(50), cy: Y(26.65), r: 74, fill: 'rgba(255,255,255,.9)', stroke: home.colors[0], 'stroke-width': 5 }, gr);
    s('image', { href: LOGOS[home.id], x: X(50) - 58, y: Y(26.65) - 58, width: 116, height: 116, preserveAspectRatio: 'xMidYMid meet' }, gr);
  } else {
    s('image', { href: 'IFL.svg', x: X(50) - 50, y: Y(26.65) - 54, width: 100, height: 108 }, gr);
  }
  L.trail = s('g', {});
  L.lines = s('g', {});
  L.los = s('rect', { x: 0, y: 0, width: 4, height: 533.3, fill: '#2f7bff', opacity: 0 }, L.lines);
  L.fd = s('rect', { x: 0, y: 0, width: 4, height: 533.3, fill: '#ffd400', opacity: 0 }, L.lines);
  // sideline chain crew: line-to-gain stick, line-of-scrimmage stick and the down box
  L.chain = s('g', { opacity: 0 });
  L.chLink = s('line', { x1: 0, x2: 0, y1: 9, y2: 9, stroke: '#ff8a00', 'stroke-width': 2, 'stroke-dasharray': '4 3' }, L.chain);
  L.chA = s('rect', { x: 0, y: 1, width: 5, height: 18, rx: 1.5, fill: '#ff8a00', stroke: '#000', 'stroke-width': .8 }, L.chain);
  L.chB = s('rect', { x: 0, y: 1, width: 5, height: 18, rx: 1.5, fill: '#ff8a00', stroke: '#000', 'stroke-width': .8 }, L.chain);
  L.dbox = s('g', {}, L.chain);
  s('rect', { x: -11, y: 1, width: 22, height: 20, rx: 3, fill: '#ff8a00', stroke: '#000', 'stroke-width': .8 }, L.dbox);
  L.dnum = s('text', { x: 0, y: 15.5, 'text-anchor': 'middle', 'font-family': 'Barlow Condensed', 'font-weight': 800, 'font-size': 16, fill: '#111' }, L.dbox);
  L.flag = s('g', { opacity: 0 });
  s('path', { d: 'M0 0 L18 -6 L0 -12 Z', fill: '#f5c400', stroke: '#8a6d00', 'stroke-width': 1.2 }, L.flag);
  s('line', { x1: 0, y1: 0, x2: 0, y2: 10, stroke: '#8a6d00', 'stroke-width': 2 }, L.flag);
  L.shadow = s('ellipse', { cx: 0, cy: 0, rx: 9, ry: 5, fill: 'rgba(0,0,0,.35)' });
  L.tag = s('g', { opacity: 0 });
  L.tagBg = s('rect', { x: 0, y: 0, width: 10, height: 22, rx: 1.5, fill: 'rgba(0,0,0,.78)' }, L.tag);
  L.tagTx = s('text', { x: 0, y: 15.5, 'text-anchor': 'middle', 'font-family': 'Inter', 'font-weight': 800, 'font-size': 13, fill: '#fff' }, L.tag);
  L.ball = s('g', {});
  s('ellipse', { cx: 0, cy: 0, rx: 9, ry: 5.6, fill: '#8b4a22', stroke: '#3d1d08', 'stroke-width': 1.2 }, L.ball);
  s('line', { x1: -4, y1: 0, x2: 4, y2: 0, stroke: '#fff', 'stroke-width': 1.2 }, L.ball);
  setBall(50, 26.65, 0, 90);
  const runFit = () => L.fit.forEach(f => f());
  runFit(); requestAnimationFrame(runFit);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(runFit);
  if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', runFit, { once: true }); // fonts now load late, without blocking the page
}
function setBall(ax, y, h, ang) {
  const px = X(ax), py = Y(y), sc = 1 + h / 12;
  L.shadow.setAttribute('cx', px); L.shadow.setAttribute('cy', py);
  L.shadow.setAttribute('opacity', h > 0 ? Math.max(.25, 1 - h / 30) : 1);
  L.ball.setAttribute('transform', `translate(${px} ${py - h * 2.2}) rotate(${ang || 0}) scale(${sc})`);
}
function setLines(snap) {
  if (snap && snap.phase === 'play' && !snap.over) {
    L.los.setAttribute('x', X(snap.ballAbs) - 2); L.los.setAttribute('opacity', .9);
    L.fd.setAttribute('x', X(snap.fdAbs) - 2); L.fd.setAttribute('opacity', snap.ball + snap.togo >= 100 ? 0 : .95);
    const goalToGo = snap.ball + snap.togo >= 100, xa = X(snap.ballAbs), xb = X(snap.fdAbs);
    L.chain.setAttribute('opacity', 1);
    L.chA.setAttribute('x', xa - 2.5); L.chB.setAttribute('x', xb - 2.5); L.chB.setAttribute('opacity', goalToGo ? 0 : 1);
    L.chLink.setAttribute('x1', xa); L.chLink.setAttribute('x2', goalToGo ? xa : xb);
    L.dbox.setAttribute('transform', `translate(${xa} 22)`); L.dnum.textContent = snap.down;
    // red zone: tint the 20 yards in front of the goal the offense is attacking
    const inRz = snap.ball >= 80;
    L.rz.setAttribute('opacity', inRz ? .09 : 0);
    if (inRz) L.rz.setAttribute('x', snap.attackRight ? X(80) : X(0));
  } else { L.los.setAttribute('opacity', 0); L.fd.setAttribute('opacity', 0); if (L.chain) L.chain.setAttribute('opacity', 0); if (L.rz) L.rz.setAttribute('opacity', 0); }
}
function restingBall(snap) {
  if (!snap) return;
  if (snap.phase === 'kickoff' || snap.phase === 'freekick') setBall(snap.kickAbs, 26.65, 0, 90);
  else setBall(snap.ballAbs, snap.ballY, 0, 0);
}
function showFlag(f, animate) {
  if (!f) { L.flag.setAttribute('opacity', 0); return; }
  L.flag.setAttribute('opacity', 1);
  const px = X(f.abs), py = Y(Math.max(3, Math.min(50, (f.y || 26.65) - 3)));
  if (animate && L.flag.animate) L.flag.animate([{ transform: `translate(${px}px, ${py - 60}px) rotate(-40deg)` }, { transform: `translate(${px}px, ${py}px) rotate(0deg)` }], { duration: 400, easing: 'cubic-bezier(.3,1.4,.6,1)', fill: 'forwards' });
  else L.flag.setAttribute('transform', `translate(${px} ${py})`);
}
function trailAdd(path, color) {
  if (!path || path.length < 2) return;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i], air = b.m === 'air' || b.m === 'kick';
    s('line', { x1: X(a.x), y1: Y(a.y), x2: X(b.x), y2: Y(b.y), stroke: color, 'stroke-width': air ? 2.5 : 4, 'stroke-dasharray': air ? '7 6' : 'none', 'stroke-linecap': 'round', opacity: .8 }, L.trail);
  }
}
function trailClear() { if (L.trail) L.trail.innerHTML = ''; }
function pathSegs(path) {
  const segs = []; let total = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const v = b.m === 'kick' ? 30 : b.m === 'air' ? 22 : 8.5;
    const dur = Math.max(0.18, Math.hypot(b.x - a.x, b.y - a.y) / v) + (b.m === 'kick' ? 0.25 : 0);
    segs.push({ a, b, dur, t0: total }); total += dur;
  }
  return { segs, total };
}
function drawPathAt(ps, p) {
  const t = Math.max(0, Math.min(1, p)) * ps.total;
  let sg = ps.segs[ps.segs.length - 1], lt = 1;
  for (const g of ps.segs) { if (t <= g.t0 + g.dur) { sg = g; lt = (t - g.t0) / g.dur; break; } }
  lt = Math.max(0, Math.min(1, lt));
  const x = sg.a.x + (sg.b.x - sg.a.x) * lt, y = sg.a.y + (sg.b.y - sg.a.y) * lt;
  const h = (sg.b.m === 'air' || sg.b.m === 'kick') ? (sg.b.h || 2) * 4 * lt * (1 - lt) : 0;
  setBall(x, y, h, Math.atan2(sg.b.y - sg.a.y, sg.b.x - sg.a.x) * 180 / Math.PI);
  // name tag on the ball carrier (hidden while the ball is in the air)
  if (!P || !P.names || !L.tag) return;
  const idx = ps.segs.indexOf(sg), inAir = sg.b.m === 'air' || sg.b.m === 'kick';
  const afterThrow = P.airIdx >= 0 && (idx > P.airIdx || (idx === P.airIdx && lt >= 1));
  const name = inAir && lt < 1 ? null : afterThrow ? P.names.after : P.names.before;
  if (!name || p >= 1) { L.tag.setAttribute('opacity', 0); return; }
  if (L.tagTx.textContent !== name) {
    L.tagTx.textContent = name;
    let w = 0; try { w = L.tagTx.getComputedTextLength(); } catch (e) {}
    L.tagBg.setAttribute('width', (w || name.length * 7.5) + 14); L.tagBg.setAttribute('x', -((w || name.length * 7.5) + 14) / 2);
  }
  const ty = Math.max(4, Y(y) - 42);
  L.tag.setAttribute('transform', `translate(${X(x)} ${ty})`); L.tag.setAttribute('opacity', 1);
}

// ---------------------------------------------------------------- broadcast player
// A Player runs a pre-simulated game (deterministic from its seed) on the shared timeline.
// mode 'live': position = server time - airStart (everyone in sync). mode 'local': own clock with play/pause/speed.
// Pre-roll before kickoff: the matchup intro, then a 3-2-1 countdown. Live games run it in the
// seconds before the scheduled start, so kickoff itself stays exactly on schedule.
const PRE_INTRO = 3600, PRE_CD = 3000, PRE = PRE_INTRO + PRE_CD;
let P = null;
let game = null; // the incrementally-stepped Game used for live stats
let followLive = true;
let localSpeed = store.get('ifl-speed2') || 1;

// Keep a single renderer across games, including replay seeks and theater moves.
let arenaRenderer, arenaLoading, spatial = false, angle = 0;
let night = store.get('ifl-light') === 'night';
function lightLabel(){
  $('#lights').textContent = night ? 'Night' : 'Day';
  $('#lights').setAttribute('aria-pressed', night);
}
lightLabel();
$('#lights').onclick = () => {
  night = !night;
  store.set('ifl-light', night ? 'night' : 'day');
  lightLabel();
  if (P) arenaFrame(vtime());
};
const angles = ['Auto','Sideline','Chase','High','Stadium'];
function arenaFallback(error) {
  console.warn('3D unavailable', error);
  changeView(false);
  $('#view3').disabled = true;
  $('#view3').textContent = '3D unavailable';
  $('#view3').title = 'Enable WebGL 2 and reload to try again.';
}
function arenaFrame(time) {
  if (!spatial || !arenaRenderer || !P || !$('#arena').clientWidth || document.hidden) return;
  try { arenaRenderer.draw(P, game.teams, time, angle, LOGOS, pathSegs, night); }
  catch (error) { arenaFallback(error); }
}
async function changeView(use3D) {
  spatial = use3D;
  store.set('ifl-spatial', spatial ? '3d' : '2d');
  $('#view3').setAttribute('aria-pressed', spatial);
  $('#view2').setAttribute('aria-pressed', !spatial);
  if (spatial && !arenaRenderer) {
    $('#view3').textContent = 'Loading 3D…';
    try {
      arenaLoading ||= import('./arena.js').then(m => m.createArena($('#arena')));
      arenaRenderer = await arenaLoading;
      $('#view3').textContent = '3D Broadcast';
    } catch (error) { arenaFallback(error); return; }
  }
  $('#arena').hidden = $('#angle').hidden = $('#lights').hidden = !spatial;
  $('#arena').parentElement.classList.toggle('spatial', spatial);
  if (P && spatial) arenaFrame(vtime());
}
$('#view3').onclick = () => changeView(true);
$('#view2').onclick = () => changeView(false);
$('#angle').onclick = () => {
  angle = (angle+1)%angles.length;
  $('#angle').textContent = angles[angle];
  if (P) arenaFrame(vtime());
};
$('#arena').addEventListener('webglcontextlost', arenaFallback);

function loadPlayer(o, reuse) { // reuse: the previous player of the same game (scrubbing back), so it is not simulated again
  if (P) caf(P.anim);
  Presentation.stop();
  if(o.simVersion==null)o.simVersion=IFL.seasonSimulation();
  const gopts = { simVersion:o.simVersion, playoff: !!o.playoff, rosters: o.rosters || curRosters(), out: o.out || [], venue: o.venue || undefined };
  const same = reuse && reuse.o === o;
  const full = same ? reuse.full : IFL.simulateGame(o.home, o.away, o.seed, gopts);
  const stage = IFL.stageOf(o);
  const tl = same ? reuse.tl : o.mode === 'exh' ? IFL.exhibitionTimeline(full.events, stage) : IFL.timeline(full.events, stage);
  const last = tl[tl.length - 1];
  game = new IFL.Game(o.home, o.away, Object.assign({ seed: o.seed }, gopts));
  P = { o, stage, full, tl, N: full.events.length, total: last.start + last.dur, idx: 0, began: -1, ps: null, flagShown: false, done: false,
    vt: o.mode === 'live' ? 0 : -PRE, wall: performance.now(), paused: o.mode !== 'live', lastPoss: null, anim: null };
  const H = game.teams[0], A = game.teams[1];
  Presentation.prepare(game.teams,LOGOS,stage==='bowl');
  drawField(H, A);
  $('#log').innerHTML = ''; $('#logCount').textContent = ''; pbpOpen.clear();
  $('#lpSit').textContent = ''; $('#lpTxt').innerHTML = o.mode === 'live' ? '' : 'Press <b>Play</b> to kick off.';
  ['#banner', '#gLow', '#gFd', '#gTag'].forEach(id => $(id).classList.remove('show'));
  clearCountdown(); // a countdown left over from the previous player would otherwise stay on screen all game
  $('#overlay').innerHTML = ''; P.ov = null;
  P.wp = [{ t: 0, p: IFL.winProb(game), ev: null }];
  P.drivesSeen = 0;
  renderBoard(game.snapshot());
  renderBox();
  renderWP();
  renderStage();
  const vl = $('#venueLine');
  vl.innerHTML = o.venue ? `<b>${esc(o.venue.name || o.venue.town)}</b>${o.venue.name ? ' · ' + esc(o.venue.town) : ''}${o.venue.host !== o.home ? ' · <span class="neutral">Neutral site</span>' : ''}` : (o.mode === 'exh' ? '' : `<b>${esc(H.city)}</b>`);
  vl.classList.toggle('hide', !vl.innerHTML);
  // inactive (injured) players for this game
  const outIds = new Set(gopts.out);
  const outBy = [A, H].map(tm => tm.players.filter(p => outIds.has(p.id)).map(p => `${p.pos} ${esc(p.short)}`));
  const inact = $('#inactive');
  inact.innerHTML = outBy.some(x => x.length) ? '<b>Inactive (injured):</b> ' + [A, H].map((tm, i) => outBy[i].length ? `${tm.abbr}: ${outBy[i].join(', ')}` : '').filter(Boolean).join(' · ') : '';
  inact.classList.toggle('hide', !outBy.some(x => x.length));
  $('#controls').classList.toggle('hide', o.mode === 'live');
  updateButtons(); renderBar(); Scrub.setup();
  P.anim = raf(frame);
}
function vtime() {
  if (!P) return 0;
  if (P.o.mode === 'live') return serverNow() - P.o.airStart;
  const w = performance.now();
  if (!P.paused) P.vt += (w - P.wall) * (P.vt < 0 ? 1 : localSpeed);
  P.wall = w;
  return P.vt;
}
let exportBusy = false; // a video is being rendered: the player stands still so the browser's time goes to the video
function frame() {
  if (!P) return;
  if (exportBusy) { P.anim = { b: setTimeout(frame, 250) }; return; }
  const t = vtime();
  arenaFrame(t);
  if (t < 0) {
    const left = -t, waiting = P.o.mode !== 'live' && P.paused && P.idx === 0;
    if (left > PRE || waiting) pregame(left); else preroll(left);
    P.anim = raf(frame); return;
  }
  if (!P.kicked) { P.kicked = true; if (P.cd && t < 1500) kickoffFlash(); else clearCountdown(); } // flash only if we were counting down just now
  let completed = 0;
  while (P.idx < P.N) {
    const sg = P.tl[P.idx], endAct = sg.start + sg.pre + sg.act;
    if (t < endAct) break;
    completeNext(t - endAct < 1200 * (P.o.mode === 'live' ? 1 : Math.max(1, localSpeed)));
    completed++;
  }
  if (completed) { renderBox(); renderWP(); }
  const waitingLocal = P.o.mode !== 'live' && P.paused && P.idx === 0 && t <= 0;
  if (waitingLocal && P.ov !== 'pre') setOverlay('pre');
  if (P.ov === 'pre' && t >= 0 && !waitingLocal) setOverlay(null);
  if (P.idx >= P.N) {
    if (!P.done) { P.done = true; onPlayerDone(); }
    return;
  }
  const sg = P.tl[P.idx];
  if (t >= sg.start) {
    const ev = P.full.events[P.idx];
    if (P.began !== P.idx) beginEvent(ev);
    const lt = t - sg.start, sameQ = ev.pre.qtr === ev.post.qtr;
    if (lt < sg.pre) { if (sameQ) setClock(lerp(ev.pre.clock, ev.snapClock, lt / sg.pre)); }
    else {
      const p = sg.act ? (lt - sg.pre) / sg.act : 1;
      if (P.ps) drawPathAt(P.ps, p);
      if (sameQ) setClock(lerp(ev.snapClock, ev.post.clock, p));
      if (ev.flag && !P.flagShown && p > 0.35) { showFlag(ev.flag, true); P.flagShown = true; }
    }
  }
  if (P.o.mode === 'local') updateEta(t);
  P.anim = raf(frame);
}
function beginEvent(ev) {
  P.began = P.idx; P.flagShown = false;
  showFlag(null);
  if (P.ov === 'half' && ev.kind !== 'period') setOverlay(null);
  const snap = ev.pre;
  if (ev.kind === 'period' || (ev.kind === 'info' && /coin toss/.test(ev.text))) trailClear();
  if (snap.phase === 'kickoff' || snap.phase === 'freekick') trailClear();
  if (P.lastPoss !== null && snap.phase === 'play' && snap.poss !== P.lastPoss) trailClear();
  setLines(snap.phase === 'play' ? snap : null);
  $('#lpSit').textContent = qLabel(ev.qtr) + ' ' + fmt(ev.clockStart) + (ev.preText ? ' · ' + ev.preText : '');
  P.ps = ev.path && ev.path.length > 1 ? pathSegs(ev.path) : null;
  if (L.tag) L.tag.setAttribute('opacity', 0);
  if(P.ps) {
    const liveAction = {punt:'Punt formation',fg:'Field goal attempt',kickoff:'Kickoff',
      pat:/TWO-POINT/.test(ev.text)?'Two-point attempt':'Extra point attempt'};
    $('#lpTxt').textContent = liveAction[ev.kind] || 'Play in progress';
  }
  const nm = (ev.text.match(/[A-Z]. [A-Z][A-Za-z'-]+/g) || []);
  const pick = (ev.text.match(/INTERCEPTED by ([A-Z]. [A-Z][A-Za-z'-]+)/) || [])[1];
  const passFail = /incomplete|thrown away|spiked/.test(ev.text);
  P.names = { before: nm[0] || null, after: pick || (passFail ? null : nm[1] || null) };
  P.airIdx = P.ps ? P.ps.segs.findIndex(x => x.b.m === 'air' || x.b.m === 'kick') : -1;
  if (ev.kind === 'kickoff' || ev.kind === 'punt' || ev.kind === 'fg' || ev.kind === 'pat') P.names.before = null;
  if (/^BLOCKED/.test(ev.banner)) P.names.after = null;
  if (P.ps) setBall(ev.path[0].x, ev.path[0].y, 0, 0);
}
function completeNext(fresh) {
  const drivesBefore = game.drives.length;
  const ev = game.step();
  tagDrive(ev, drivesBefore);
  if (P.began !== P.idx) beginEvent(ev);
  const color = game.teams[ev.pre.poss].colors[0];
  if (ev.path && ev.path.length > 1) trailAdd(ev.path, color);
  if (ev.flag) showFlag(ev.flag, false);
  const post = ev.post;
  renderBoard(post);
  setLines(post.phase === 'play' ? post : null);
  if (P.ps && fresh) drawPathAt(P.ps, 1);
  if (!(post.phase === 'play' || post.phase === 'pat' || post.phase === 'kickoff' || post.phase === 'freekick') && P.ps) drawPathAt(P.ps, 1);
  else restingBall(post);
  if (post.phase === 'play') P.lastPoss = post.poss;
  $('#lpTxt').innerHTML = chipHTML(ev) + esc(ev.text);
  addLog(ev);
  // win probability after this play (x = game seconds elapsed)
  const otLen = game.playoff ? 900 : 600;
  const tg = post.qtr <= 4 ? (post.qtr - 1) * 900 + (900 - post.clock) : 3600 + (post.qtr - 5) * otLen + (otLen - post.clock);
  P.wp.push({ t: Math.max(tg, P.wp[P.wp.length - 1].t), p: IFL.winProb(game), ev });
  if (fresh) {
    Broadcast.score(ev);
    if (ev.banner === 'FINAL') playOutro(ev);
    else if (ev.banner) showBanner(ev);
    else if (isFirstDown(ev)) showFirstDown(ev);
    const done = game.drives.filter(d => d.result);
    if (done.length > P.drivesSeen) showDrive(done[done.length - 1], ev);
    if (ev.kind === 'period' && ev.banner === 'HALFTIME') setOverlay('half');
    Sound.play(ev);
  }
  P.drivesSeen = game.drives.filter(d => d.result).length;
  P.idx++;
  if (!P.seeking) Scrub.sync();
}
function isFirstDown(ev) {
  const a = ev.pre, b = ev.post;
  return a.phase === 'play' && b.phase === 'play' && a.poss === b.poss && b.down === 1 && b.ball !== a.ball && a.qtr === b.qtr && !(ev.kind === 'kickoff' || ev.kind === 'punt');
}
function setClock(c) { $('#sbClock').textContent = fmt(c); }
function pregame(msLeft) {
  $('#sbQ').textContent = 'Pregame';
  $('#sbClock').textContent = '15:00';
  $('#sbDD').textContent = 'Kickoff in ' + fmtIn(msLeft);
  if (P.ov !== 'pre') setOverlay('pre');
  const k = $('#ovKick'); if (k && P.o.mode === 'live') k.textContent = 'Kickoff in ' + fmtIn(msLeft);
}
function onPlayerDone() {
  if(P.o.mode!=='live') P.paused=true;
  const me = P, wait = (P.outroUntil || 0) - performance.now();
  if (wait > 0) setTimeout(() => { if (P === me && P.done) setOverlay('final'); }, wait); else setOverlay('final');
  updateButtons();
  if (P.o.mode === 'live') setTimeout(poll, 1500);
  renderBar();
}
function updateEta(t) {
  const left = Math.max(0, P.total - t) / localSpeed;
  $('#eta').textContent = P.done ? '' : (P.paused ? 'Paused · ' : '') + fmtIn(left) + ' left';
}

// ---------------------------------------------------------------- scoreboard / log / banner
function renderBoard(snap) {
  const g = game, H = g.teams[0], A = g.teams[1];
  const over = snap.over, inLeague = NET.online && P && (P.o.mode === 'live' || P.o.gid);
  const side = (t, i, el) => {
    el.style.setProperty('--tc', t.colors[0]);
    el.style.setProperty('--trim', t.colors[1]);
    el.classList.toggle('won', over && snap.score[i] > snap.score[1 - i]);
    el.classList.toggle('lost', over && snap.score[i] < snap.score[1 - i]);
    const rec = inLeague && !g.playoff ? recStr(recordOf(t.id)) : '';
    el.innerHTML = `${crest(t, 54)}
      <div class="nm"><span class="shortName">${esc(t.abbr)}</span><div class="city">${esc(t.city)}</div><div class="mascot">${esc(t.name)}</div>
        ${rec ? `<div class="rec">${rec}</div>` : ''}
        <div class="tos" title="Timeouts">${[0, 1, 2].map(k => `<i class="${k < snap.to[i] ? 'on' : ''}"></i>`).join('')}</div></div>
      <div class="poss ${snap.poss === i && snap.phase === 'play' && !over ? 'on' : ''}" title="Possession"></div>
      <div class="score">${snap.score[i]}</div>`;
  };
  side(A, 1, $('#tmAway')); side(H, 0, $('#tmHome'));
  const dd = $('#sbDD');
  dd.classList.remove('rz');
  if (over) { $('#sbQ').textContent = 'Final' + (snap.qtr >= 5 ? ' / OT' : ''); $('#sbClock').textContent = '0:00'; dd.textContent = ''; return; }
  const pre = !g.events.length;
  $('#sbQ').textContent = pre ? 'Pregame' : (snap.phase === 'kickoff' && snap.qtr === 3 && snap.clock === 900 ? 'Halftime' : qLabel(snap.qtr) + (snap.qtr <= 4 ? ' Quarter' : ''));
  $('#sbClock').textContent = fmt(snap.clock);
  let txt = '';
  if (snap.phase === 'play') {
    const t = g.teams[snap.poss], goal = snap.ball + snap.togo >= 100;
    const sp = snap.ball === 50 ? '50' : snap.ball < 50 ? t.abbr + ' ' + snap.ball : g.teams[1 - snap.poss].abbr + ' ' + (100 - snap.ball);
    txt = `${['', '1st', '2nd', '3rd', '4th'][snap.down]} & ${goal ? 'Goal' : snap.togo} · ${sp}`;
    if (snap.ball >= 80) dd.classList.add('rz');
  } else if (snap.phase === 'pat') txt = 'Extra Point';
  else if (!pre && (snap.phase === 'kickoff' || snap.phase === 'freekick')) txt = 'Kickoff';
  dd.textContent = txt;
}

// ---------------------------------------------------------------- on-field graphics
const BIG = ['TOUCHDOWN', 'PICK SIX', 'KICK RETURN TD', 'PUNT RETURN TD', 'FIELD GOAL', 'SAFETY', 'INTERCEPTED', 'FUMBLE', 'MUFFED PUNT', 'BLOCKED', 'BLOCKED PUNT', 'TURNOVER ON DOWNS', 'ONSIDE RECOVERED', '2-PT GOOD', 'OVERTIME'];
const gfxT = {};
function holdMs(min) {
  const hold = P.tl[P.idx] ? P.tl[P.idx].post : 2000;
  return Math.max(min || 900, hold * 0.9 / (P.o.mode === 'live' ? 1 : localSpeed));
}
function flash(id, html, ms, setup) {
  const e = $(id);
  if (setup) setup(e);
  e.innerHTML = html;
  e.classList.add('show');
  clearTimeout(gfxT[id]);
  gfxT[id] = setTimeout(() => e.classList.remove('show'), ms);
}
function showBanner(ev) {
  if (ev.banner === 'FINAL' || ev.banner === 'HALFTIME') return; // the overlay card covers these
  const scoreLine = `${game.teams[1].abbr} ${ev.post.score[1]} – ${game.teams[0].abbr} ${ev.post.score[0]}`;
  if (BIG.includes(ev.banner)) {
    const t = ev.scoring != null ? game.teams[ev.scoring] : (ev.banner === 'OVERTIME' ? null : game.teams[ev.post.poss]);
    const fill = ev.scoring != null && /TOUCHDOWN|TD|PICK SIX|SAFETY/.test(ev.banner);
    const sub = ev.scoring != null ? `${t.full} · ${scoreLine}` : t ? `${t.full} ball` : 'Both teams get the ball';
    flash('#banner', `${fill ? Broadcast.sparks(26) : ''}${t ? crest(t, 64) : ''}<div class="playCopy"><div class="t1">${esc(ev.banner)}</div><div class="t2">${esc(sub)}</div></div>${Broadcast.graphic(ev)}`, holdMs(1400), e => {
      e.className = 'g-big' + (fill ? ' fill' : '');
      if (t) { e.style.setProperty('--tc', t.colors[0]); e.style.setProperty('--tc2', t.colors[1]); e.style.setProperty('--ti', ink(t.colors[0])); }
      else { e.style.setProperty('--tc','#173460'); e.style.setProperty('--tc2','#80b9ff'); }
    });
    return;
  }
  let t1 = ev.banner, t2 = '', cls = 'g-low', team = game.teams[ev.pre.poss];
  if (ev.banner === 'FLAG') { cls += ' flag'; t1 = 'Flag'; const ft = ev.flag && ev.flag.team != null ? game.teams[ev.flag.team] : null; t2 = (ev.flag && ev.flag.name ? ev.flag.name : 'Penalty') + (ft ? ' · ' + ft.abbr : ''); team = ft || team; }
  else if (ev.banner === 'INJURY' && ev.injury) { t1 = 'Injury'; team = game.teams.find(x => x.id === ev.injury.team) || team; t2 = `${ev.injury.pos} ${ev.injury.short} · ${ev.injury.part}`; }
  else if (ev.scoring != null) { team = game.teams[ev.scoring]; t2 = scoreLine; }
  else if (ev.banner === 'TWO-MINUTE WARNING') t2 = scoreLine;
  else if (ev.banner === 'KICKOFF') { t2 = ev.text.split('.')[0]; team = null; }
  else t2 = team ? team.full : '';
  flash('#gLow', `${team ? crest(team, 34) : ''}<div><div class="t1">${esc(t1)}</div><div class="t2">${esc(t2)}</div></div>`, holdMs(1300), e => {
    e.className = cls; e.style.setProperty('--tc', team ? team.colors[0] : 'var(--text)');
  });
}
function showFirstDown(ev) {
  const t = game.teams[ev.post.poss];
  flash('#gFd', `<div><div class="t1">1st Down</div><div class="t2">${t.abbr}</div></div>`, 1400 / (P.o.mode === 'live' ? 1 : Math.min(localSpeed, 2)), e => { e.className = 'g-low fd'; });
}
function showDrive(d, ev) {
  if (/End of/.test(d.result || '')) return;
  const t = game.teams[d.team];
  const text = `${d.plays} play${d.plays === 1 ? '' : 's'}, ${d.yds} yd${Math.abs(d.yds) === 1 ? '' : 's'}, ${fmt(d.top)} · ${d.result}`;
  // after a score the big card is up first, so the drive summary waits a moment
  const delay = ev.banner && BIG.includes(ev.banner) ? holdMs(1400) * 0.55 : 0;
  setTimeout(() => {
    if (!P || P.ov) return;
    flash('#gLow', `${crest(t, 34)}<div><div class="t1">${t.abbr} Drive</div><div class="t2">${esc(text)}</div></div>`, holdMs(1800), e => { e.className = 'g-low'; e.style.setProperty('--tc', t.colors[0]); });
  }, delay);
}

// ---------------------------------------------------------------- pregame / halftime / final cards
function leadersOf(g) {
  const best = (key, fmt2) => {
    let b = null;
    for (const ti of [0, 1]) for (const p of g.teams[ti].players) { const s = g.ps[p.id]; if (s && (s[key] || 0) > 0 && (!b || s[key] > b.s[key])) b = { p, s, t: g.teams[ti] }; }
    return b ? `<div class="v"><span>${sw(b.t, 16)} ${esc(b.p.short)} <span class="muted">${b.t.abbr}</span></span><b>${fmt2(b.s)}</b></div>` : '<div class="v muted">—</div>';
  };
  return `<div class="k">Passing</div>${best('py', s => `${s.pc || 0}/${s.pa || 0}, ${s.py} yds${s.ptd ? ', ' + s.ptd + ' TD' : ''}`)}
    <div class="k">Rushing</div>${best('ry', s => `${s.ra} car, ${s.ry} yds${s.rtd ? ', ' + s.rtd + ' TD' : ''}`)}
    <div class="k">Receiving</div>${best('recy', s => `${s.rec} rec, ${s.recy} yds${s.rectd ? ', ' + s.rectd + ' TD' : ''}`)}`;
}
function playerOfGame(g) {
  const sc = s => (s.py || 0) / 25 + (s.ptd || 0) * 4 - (s.pint || 0) * 2 + (s.ry || 0) / 10 + (s.rtd || 0) * 6 + (s.recy || 0) / 10 + (s.rectd || 0) * 6 + (s.sacks || 0) * 3 + (s.ints || 0) * 4 + (s.tk || 0) * 0.4 + (s.deftd || 0) * 6 + (s.fgm || 0) * 1.5;
  const w = g.score[0] === g.score[1] ? null : (g.score[0] > g.score[1] ? 0 : 1);
  let b = null;
  for (const ti of w == null ? [0, 1] : [w]) for (const p of g.teams[ti].players) { const s = g.ps[p.id]; if (s) { const v = sc(s); if (!b || v > b.v) b = { p, s, v, t: g.teams[ti] }; } }
  if (!b) return '';
  const s = b.s, bits = [];
  if (s.pa) bits.push(`${s.pc}/${s.pa}, ${s.py} pass yds, ${s.ptd || 0} TD`);
  if (s.ra) bits.push(`${s.ry} rush yds${s.rtd ? ', ' + s.rtd + ' TD' : ''}`);
  if (s.rec) bits.push(`${s.rec} rec, ${s.recy} yds${s.rectd ? ', ' + s.rectd + ' TD' : ''}`);
  if (s.sacks) bits.push(`${s.sacks} sack${s.sacks > 1 ? 's' : ''}`);
  if (s.ints) bits.push(`${s.ints} INT`);
  if (s.tk && !bits.length) bits.push(`${s.tk} tackles`);
  if (s.fgm && !bits.length) bits.push(`${s.fgm}/${s.fga} FG`);
  return `<div class="k">Player of the game</div><div class="v" style="grid-column:1/-1"><span>${sw(b.t, 16)} <b>${esc(b.p.name)}</b> <span class="muted">${b.t.abbr} ${b.p.pos}</span></span><span class="muted">${esc(bits.join(' · '))}</span></div>`;
}
function setOverlay(kind) {
  const box = $('#overlay');
  if (!P) return;
  P.ov = kind;
  if (!kind) { box.innerHTML = ''; return; }
  const g = game, H = g.teams[0], A = g.teams[1];
  const inLeague = NET.online && P.o.mode !== 'exh' && broadcastSeason() === 'Season '+NET.state?.season?.number;
  const rec = t => inLeague ? recStr(recordOf(t.id)) : '';
  const stage = P.stage || 'reg', S0 = inLeague ? NET.state.season : null;
  let cls = '', hero = '';
  const teamCol = t => `<div class="ot">${crest(t, 64)}<b>${esc(t.name)}</b><span>${esc(t.city)}${rec(t) ? ' · ' + rec(t) : ''}</span></div>`;
  let head, mid, body = '', extra = '';
  if (kind === 'pre') {
    head = `<span>${esc(P.o.label || 'Exhibition')}</span><span id="ovKick">${P.o.mode === 'live' ? '' : 'Press Play to kick off'}</span>`;
    mid = `<div class="ovs">@<small>${esc(venueText(P.o.venue, H, true))}</small></div>`;
    const wp = P.wp[0].p, ap = Math.round((1 - wp) * 100), hp = 100 - ap;
    extra = `<div class="pbl"><span>${A.abbr} ${ap}%</span><span class="muted">Pregame win probability</span><span>${hp}% ${H.abbr}</span></div>
      <div class="pbar"><i style="width:${ap}%;background:${A.colors[0]}"></i><i style="width:${hp}%;background:${H.colors[0]}"></i></div>`;
    const qb = t => t.depth.QB[0];
    if (stage !== 'reg') {
      const info = S0 && S0.playoffs && S0.playoffs.info ? S0.playoffs.info : [];
      const seedTxt = t => { const x = info.find(i => i.id === t.id); return x ? `#${x.seed} seed · ${x.how}` : ''; };
      if (stage === 'bowl') {
        cls = 'bowl';
        hero = `<div class="hero">${TROPHY}<b>The IFL Bowl</b><span>${broadcastSeason()} Championship</span></div>`;
        const semi = t => { const sg = S0 ? S0.games.slice().reverse().find(x => x.playoff && x.gid !== 'P-F' && x.result && (x.home === t.id || x.away === t.id)) : null; if (!sg) return ''; const o = teamById(sg.home === t.id ? sg.away : sg.home), mine = sg.home === t.id ? sg.result.score[0] : sg.result.score[1], th = sg.home === t.id ? sg.result.score[1] : sg.result.score[0]; return `${gameLabel(sg)} · beat ${o.abbr} ${mine}–${th}`; };
        extra = `<div class="path">${[A, H].map(t => `<div><b>${esc(t.full)}</b>${seedTxt(t)}<br>${rec(t) ? 'Regular season ' + rec(t) + '<br>' : ''}${semi(t)}</div>`).join('')}</div>` + extra;
      } else {
        hero = `<div class="hero">${LeagueView.mark(LeagueView.gameCode(P.o.gid),44)}<b style="font-size:22px">IFL Playoffs</b><span>${IFL.roundName(P.o.gid)} · winner goes to the ${IFL.destination(P.o.gid)}</span></div>`;
        extra = `<div class="path">${[A, H].map(t => `<div><b>${esc(t.full)}</b>${seedTxt(t)}${rec(t) ? ' · ' + rec(t) : ''}</div>`).join('')}</div>` + extra;
      }
    }
    body = `<div class="k">Team rating</div><div class="v"><span>${sw(A, 16)} ${A.abbr} overall</span><b>${A.rt.ovr}</b></div><div class="v"><span>${sw(H, 16)} ${H.abbr} overall</span><b>${H.rt.ovr}</b></div>
      <div class="k">Starting quarterbacks</div><div class="v"><span>${sw(A, 16)} ${esc(qb(A).name)}</span><b>${qb(A).r}</b></div><div class="v"><span>${sw(H, 16)} ${esc(qb(H).name)}</span><b>${qb(H).r}</b></div>`;
  } else {
    const fin = kind === 'final';
    head = `<span>${fin ? 'Final' + (g.qtr >= 5 ? ' / OT' : '') : 'Halftime'}</span><span>${esc(P.o.label || '')}</span>`;
    mid = `<div class="ovs">${g.score[1]} – ${g.score[0]}<small>${fin ? 'Final' : 'Half'}</small></div>`;
    body = (fin ? playerOfGame(g) : '') + leadersOf(g);
    if (fin && stage === 'bowl' && g.score[0] !== g.score[1]) {
      const ch = g.teams[g.score[0] > g.score[1] ? 0 : 1];
      cls = 'champ';
      hero = `<div class="hero">${TROPHY}<b>${esc(ch.full)}</b><span>${broadcastSeason()} IFL Bowl Champions</span></div>`;
      if (!P.confettiDone) { P.confettiDone = true; confetti([ch.colors[0], ch.colors[1], '#f3d27a', '#ffffff']); }
    }
  }
  box.innerHTML = `<div class="overlay" title="${kind === 'pre' ? '' : 'Click to close'}"><div class="ocard ${cls} k-${kind}"><div class="oh">${head}</div>${hero}<div class="om">${teamCol(A)}${mid}${teamCol(H)}</div>${extra}<div class="ob">${body}</div>${kind === 'pre' ? '' : '<div class="muted" style="text-align:center;font-size:11px;padding:0 0 10px">Click anywhere to close</div>'}</div></div>`;
  if (kind !== 'pre') box.firstChild.onclick = () => { box.innerHTML = ''; P.ov = null; };
  if (kind==='final' && cls==='champ' && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const replay=document.createElement('button');
    replay.className='btn replayCrown';
    replay.textContent='Replay celebration';
    replay.onclick=e=>{
      e.stopPropagation();
      playOutro({post:{score:game.score}});
    };
    box.querySelector('.hero').append(replay);
  }
  fitOverlay();
}

// ---------------------------------------------------------------- playoffs / IFL Bowl presentation
const TROPHY = '<svg class="trophy" viewBox="0 0 40 48" aria-hidden="true"><path d="M11 3h18v10c0 7-4 12-9 12s-9-5-9-12z" fill="#f3d27a" stroke="#8a6416" stroke-width="1.5"/><path d="M11 6H4c0 7 3 10 8 11M29 6h7c0 7-3 10-8 11" fill="none" stroke="#c99a2e" stroke-width="2.5"/><rect x="17" y="25" width="6" height="8" fill="#c99a2e"/><path d="M11 33h18l2 7H9z" fill="#c99a2e" stroke="#8a6416" stroke-width="1.2"/><rect x="7" y="40" width="26" height="5" rx="1" fill="#5a420e"/><path d="M16 9l2 4 4 .5-3 3 .8 4-3.8-2-3.8 2 .8-4-3-3 4-.5z" fill="#fff8e1" opacity=".9"/></svg>';
const { bracketHTML, bracketBig, standingsHTML, clinchMarks } =
  createStandingsView({ crest, sw, esc, teamById, serverNow, fmtWhen, TROPHY });
const renderMap = createMapView({ $, T, SVGNS, setA, sw, esc });
function renderStage() {
  const box = $('#stageBar'), hd = document.querySelector('.gamehd');
  const st = P ? P.stage : 'reg', S = NET.state && NET.state.season;
  const code = LeagueView.gameCode(P?.o.gid);
  hd.style.borderTop = st === 'bowl' ? '4px solid var(--gold)' : st === 'semi' ? '4px solid var(--text)' : '';
  if (!P || st === 'reg') { box.innerHTML = ''; return; }
  const season = broadcastSeason();
  const bracket = season === 'Season '+S?.number ? bracketHTML(S) : '';
  box.innerHTML = st === 'bowl'
    ? `<div class="stagebar bowl">${TROPHY}<div class="ttl"><small>${season} Championship${P.o.venue ? ' · ' + esc(venueText(P.o.venue, teamById(P.o.home)).replace(' · neutral site', '')) : ''}</small>The IFL Bowl</div>${bracket}</div>`
    : `<div class="stagebar ${code}">${LeagueView.mark(code,46)}<div class="ttl"><small>${season} · Next up for the winner · ${IFL.destination(P.o.gid)}</small>${IFL.roundName(P.o.gid)}</div>${bracket}</div>`;
}
// site-wide banner while the playoffs or the IFL Bowl are on (or about to start)
function renderEvBanner() {
  const bar = $('#evBanner'), box = $('#evBannerIn');
  const S = NET.state && NET.state.season;
  if (!NET.online || !S) { bar.classList.add('hide'); return; }
  const n = serverNow(), soon = 90 * 60000;
  const g = S.games.filter(x => x.playoff && x.airStart != null && n < x.airStart + x.dur && x.airStart - n < soon).sort((a, b) => a.airStart - b.airStart)[0];
  const watching = view === 'game' && P && P.o.mode === 'live' && g && P.o.gid === g.gid;
  if (!g || watching) { bar.classList.add('hide'); return; }
  const A = teamById(g.away), H = teamById(g.home), on = g.airStart <= n, bowl = g.gid === 'P-F';
  const code = LeagueView.gameCode(g.gid);
  bar.dataset.conf = code;
  const h = `${bowl ? TROPHY : LeagueView.mark(code,32)}<b>${bowl ? 'The IFL Bowl' : code ? IFL.roundName(g.gid) : 'IFL Playoffs'}</b><span>${A.full} vs ${H.full}</span><span style="opacity:.8">${on ? '· Live now' : '· Kickoff in ' + fmtIn(g.airStart - n)}</span><button class="btn" id="evWatch">${on ? 'Watch live' : 'Go to game'}</button>`;
  bar.classList.remove('hide');
  if (box._last === h) return;
  box._last = h; box.innerHTML = h;
  $('#evWatch').onclick = () => { followLive = true; showView('game'); syncLive(true); };
}
// confetti for the champions
function confetti(colors) {
  const cv = $('#confetti'); if (!cv || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  cv.classList.remove('hide');
  const ctx = cv.getContext('2d'), W = cv.width = innerWidth, H = cv.height = innerHeight;
  const parts = Array.from({ length: 180 }, () => ({ x: Math.random() * W, y: -20 - Math.random() * H * 0.6, vx: (Math.random() - .5) * 2.4, vy: 2 + Math.random() * 3.5, r: Math.random() * 6.3, vr: (Math.random() - .5) * .3, w: 6 + Math.random() * 6, h: 3 + Math.random() * 5, c: colors[Math.floor(Math.random() * colors.length)] }));
  const t0 = performance.now();
  const step = now => {
    const el = now - t0; ctx.clearRect(0, 0, W, H);
    for (const p of parts) { p.x += p.vx; p.y += p.vy; p.r += p.vr; p.vy += 0.02; ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.globalAlpha = Math.max(0, 1 - el / 6500); ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); ctx.restore(); }
    if (el < 6500) requestAnimationFrame(step); else { ctx.clearRect(0, 0, W, H); cv.classList.add('hide'); }
  };
  requestAnimationFrame(step);
}

// ---------------------------------------------------------------- fullscreen ("theater") mode
// Moves the scoreboard, field and last-play strip into a full-screen stage; everything keeps running.
const Theater = (() => {
  let on = false, slots = [], ro = null, fq = null, idleT = 0, lock = null, lastTap = null;
  const RATIO = 1200 / 533.3; // the field's shape (its SVG viewBox)
  const parts = () => [$('#board'), document.querySelector('.fieldcard .fieldwrap'), document.querySelector('.fieldcard .lastplay'), $('#scrubber')]; // the scrubber only shows for replays
  // Size the stage so the scoreboard, field and play text fill the screen exactly, whatever the screen: measured, not guessed,
  // so it is right with collapsing browser toolbars, notches, tablets in either orientation and TVs.
  function fit() {
    fq = null; if (!on) return;
    const T = $('#theater'), st = $('#theaterStage'), fw = st.querySelector('.fieldwrap'); if (!fw) return;
    const cs = getComputedStyle(T);
    const aw = T.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), ah = T.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    if (aw < 50 || ah < 50) return;
    // The field has a fixed shape, so the scoreboard, play text and slider (the "chrome") compete with it for height.
    // Give the field the full screen width whenever possible, and let the chrome use whatever height is left over:
    // a bigger scoreboard on tall screens, a compact one on wide screens. (Sizing it from the screen size alone left
    // black bars at the sides, because an oversized scoreboard squeezed the field.)
    const want = Math.max(1, Math.min(2.4, Math.min(aw, ah * 1.78) / 1100)); // the size we'd like on a big screen
    const heightForField = aw / RATIO;
    const floor = Math.max(0.8, Math.min(1.3, aw / 2400)); // never smaller than this; very wide screens need bigger text to match their bigger field
    let tz = 1, chrome = 0;
    for (let i = 0; i < 4; i++) {
      st.style.setProperty('--tz', tz.toFixed(3)); st.style.width = aw + 'px';
      chrome = st.getBoundingClientRect().height - fw.getBoundingClientRect().height;
      const fitMax = (ah - heightForField) / (chrome / tz); // the largest scale at which the field still spans the width
      const next = Math.max(floor, Math.min(want, fitMax));
      if (Math.abs(next - tz) < 0.01) break;
      tz = next;
    }
    let w = aw;
    for (let i = 0; i < 3; i++) { st.style.width = w + 'px'; chrome = st.getBoundingClientRect().height - fw.getBoundingClientRect().height; w = Math.max(240, Math.min(aw, (ah - chrome) * RATIO)); }
    st.style.width = w + 'px';
    const h = st.getBoundingClientRect().height;
    if (h > ah + 1) st.style.width = Math.max(240, w * ah / h) + 'px'; // text wrapped differently than measured: shrink to fit
    fitOverlay();
  }
  const refit = () => { if (on && !fq) fq = raf(fit); }; // the shared raf() helper also has a timer fallback, so a throttled or hidden page still refits
  // hide the buttons and mouse cursor after a few idle seconds; any touch, click or movement brings them back
  function wake() { const T = $('#theater'); T.classList.remove('idle'); clearTimeout(idleT); if (on) idleT = setTimeout(() => T.classList.add('idle'), 3000); }
  async function keepAwake() { try { if (on && !lock && navigator.wakeLock && !document.hidden) { lock = await navigator.wakeLock.request('screen'); lock.addEventListener('release', () => { lock = null; }); } } catch (e) { lock = null; } }
  function letSleep() { try { if (lock) lock.release(); } catch (e) {} lock = null; }
  function enter() {
    if (on) return; on = true;
    const th = $('#theater'); th.classList.remove('hide');
    slots = parts().map(el => { const mark = document.createComment('slot'); el.parentNode.insertBefore(mark, el); return { el, mark }; });
    const stage = $('#theaterStage');
    slots.forEach(({ el }) => stage.appendChild(el));
    document.body.style.overflow = 'hidden';
    const fs = th.requestFullscreen || th.webkitRequestFullscreen;
    if (fs) { try { const pr = fs.call(th); if (pr && pr.catch) pr.catch(() => {}); } catch (e) {} }
    if (screen.orientation && screen.orientation.lock) screen.orientation.lock('landscape').catch(() => {});
    if (window.ResizeObserver) { ro = new ResizeObserver(refit); slots.forEach(({ el }, i) => { if (i !== 1) ro.observe(el); }); }
    fsIcon(); fit(); requestAnimationFrame(fit); setTimeout(fit, 300); setTimeout(fit, 900); // again once the browser has finished switching to fullscreen
    wake(); keepAwake();
  }
  function exit() {
    if (!on) return; on = false;
    if (ro) { ro.disconnect(); ro = null; }
    clearTimeout(idleT); letSleep(); lastTap = null;
    slots.forEach(({ el, mark }) => { mark.parentNode.insertBefore(el, mark); mark.remove(); });
    slots = [];
    const st = $('#theaterStage'); st.style.width = ''; st.style.removeProperty('--tz');
    $('#theater').classList.add('hide'); $('#theater').classList.remove('idle');
    document.body.style.overflow = '';
    const fe = document.fullscreenElement || document.webkitFullscreenElement;
    if (fe) { try { (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch (e) {} }
    if (screen.orientation && screen.orientation.unlock) try { screen.orientation.unlock(); } catch (e) {}
    fsIcon(); renderWP(); requestAnimationFrame(fitOverlay);
  }
  function fsIcon() {
    $('#btnFs').innerHTML = on
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
    $('#btnFs').title = on ? 'Exit fullscreen (Esc)' : 'Fullscreen';
  }
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && on) exit(); else refit(); });
  document.addEventListener('webkitfullscreenchange', () => { if (!document.webkitFullscreenElement && on) exit(); else refit(); });
  window.addEventListener('resize', refit); window.addEventListener('orientationchange', refit);
  if (window.visualViewport) visualViewport.addEventListener('resize', refit);
  document.addEventListener('visibilitychange', () => { if (on && !document.hidden) keepAwake(); });
  const T = $('#theater');
  ['pointermove', 'pointerdown', 'keydown'].forEach(ev => T.addEventListener(ev, wake, { passive: true }));
  // double-click / double-tap the field to go fullscreen or leave it
  const fieldwrap = document.querySelector('.fieldcard .fieldwrap');
  fieldwrap.addEventListener('pointerup', e => {
    if (e.target.closest('button')) return;
    const now = Date.now(), p = lastTap; lastTap = { t: now, x: e.clientX, y: e.clientY };
    if (p && now - p.t < 320 && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 40) { lastTap = null; (on ? exit : enter)(); }
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && on) exit(); if ((e.key === 'f' || e.key === 'F') && !/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && view === 'game') (on ? exit : enter)(); });
  return { enter, exit, toggle: () => (on ? exit() : enter()), icon: fsIcon, get on() { return on; } };
})();
$('#btnFs').onclick = () => Theater.toggle();
$('#theaterClose').onclick = () => Theater.exit();
Theater.icon();

// ---------------------------------------------------------------- pre-roll: intro, countdown, kickoff
function preroll(left) {
  if (P.ov === 'pre') setOverlay(null);
  $('#sbQ').textContent = 'Pregame'; $('#sbClock').textContent = '15:00';
  $('#sbDD').textContent = 'Kickoff in ' + fmtIn(left);
  if (!P.introDone) { P.introDone = true; if (left > PRE_CD + 900) playIntro(left - PRE_CD); }
  if (left <= PRE_CD) {
    const n = Math.max(1, Math.ceil(left / 1000));
    if (P.cd !== n) {
      P.cd = n;
      const c = $('#cdown');
      c.className = 'cdown'; void c.offsetWidth; // restart the pop animation
      c.innerHTML = `<span>${n}</span><small>Kickoff</small>`; c.className = 'cdown show' + (P.stage === 'bowl' ? ' gold' : '');
      Sound.tick();
    }
  }
}
function clearCountdown() { const c = $('#cdown'); clearTimeout(c._t); c.className = 'cdown'; c.innerHTML = ''; }
function kickoffFlash() {
  const c = $('#cdown');
  c.className = 'cdown'; void c.offsetWidth;
  c.innerHTML = '<span class="go">Kickoff!</span>'; c.className = 'cdown show go' + (P.stage === 'bowl' ? ' gold' : '');
  Sound.kick();
  clearTimeout(c._t); c._t = setTimeout(() => { c.className = 'cdown'; c.innerHTML = ''; }, 1100);
}

// Broadcast graphics use the game being watched, including archived Bowl replays.
function broadcastSeason() {
  return /^Season \d+/.exec(P.o.label || '')?.[0] || (P.o.mode === 'exh' ? 'Exhibition' : NET.state?.season ? 'Season '+NET.state.season.number : '');
}
function presentationData(score) {
  return {teams:game.teams,stage:P.stage,gid:P.o.gid,score,ot:game.qtr>=5,
    caption:P.o.mode==='exh'?'Exhibition':(P.o.label||'').split(' · ').slice(0,2).join(' · '),
    season:broadcastSeason(),venue:venueText(P.o.venue,game.teams[0],true)};
}
function playOutro(ev) {
  const sc=ev.post.score, bowl=P.stage==='bowl' && sc[0]!==sc[1];
  const duration=bowl?8000:4600/(P.o.mode==='live'?1:Math.min(localSpeed,2));
  P.outroUntil=performance.now()+Presentation.play(presentationData(sc),duration);
}
function playIntro(ms) {
  Presentation.play(presentationData(null),Math.max(900,ms||PRE_INTRO));
}

// scale the pregame / halftime / final card so it always fits inside the field (no scrollbars)
function fitOverlay() {
  const card = document.querySelector('#overlay .ocard'); if (!card) return;
  const wrap = card.closest('.fieldwrap'); if (!wrap) return;
  card.style.transform = '';
  const avail = wrap.clientHeight - 14, h = card.offsetHeight;
  if (h > avail && avail > 0) card.style.transform = 'scale(' + Math.max(0.4, avail / h).toFixed(3) + ')';
}
window.addEventListener('resize', () => requestAnimationFrame(fitOverlay));

// ---------------------------------------------------------------- win probability chart
function renderWP() {
  const svg = $('#wpChart'), now = $('#wpNow');
  if (!P || !game) return;
  const H = game.teams[0], A = game.teams[1], pts = P.wp;
  const cur = pts[pts.length - 1].p;
  const hp = Math.round(cur * 100), ap = 100 - hp;
  now.innerHTML = `<span class="s">${sw(A, 22)} ${A.abbr} <b>${ap}%</b></span><span class="s">${sw(H, 22)} ${H.abbr} <b>${hp}%</b></span>`;
  const W = Math.max(280, svg.clientWidth || 600), Ht = 170, ml = 40, mr = 10, mt = 10, mb = 20;
  const lastT = pts[pts.length - 1].t, maxT = Math.max(3600, lastT, game.qtr >= 5 ? 3600 + (game.playoff ? 900 : 600) * (game.qtr - 4) : 0);
  const x = t => ml + (W - ml - mr) * t / maxT, y = p => mt + (Ht - mt - mb) * (1 - p);
  const surf = 'var(--surface)';
  let h = `<defs><clipPath id="wpTop"><rect x="0" y="0" width="${W}" height="${y(.5)}"/></clipPath><clipPath id="wpBot"><rect x="0" y="${y(.5)}" width="${W}" height="${Ht}"/></clipPath></defs>`;
  // recessive grid + quarter markers
  for (const p of [0, .25, .5, .75, 1]) h += `<line x1="${ml}" x2="${W - mr}" y1="${y(p)}" y2="${y(p)}" stroke="var(--border)" stroke-width="${p === .5 ? 1.5 : 1}" ${p === .5 ? '' : 'stroke-dasharray="2 4"'}/>`;
  const qs = [[0, 'Q1'], [900, 'Q2'], [1800, 'Q3'], [2700, 'Q4']]; if (maxT > 3600) qs.push([3600, 'OT']);
  for (const [t, l] of qs) h += `${t ? `<line x1="${x(t)}" x2="${x(t)}" y1="${mt}" y2="${Ht - mb}" stroke="var(--border)"/>` : ''}<text x="${x(t) + 4}" y="${Ht - 6}" font-size="10" font-weight="700" fill="var(--muted)">${l}</text>`;
  h += `<text x="${ml - 6}" y="${y(1) + 4}" text-anchor="end" font-size="10.5" font-weight="800" fill="var(--text-2)">${H.abbr}</text>`;
  h += `<text x="${ml - 6}" y="${y(.5) + 4}" text-anchor="end" font-size="10" font-weight="700" fill="var(--muted)">50%</text>`;
  h += `<text x="${ml - 6}" y="${y(0)}" text-anchor="end" font-size="10.5" font-weight="800" fill="var(--text-2)">${A.abbr}</text>`;
  if (pts.length > 1) {
    const line = pts.map((q, i) => `${i ? 'L' : 'M'}${x(q.t).toFixed(1)} ${y(q.p).toFixed(1)}`).join(' ');
    const area = `${line} L${x(lastT).toFixed(1)} ${y(.5)} L${x(0)} ${y(.5)} Z`;
    h += `<path d="${area}" fill="${H.colors[0]}" opacity=".22" clip-path="url(#wpTop)"/><path d="${area}" fill="${A.colors[0]}" opacity=".22" clip-path="url(#wpBot)"/>`;
    h += `<path d="${line}" fill="none" stroke="var(--text)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    // scoring plays
    for (const q of pts) if (q.ev && q.ev.scoring != null && q.ev.kind !== 'pat') {
      const t = game.teams[q.ev.scoring];
      h += `<circle cx="${x(q.t)}" cy="${y(q.p)}" r="4.5" fill="${t.colors[0]}" stroke="${surf}" stroke-width="2"/>`;
    }
    const lp = pts[pts.length - 1];
    h += `<circle cx="${x(lp.t)}" cy="${y(lp.p)}" r="4" fill="var(--text)" stroke="${surf}" stroke-width="2"/>`;
  } else {
    h += `<text x="${(ml + W) / 2}" y="${y(.5) - 8}" text-anchor="middle" font-size="12" fill="var(--muted)">The chart fills in as the game is played.</text>`;
  }
  h += `<line id="wpX" x1="0" x2="0" y1="${mt}" y2="${Ht - mb}" stroke="var(--muted)" stroke-width="1" opacity="0"/><circle id="wpDot" r="5" fill="var(--text)" stroke="${surf}" stroke-width="2" opacity="0"/>`;
  h += `<rect x="${ml}" y="0" width="${W - ml - mr}" height="${Ht}" fill="transparent" id="wpHit"/>`;
  svg.setAttribute('viewBox', `0 0 ${W} ${Ht}`);
  svg.innerHTML = h;
  // hover: crosshair + tooltip with the play at that moment
  const hit = $('#wpHit'), tip = $('#wpTip');
  const move = e => {
    if (pts.length < 2) return;
    const r = svg.getBoundingClientRect(), mx = (e.clientX - r.left) * W / r.width;
    const t = (mx - ml) / (W - ml - mr) * maxT;
    let q = pts[0]; for (const c of pts) { if (c.t <= t) q = c; else break; }
    const cx = x(q.t), cy = y(q.p);
    $('#wpX').setAttribute('x1', cx); $('#wpX').setAttribute('x2', cx); $('#wpX').setAttribute('opacity', 1);
    $('#wpDot').setAttribute('cx', cx); $('#wpDot').setAttribute('cy', cy); $('#wpDot').setAttribute('opacity', 1);
    const ev = q.ev, hp2 = Math.round(q.p * 100);
    tip.innerHTML = `<div style="font-weight:700;margin-bottom:2px">${ev ? qLabel(ev.post.qtr) + ' ' + fmt(ev.post.clock) + ' · ' + game.teams[1].abbr + ' ' + ev.post.score[1] + '–' + ev.post.score[0] + ' ' + game.teams[0].abbr : 'Kickoff'}</div>
      <div>${A.abbr} <b>${100 - hp2}%</b> · ${H.abbr} <b>${hp2}%</b></div>${ev ? `<div class="muted" style="margin-top:3px">${esc(ev.text.length > 120 ? ev.text.slice(0, 117) + '…' : ev.text)}</div>` : ''}`;
    tip.classList.add('show');
    const px = cx * r.width / W, wrapW = $('#wpWrap').clientWidth;
    tip.style.left = Math.min(Math.max(8, px + 14), wrapW - tip.offsetWidth - 8) + 'px';
    tip.style.top = '6px';
  };
  hit.onmousemove = move;
  hit.onmouseleave = () => { tip.classList.remove('show'); $('#wpX').setAttribute('opacity', 0); $('#wpDot').setAttribute('opacity', 0); };
}
let wpResizeT = null;
window.addEventListener('resize', () => { clearTimeout(wpResizeT); wpResizeT = setTimeout(renderWP, 150); });

// ---------------------------------------------------------------- sound (synthesised, off by default)
const Sound = (() => {
  let on = !!store.get('ifl-sound'), ctx = null, bed = null, noiseBuf = null;
  function init() {
    if (ctx) return;
    try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { ctx = null; return; }
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0); let b = 0;
    for (let i = 0; i < d.length; i++) { const w = Math.random() * 2 - 1; b = (b + 0.02 * w) / 1.02; d[i] = b * 3.5 + w * 0.15; }
  }
  function noise(gain, freq, q) {
    const src = ctx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain(); g.gain.value = gain;
    src.connect(f); f.connect(g); g.connect(ctx.destination); src.start();
    return { src, g };
  }
  function startBed() { if (!ctx || bed) return; bed = noise(0.035, 700, 0.6); }
  function stopBed() { if (bed) { bed.src.stop(); bed = null; } }
  function roar(level, secs) {
    if (!ctx) return;
    const n = noise(0, 900, 0.7), t = ctx.currentTime;
    n.g.gain.setValueAtTime(0, t);
    n.g.gain.linearRampToValueAtTime(0.32 * level, t + 0.35);
    n.g.gain.exponentialRampToValueAtTime(0.0008, t + secs);
    n.src.stop(t + secs + 0.1);
  }
  function whistle() {
    if (!ctx) return;
    const t = ctx.currentTime, o = ctx.createOscillator(), lfo = ctx.createOscillator(), lg = ctx.createGain(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = 2900; lfo.frequency.value = 38; lg.gain.value = 120;
    lfo.connect(lg); lg.connect(o.frequency); o.connect(g); g.connect(ctx.destination);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.05, t + 0.02); g.gain.setValueAtTime(0.05, t + 0.32); g.gain.linearRampToValueAtTime(0, t + 0.4);
    o.start(t); lfo.start(t); o.stop(t + 0.45); lfo.stop(t + 0.45);
  }
  function play(ev) {
    if (!on || !ctx || !P || (P.o.mode !== 'live' && (P.paused || localSpeed > 2))) return;
    if (ctx.state === 'suspended') ctx.resume();
    const big = /TOUCHDOWN|PICK SIX|RETURN TD/.test(ev.banner || '');
    const gain = ev.post && ev.pre && ev.pre.poss === ev.post.poss ? ev.post.ball - ev.pre.ball : 0;
    if (ev.banner === 'FINAL') roar(1, P.stage==='bowl'?7:3);
    else if (big) roar(1, 4.5);
    else if (ev.tags.includes('TO') || ev.banner === 'SAFETY' || ev.banner === 'FIELD GOAL') roar(0.7, 3);
    else if (gain >= 20 || ev.tags.includes('2PT')) roar(0.5, 2.4);
    if (ev.tags.includes('FLAG') || ev.tags.includes('TIMEOUT') || ev.kind === 'period' || /incomplete|ran ob|out of bounds/.test(ev.text) || ev.scoring != null) whistle();
  }
  function icon() {
    const b = $('#btnSound');
    b.classList.toggle('on', on);
    b.title = 'Sound effects (' + (on ? 'on' : 'off') + ')';
    b.innerHTML = on
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="m22 9-6 6"/><path d="m16 9 6 6"/></svg>';
  }
  function toggle() {
    on = !on; store.set('ifl-sound', on);
    if (on) { init(); if (ctx && ctx.state === 'suspended') ctx.resume(); startBed(); whistle(); } else stopBed();
    icon();
  }
  // browsers only allow audio after a click: arm it on the first interaction if sound was left on
  document.addEventListener('pointerdown', () => { if (on && !ctx) { init(); startBed(); } }, { once: true });
  function beep(f, len, vol) {
    const t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = f; o.connect(g); g.connect(ctx.destination);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0005, t + len);
    o.start(t); o.stop(t + len + 0.05);
  }
  const live = () => on && ctx && P && !(P.o.mode !== 'live' && P.paused);
  function tick() { if (live()) { if (ctx.state === 'suspended') ctx.resume(); beep(880, 0.18, 0.06); } }
  function kick() { if (live()) { whistle(); roar(0.55, 3); } }
  return { play, toggle, icon, tick, kick };
})();
$('#btnSound').onclick = () => Sound.toggle();
Sound.icon();

// ---------------------------------------------------------------- theme toggle
function applyTheme(t) {
  if (t) document.documentElement.setAttribute('data-theme', t); else document.documentElement.removeAttribute('data-theme');
  const dark = t === 'dark' || (!t && matchMedia('(prefers-color-scheme: dark)').matches);
  $('#btnTheme').innerHTML = dark
    ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
  if (P) renderWP();
}
$('#btnTheme').onclick = () => {
  const cur = document.documentElement.getAttribute('data-theme');
  const dark = cur === 'dark' || (!cur && matchMedia('(prefers-color-scheme: dark)').matches);
  const next = dark ? 'light' : 'dark';
  store.set('ifl-theme', next); applyTheme(next);
};
applyTheme(store.get('ifl-theme') || 'dark');
$('#brandHome').onclick = e => { e.preventDefault(); showView(NET.online ? 'home' : 'game'); };

function chipHTML(ev) {
  const order = ['TD', 'FG', 'SAFETY', '2PT', 'TO', 'DOWNS', 'MISS', 'FLAG', 'INJ', 'TIMEOUT', 'ONSIDE'];
  return ev.tags.filter((t, i, a) => order.includes(t) && a.indexOf(t) === i).map(t => `<span class="chip ${t === '2PT' ? 'c2PT' : t}">${t === 'TO' ? 'TURNOVER' : t}</span>`).join('');
}
function addLog(ev) { /* play-by-play is rendered from game.events, grouped by drive */ }

// ---------------------------------------------------------------- broadcast bar
function renderBar() {
  const bar = $('#bcast');
  if (!NET.online) {
    bar.innerHTML = `<span class="pill replay">Exhibition</span><span class="lbl2">${P ? esc(teamById(P.o.away).full + ' @ ' + teamById(P.o.home).full) : ''}</span><span class="spacer"></span><span class="muted">League mode is off: start the server (node server.js) to get live broadcasts, seasons and history.</span>`;
    return;
  }
  const lg = liveGame(), ng = nextGame(), st = NET.state;
  let h = '';
  if (P && P.o.mode === 'live') {
    const sg = seasonGames().find(g => g.gid === P.o.gid);
    const isLive = lg && lg.gid === P.o.gid;
    const pre = sg && serverNow() < sg.airStart;
    h += `<span class="pill ${isLive && !pre ? 'live' : pre ? 'next' : 'final'}">${isLive && !pre ? 'Live' : pre ? 'Up next' : 'Final'}</span>`;
    h += `<span class="lbl2">${esc(P.o.label || '')}</span>`;
    if (!isLive && ng && ng.gid !== P.o.gid) h += `<span class="muted">Next: ${esc(teamById(ng.away).abbr)} @ ${esc(teamById(ng.home).abbr)} · ${fmtWhen(ng.airStart)} (in ${fmtIn(ng.airStart - serverNow())})</span>`;
  } else if (P) {
    h += `<span class="pill replay">${P.o.mode === 'exh' ? 'Exhibition' : 'Replay'}</span><span class="lbl2">${esc(P.o.label || '')}</span>`;
    h += `<span class="spacer"></span>`;
    if (lg) h += `<span class="pill live">Live</span><span>${esc(teamById(lg.away).abbr)} @ ${esc(teamById(lg.home).abbr)}</span>`;
    if(lg||ng||lastFinished()) h += `<button class="btn primary" id="btnBackLive">${lg ? 'Watch live' : 'Back to broadcast'}</button>`;
  }
  if (!P || P.o.mode === 'live') {
    if (st.settings.paused) h += `<span class="spacer"></span><span class="muted">Broadcast schedule is paused by the admin.</span>`;
    else if (!ng && !lg && st.season && st.season.champion) h += `<span class="spacer"></span><span class="muted">Season ${st.season.number} is over. ${st.nextSeasonAt ? 'Season ' + (st.season.number + 1) + ' starts ' + fmtWhen(st.nextSeasonAt) + '.' : 'The next season starts when the admin begins it.'}</span>`;
  }
  if (bar._last === h) return;
  bar._last = h; bar.innerHTML = h;
  const b = $('#btnBackLive'); if (b) b.onclick = () => { followLive = true; syncLive(true); };
}

// ---------------------------------------------------------------- scores ticker (this week's slate)
function renderTicker() {
  const bar = $('#ticker'), box = $('#tickerIn');
  const games = seasonGames();
  if (!NET.online || !games.length) { bar.classList.add('hide'); return; }
  const n = serverNow(), lg = liveGame(), ng = nextGame();
  const focus = lg || ng || lastFinished();
  if (!focus) { bar.classList.add('hide'); return; }
  const slate = games.filter(g => g.week === focus.week).sort((a, b) => (a.airStart || 0) - (b.airStart || 0));
  const label = focus.playoff ? 'Playoffs' : 'Week ' + focus.week;
  let h = `<div class="lab">${label}</div>`;
  for (const g of slate) {
    const A = teamById(g.away), H = teamById(g.home);
    const onAir = g.airStart != null && g.airStart <= n && n < g.airStart + g.dur;
    let sc = null, st;
    if (onAir) {
      const ls = liveState(g);
      sc = ls ? ls.score : null;
      st = `<div class="st live">Live${ls && ls.n && !ls.over ? ' · ' + qLabel(ls.qtr) : ''}</div>`;
    } else if (g.result) { sc = g.result.score; st = `<div class="st">Final${g.result.ot ? '/OT' : ''}</div>`; }
    else st = `<div class="st">${g.airStart ? fmtWhen(g.airStart).replace('Today ', '').replace('Tomorrow', 'Tmrw') : 'TBD'}</div>`;
    const done = g.result && !onAir;
    const aw = done && sc[1] > sc[0], hw = done && sc[0] > sc[1];
    h += `<button class="tk${P && P.o.gid === g.gid ? ' cur' : ''}" data-gid="${g.gid}">
      <span class="tm${done && !aw ? ' lose' : ''}">${sw(A, 18)}${A.abbr}</span><span class="sc">${sc ? sc[1] : ''}</span>
      <span class="tm${done && !hw ? ' lose' : ''}">${sw(H, 18)}${H.abbr}</span><span class="sc">${sc ? sc[0] : ''}</span>${st}</button>`;
  }
  bar.classList.remove('hide');
  if (box._last === h) return;
  box._last = h; box.innerHTML = h;
  box.querySelectorAll('.tk').forEach(b => b.onclick = () => {
    const g = seasonGames().find(x => x.gid === b.dataset.gid); if (!g) return;
    const on = g.airStart != null && g.airStart <= serverNow() && serverNow() < g.airStart + g.dur;
    if (on) { followLive = true; showView('game'); syncLive(true); }
    else if (g.result) watchLocal(g, 'replay', `Season ${NET.state.season.number} · ${gameLabel(g)} · ${teamById(g.away).abbr} @ ${teamById(g.home).abbr}`);
    else { selWeek = g.week; showView('season'); }
  });
}

// pick what the Live tab should show when following the broadcast
function syncLive(force) {
  if (!NET.online || !followLive) return;
  const lg = liveGame();
  let target = lg;
  if (!target) {
    const lf = lastFinished(), ng = nextGame();
    if (lf && serverNow() - (lf.airStart + lf.dur) < 3 * 60000) target = lf;
    else target = ng || lf;
  }
  if (!target) return;
  if (!force && P && P.o.mode === 'live' && P.o.gid === target.gid && P.o.airStart === target.airStart) return;
  const sn = NET.state.season.number;
  loadPlayer({ mode: 'live', gid: target.gid, home: target.home, away: target.away, seed: target.seed, simVersion:target.simVersion, playoff: target.playoff, airStart: target.airStart, out: target.out, venue: target.venue, rosters: NET.state.season.rosters,
    label: `Season ${sn} · ${gameLabel(target)} · ${teamById(target.away).abbr} @ ${teamById(target.home).abbr}` });
}

// ---------------------------------------------------------------- local controls (replay / exhibition)
function updateButtons() {
  const local = P && P.o.mode !== 'live';
  const over = !P || P.done;
  const playing=!!(P && !P.paused && !over), play=$('#btnPlay');
  play.setAttribute('aria-label', playing?'Pause':'Play');
  play.title=play.getAttribute('aria-label')+' (Space)';
  play.querySelector('path').setAttribute('d',playing?'M6 4h4v16H6zM14 4h4v16h-4z':'M7 4v16l13-8z');
  $('#btnPlay').disabled = !local || over; $('#btnStep').disabled = !local || over; $('#btnSimEnd').disabled = !local || over;
  $('#btnPrev').disabled = !local || P.idx === 0; $('#btnVideo').disabled = !local;
  if (over) $('#eta').textContent = '';
}

// ---------------------------------------------------------------- replay scrubber (replays and exhibitions)
// One step per play. Going forward applies the plays quietly; going back rebuilds the game from kickoff (the game
// state only moves forward) and then catches up quietly, reusing the same simulation, so it is quick either way.
const Scrub = (() => {
  const box = $('#scrubber'), input = $('#scrub'), marks = $('#scrubMarks'), info = $('#scrubInfo');
  let dragging = false, want = null, rq = 0, hovering = false;
  const isLocal = () => P && P.o.mode !== 'live';
  function setup() {
    box.classList.toggle('hide', !isLocal());
    if (!isLocal()) return;
    const evs = P.full.events, N = P.N, pct = i => (i / N * 100).toFixed(3) + '%';
    let h = '';
    for (let i = 1; i < N; i++) if (evs[i].pre.qtr > evs[i - 1].pre.qtr) h += `<i class="q" style="left:${pct(i)}"><b>${evs[i].pre.qtr <= 4 ? 'Q' + evs[i].pre.qtr : 'OT'}</b></i>`;
    evs.forEach((e, i) => { if (e.scoring != null) h += `<i class="s" style="left:${pct(i + 1)};background:${P.full.teams[e.scoring].colors[0]}" title="${esc(e.text)}"></i>`; });
    marks.innerHTML = h;
    input.max = N;
    sync();
  }
  function describe(n) { // the situation once n plays have aired
    const ev = n ? P.full.events[n - 1] : null, st = ev ? ev.post : P.full.events[0].pre, H = P.full.teams[0], A = P.full.teams[1];
    const when = !ev ? 'Kickoff' : st.over ? 'Final' + (st.qtr >= 5 ? '/OT' : '') : `${st.qtr <= 4 ? qLabel(st.qtr) : 'OT'} ${fmt(st.clock)}`;
    const next = P.full.events[n];
    if(!hovering&&!dragging)return `<span>Play <b>${n}</b> / ${P.N}</span>`;
    return `<span><b>${when}</b>${next && next.preText ? ' · ' + esc(next.preText) : ''}</span><span>${A.abbr} <b>${st.score[1]}</b> – <b>${st.score[0]}</b> ${H.abbr} · play ${n} of ${P.N}</span>`;
  }
  const setPos = n => { input.value = n; input.style.setProperty('--pct', (P.N ? n / P.N * 100 : 0) + '%'); };
  const paint = (n, preview) => { info.innerHTML = describe(n); info.classList.toggle('preview', !!preview); };
  function sync() { if (!isLocal() || dragging) return; setPos(P.idx); if (!hovering) paint(P.idx); $('#btnPrev').disabled = P.idx === 0; }
  function seekTo(n) {
    if (!isLocal()) return;
    n = Math.max(0, Math.min(P.N, Math.round(n)));
    const paused = P.paused, mid = P.began === P.idx && P.idx < P.N; // a play is part-way through its animation
    if (n < P.idx || (n === P.idx && mid)) loadPlayer(P.o, P); // back: start again from kickoff with the same game
    P.introDone = true; P.kicked = true; P.seeking = true;
    Presentation.stop(); P.outroUntil=0;
    clearCountdown(); ['#banner', '#gLow', '#gFd'].forEach(id => $(id).classList.remove('show'));
    if (P.ov) setOverlay(null);
    while (P.idx < n) completeNext(false);
    P.seeking = false;
    const prev = n ? P.tl[n - 1] : null;
    P.vt = prev ? prev.start + prev.pre + prev.act : 0; // just after that play, before the next one starts
    P.wall = performance.now(); P.paused = paused; P.done = false;
    renderBox(); renderWP(); updateButtons();
    if (!dragging) sync(); else { setPos(n); paint(n); }
  }
  // while dragging, seek at most once per frame (raf() also has a timer fallback for background tabs)
  const queue = n => { want = n; if (!rq) rq = raf(() => { rq = 0; seekTo(want); }); };
  const flush = () => { if (rq) { caf(rq); rq = 0; seekTo(want); } };
  input.addEventListener('pointerdown', () => { dragging = true; hovering = false; });
  input.addEventListener('input', () => {
    const n = +input.value; input.style.setProperty('--pct', (n / P.N * 100) + '%'); paint(n);
    if (dragging) queue(n); else seekTo(n); // keyboard / click: jump right away
  });
  const release = () => { if (!dragging && !rq) return; dragging = false; flush(); sync(); };
  input.addEventListener('change', release); window.addEventListener('pointerup', release);
  // hovering the track previews where a click would land
  const track = input.parentNode;
  track.addEventListener('pointermove', e => {
    if (!isLocal() || dragging || e.pointerType !== 'mouse') return;
    const r = marks.getBoundingClientRect(), f = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width))); // measured, so it stays right when fullscreen scales the slider
    hovering = true; paint(Math.round(f * P.N), true);
  });
  track.addEventListener('pointerleave', () => { hovering = false; sync(); });
  return { setup, sync, seekTo };
})();
$('#btnPrev').onclick = () => { if (P && P.o.mode !== 'live') Scrub.seekTo(P.idx - 1); }; // back one play: it airs again from there
// click a play in the play-by-play to jump there (replays and exhibitions)
$('#log').addEventListener('click', e => {
  const pl = e.target.closest('.pl[data-n]');
  if (pl && P && P.o.mode !== 'live') Scrub.seekTo(+pl.dataset.n);
});
$('#btnPlay').onclick = () => { if (!P || P.o.mode === 'live') return; vtime(); P.paused = !P.paused; P.wall = performance.now(); updateButtons(); };
$('#btnStep').onclick = () => {
  if (!P || P.o.mode === 'live' || P.done) return;
  vtime();
  const sg = P.tl[P.idx]; if (!sg) return;
  const endAct = sg.start + sg.pre + sg.act;
  P.vt = P.vt < sg.start ? sg.start : Math.max(P.vt, endAct);
};
$('#btnSimEnd').onclick = () => {
  if (!P || P.o.mode === 'live' || P.done) return;
  // land on the final whistle so the winning animation still plays; cancel any intro/countdown in progress
  const last = P.tl[P.N - 1];
  P.vt = Math.max(P.vt, last.start + last.pre + last.act);
  P.introDone = true; P.kicked = true;
  Presentation.stop(); P.outroUntil=0;
  clearCountdown();
  if (P.ov === 'pre') setOverlay(null);
  P.paused = false; updateButtons();
};
document.querySelectorAll('#speed button').forEach(b => {
  b.classList.toggle('on', +b.dataset.s === localSpeed);
  b.onclick = () => { if (P) vtime(); localSpeed = +b.dataset.s; document.querySelectorAll('#speed button').forEach(x => x.classList.toggle('on', x === b)); store.set('ifl-speed2', localSpeed); };
});
document.addEventListener('keydown', e => {
  if (view!=='game'||$('#exh').open||/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
  if (e.code === 'Space' && e.target.closest('button')) return;
  if (e.code === 'Space' && P && P.o.mode !== 'live') { e.preventDefault(); $('#btnPlay').click(); }
  if (e.code === 'ArrowRight') $('#btnStep').click();
  if (e.code === 'ArrowLeft' && view === 'game') $('#btnPrev').click();
});
// ---------------------------------------------------------------- download replay video
// The video is rendered in the browser (see video.js, loaded only when this is first opened): it replays the same game frame
// by frame, faster than real time, and writes an MP4. An admin can also save the result on the server for everybody.
const VideoUI = (() => {
  const dlg = $('#videoDlg'), byId = id => document.getElementById(id);
  let abortCtl = null, busy = false, blobUrl = null, presets = [], job = null, wakeLock = null;
  const loadLib = () => window.IFLVideo ? Promise.resolve() : new Promise((res, rej) => { const el2 = document.createElement('script'); el2.src = (window.IFL_BOOT && IFL_BOOT.video) || 'video.js'; el2.onload = res; el2.onerror = () => rej(new Error('Could not load the video exporter.')); document.head.appendChild(el2); });
  const mb = n => n <= 0 ? '0 MB' : n >= 1e9 ? (n / 1e9).toFixed(2) + ' GB' : Math.max(1, Math.round(n / 1e6)) + ' MB';
  const clock = sec => { sec = Math.max(0, Math.round(sec)); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); };
  const say = (text, kind) => { const m = byId('vMsg'); m.className = 'msg' + (kind ? ' ' + kind : ''); m.innerHTML = text || ''; };
  function jobFromPlayer() {
    const o = P.o, sn = (/^Season (\d+)/.exec(o.label || '') || [])[1];
    return { gid: o.gid, home: o.home, away: o.away, seed: o.seed, simVersion:o.simVersion, playoff: !!o.playoff, out: o.out || [], venue: o.venue, rosters: o.rosters || curRosters(), stage: P.stage, logos: LOGOS, conferenceLogo: LeagueView.logoSrc(LeagueView.gameCode(o.gid)),
      caption: o.mode === 'exh' ? 'Exhibition' : (o.label || '').split(' · ').slice(0, 2).join(' · '), seasonLabel: sn ? 'Season ' + sn : '', season: o.mode === 'exh' || !o.gid || !sn ? null : +sn };
  }
  function fileName(preset) {
    const a = teamById(job.away).abbr, h = teamById(job.home).abbr;
    return job.season ? `IFL-S${job.season}-${job.gid}-${a}-at-${h}-${preset.id}.mp4` : `IFL-exhibition-${a}-at-${h}-${preset.id}.mp4`;
  }
  function pick() { return presets.find(p => p.id === byId('vQuality').value) || presets[0]; }
  function showEstimate() {
    const p = pick(); if (!p) { byId('vEst').textContent = ''; return; }
    const e = IFLVideo.estimate(job, p);
    byId('vEst').innerHTML = `About <b>${clock(e.seconds)}</b> of video (${p.width}×${p.height}, ${p.fps} fps, ${esc(p.codecName)}). Up to roughly ${mb(e.bytes)}, usually well under that. It renders much faster than real time (a whole game usually takes under a minute).<br>Encoder: <b>${p.hardware ? esc(p.encoder) : 'software (CPU)'}</b>${p.hardware ? '' : byId('vEnc').value === 'software' ? '' : ' · this computer has no graphics-card encoder for this quality, so it uses the processor and takes longer'}.`;
  }
  function setBusy(on) {
    busy = on; exportBusy = on; document.documentElement.classList.toggle('exporting', on);
    if (!on && P) P.wall = performance.now(); // the player picks up from here, it does not jump ahead by the time spent rendering
    byId('vForm').classList.toggle('hide', on); byId('vSaved').classList.add('hide');
    byId('vProg').classList.toggle('hide', !on); byId('vStart').classList.toggle('hide', on);
    byId('vCancel').textContent = on ? 'Cancel' : 'Close';
    window.onbeforeunload = on ? () => 'A video is still being made.' : null;
    if (on) { try { if (navigator.wakeLock) navigator.wakeLock.request('screen').then(l => { wakeLock = l; }).catch(() => {}); } catch (e) {} }
    else { try { if (wakeLock) wakeLock.release(); } catch (e) {} wakeLock = null; }
  }
  function progress(pct, text) { byId('vFill').style.width = pct.toFixed(1) + '%'; byId('vProgTxt').textContent = text; }
  function upload(blob, info, preset) {
    return new Promise((res, rej) => {
      const x = new XMLHttpRequest(), q = `w=${info.width}&h=${info.height}&fps=${info.fps}&seconds=${info.seconds.toFixed(2)}&codec=${encodeURIComponent(info.codec)}`;
      x.open('PUT', `/api/admin/video/${job.season}/${encodeURIComponent(job.gid)}?${q}`);
      x.setRequestHeader('X-Admin-Key', adminKey || ''); x.setRequestHeader('Content-Type', 'video/mp4');
      x.upload.onprogress = e => { if (e.lengthComputable) progress(e.loaded / e.total * 100, `Saving on the server… ${mb(e.loaded)} of ${mb(e.total)}`); };
      x.onload = () => { let j = {}; try { j = JSON.parse(x.responseText); } catch (e) {} if (x.status === 200) res(j); else rej(new Error(j.error || 'The server said no (' + x.status + ').')); };
      x.onerror = () => rej(new Error('The upload to the server failed (connection lost).'));
      x.send(blob);
    });
  }
  async function start() {
    const preset = pick(); if (!preset || busy) return;
    store.set('ifl-vq', preset.id); store.set('ifl-cfr', byId('vCfr').checked ? '1' : '');
    const wantSave = byId('vSave').checked && !byId('vSaveRow').classList.contains('hide');
    abortCtl = new AbortController(); say(''); setBusy(true); progress(0, 'Getting ready…');
    try {
      const r = await IFLVideo.exportVideo(Object.assign({}, job, { preset, constantFrameRate: byId('vCfr').checked, encoder: byId('vEnc').value, signal: abortCtl.signal, onProgress: p => progress(p.frame / p.frames * 100, `Rendering ${Math.round(p.frame / p.frames * 100)}% · ${clock(p.rendered)} of ${clock(p.seconds)} · ${Math.round(p.fps)} frames/s · about ${p.eta < 90 ? Math.max(1, Math.round(p.eta)) + ' s' : clock(p.eta)} left · ${mb(p.bytes)}`) }));
      if (blobUrl) URL.revokeObjectURL(blobUrl);
      blobUrl = URL.createObjectURL(r.blob);
      const name = fileName(preset), a = document.createElement('a'); a.href = blobUrl; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      progress(100, ''); byId('vProg').classList.add('hide');
      let msg = `Done: <b>${esc(name)}</b> (${mb(r.blob.size)}, ${clock(r.info.seconds)}, ${esc(r.info.codec)}, made by ${esc(r.info.encoder)}). It should be in your downloads. <a href="${blobUrl}" download="${esc(name)}">Download it again</a>.`;
      say(msg, 'ok');
      if (wantSave) {
        byId('vProg').classList.remove('hide'); progress(0, 'Saving on the server…');
        try { await upload(r.blob, r.info, preset); say(msg + ' It is now saved on the server too: everyone can download it, and the API serves it.', 'ok'); }
        catch (e) { say(msg + ' <span class="msg err">Saving it on the server failed: ' + esc(e.message) + '</span>', 'ok'); }
        byId('vProg').classList.add('hide');
      }
    } catch (e) {
      byId('vProg').classList.add('hide');
      say(e && e.name === 'AbortError' ? 'Cancelled.' : esc((e && e.message) || 'The video could not be made.'), e && e.name === 'AbortError' ? '' : 'err');
    } finally { setBusy(false); byId('vForm').classList.remove('hide'); byId('vCancel').textContent = 'Close'; }
  }
  // The encoder choice: the graphics card's video engine (NVIDIA NVENC, Intel Quick Sync, AMD AMF) when there is one, or the processor.
  async function fillEncoders() {
    const sel = byId('vEnc'), auto = await IFLVideo.availablePresets('auto'), hw = auto.find(p => p.hardware), want = store.get('ifl-enc') || 'auto';
    sel.innerHTML = (hw ? `<option value="auto">Graphics card: ${esc(hw.encoder)} (fastest)</option>` : '<option value="auto">Automatic (this computer has no graphics-card encoder, so the processor is used)</option>') + '<option value="software">Processor (software, slower)</option>';
    sel.value = want === 'software' ? 'software' : 'auto';
  }
  async function reloadPresets() { // the encoder changed: which qualities can it do?
    const keep = byId('vQuality').value; byId('vStart').disabled = true;
    try { presets = await IFLVideo.availablePresets(byId('vEnc').value); } catch (e) { presets = []; }
    if (!presets.length) { byId('vQuality').innerHTML = '<option>Not available</option>'; byId('vEst').textContent = ''; say('This encoder cannot make video in any of the supported qualities. Choose another encoder.', 'err'); return; }
    say(''); byId('vQuality').innerHTML = presets.map(p => `<option value="${p.id}">${p.label}</option>`).join('');
    byId('vQuality').value = presets.some(p => p.id === keep) ? keep : (presets.find(p => p.id === IFLVideo.DEFAULT_PRESET) || presets[presets.length - 1]).id;
    byId('vStart').disabled = false; showEstimate();
  }
  async function open() {
    if (!P || P.o.mode === 'live' || busy) return;
    job = jobFromPlayer();
    const A = teamById(job.away), H = teamById(job.home);
    byId('vGame').textContent = `${A.abbr} @ ${H.abbr}`;
    say(''); byId('vSaved').classList.add('hide'); byId('vProg').classList.add('hide'); byId('vForm').classList.remove('hide'); byId('vStart').classList.remove('hide'); byId('vStart').disabled = true; byId('vCancel').textContent = 'Close';
    byId('vSaveRow').classList.toggle('hide', !(adminKey && job.season && job.gid)); byId('vSave').checked = false;
    byId('vQuality').innerHTML = '<option>Checking what this computer can encode…</option>'; byId('vEst').textContent = '';
    if (!dlg.open) dlg.showModal();
    if (!window.isSecureContext || typeof VideoEncoder === 'undefined') {
      byId('vQuality').innerHTML = '<option>Not available</option>';
      say(!window.isSecureContext ? 'Video export needs a secure connection (https://, or http://localhost). Open the site over https to use it.' : 'This browser cannot encode video. Use a current Chrome, Edge, Safari or Firefox.', 'err'); return;
    }
    try { await loadLib(); await fillEncoders(); presets = await IFLVideo.availablePresets(byId('vEnc').value); } catch (e) { say(esc(e.message), 'err'); return; }
    if (!presets.length) { byId('vQuality').innerHTML = '<option>Not available</option>'; say('This computer cannot encode video in any of the supported formats.', 'err'); return; }
    const want = store.get('ifl-vq') || IFLVideo.DEFAULT_PRESET;
    byId('vQuality').innerHTML = presets.map(p => `<option value="${p.id}">${p.label}</option>`).join('');
    byId('vQuality').value = presets.some(p => p.id === want) ? want : (presets.find(p => p.id === IFLVideo.DEFAULT_PRESET) || presets[presets.length - 1]).id;
    byId('vCfr').checked = !!store.get('ifl-cfr');
    byId('vStart').disabled = false; showEstimate();
    // already saved on the server? then there is nothing to render
    if (job.season && job.gid) {
      try {
        const r = await fetch(`/api/v1/videos?season=${job.season}&limit=500`, { cache: 'no-store' }), list = r.ok ? (await r.json()).videos : [], me = list.find(x => x.game.toUpperCase() === String(job.gid).toUpperCase());
        if (me && !busy && dlg.open) {
          const box = byId('vSaved');
          box.innerHTML = `A video of this game is already saved on the server (${mb(me.bytes)}, ${me.height}p${me.fps}). <a href="${me.downloadUrl}" download>Download it now</a>, or render a new one below.`; box.classList.remove('hide');
        }
      } catch (e) {}
    }
  }
  function close() { if (busy && abortCtl) abortCtl.abort(); if (dlg.open) dlg.close(); }
  byId('vQuality').onchange = showEstimate; byId('vEnc').onchange = () => { store.set('ifl-enc', byId('vEnc').value); reloadPresets(); }; byId('vStart').onclick = start; byId('vX').onclick = close;
  byId('vCancel').onclick = () => { if (busy && abortCtl) abortCtl.abort(); else close(); };
  dlg.addEventListener('close', () => { if (busy && abortCtl) abortCtl.abort(); if (blobUrl) { const u = blobUrl; blobUrl = null; setTimeout(() => URL.revokeObjectURL(u), 60000); } });
  dlg.addEventListener('cancel', e => { if (busy) { e.preventDefault(); } }); // Esc while rendering does nothing: use Cancel
  return { open };
})();
$('#btnVideo').onclick = () => VideoUI.open();

function watchLocal(g, mode, label, rosters) {
  followLive = false;
  showView('game');
  loadPlayer({ mode, gid: g.gid, home: g.home, away: g.away, seed: g.seed, simVersion:g.simVersion, playoff: !!g.playoff, out: g.out || [], venue: g.venue || undefined, rosters: rosters || curRosters(), label });
  P.paused = false; P.wall = performance.now(); updateButtons();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// exhibition
const selH = $('#selHome'), selA = $('#selAway');
T.forEach(t => { selH.append(el('option', { value: t.id }, esc(t.full))); selA.append(el('option', { value: t.id }, esc(t.full))); });
selH.value = 'KYL'; selA.value = 'ARG';
$('#newMatch').onclick = () => $('#exh').showModal();
$('#exh').onclick = e => {
  if(e.target!==e.currentTarget)return;
  const r=e.target.getBoundingClientRect();
  if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)e.target.close();
};
async function showcase() {
  selH.value = 'KYL'; selA.value = 'ARG';
  $('#seed').value = '2';
  if (!$('#view3').disabled) await changeView(true);
  $('#btnNew').click();
  if (P.paused) $('#btnPlay').click();
  $('#board').scrollIntoView({block:'start',behavior:'instant'});
}
$('#showcase').onclick = () => showcase();
if (store.get('ifl-spatial') !== '2d') changeView(true);
$('#bowlFinish').onclick = () => {
  if (selH.value===selA.value) { alert('Pick two different teams.'); return; }
  $('#exh').close();
  watchLocal({home:selH.value,away:selA.value,seed:$('#seed').value.trim()||'2',
    gid:'P-F',playoff:true,simVersion:IFL.seasonSimulation()},'exh','Exhibition · IFL Bowl');
  $('#btnSimEnd').click();
  $('#board').scrollIntoView({block:'start',behavior:'instant'});
};
$('#btnNew').onclick = () => {
  if (selH.value === selA.value) { alert('Pick two different teams.'); return; }
  $('#exh').close();
  const seed = $('#seed').value.trim() || String(Math.floor(Math.random() * 1e9));
  $('#seed').value = seed;
  watchLocal({ home: selH.value, away: selA.value, seed, simVersion:IFL.seasonSimulation() }, 'exh', `${teamById(selA.value).abbr} @ ${teamById(selH.value).abbr} · seed ${seed}`);
};

// ---------------------------------------------------------------- gamecast tabs
let gcTab = 'cast', boxSide = 1, pbpOpenAll = false;
const pbpOpen = new Set();
document.querySelectorAll('#gcTabs button').forEach(b => b.onclick = () => {
  gcTab = b.dataset.g;
  document.querySelectorAll('#gcTabs button').forEach(x => {
    x.classList.toggle('on', x === b);
    x.setAttribute('aria-pressed',String(x===b));
  });
  for (const k of ['cast', 'box', 'pbp', 'stats']) $('#gc-' + k).classList.toggle('hide', k !== gcTab);
  renderBox();
  if (gcTab === 'cast') renderWP();
});
$('#pbpToggle').onclick = () => { pbpOpenAll = !pbpOpenAll; pbpOpen.clear(); $('#pbpToggle').textContent = pbpOpenAll ? 'Collapse all' : 'Expand all'; renderPBP(); };

// which drive each event belongs to (index into game.drives; -1 = between drives)
function tagDrive(ev, drivesBefore) {
  if (ev.kind === 'period' || (ev.kind === 'info' && !game.drive)) { ev.drv = -1; return; }
  const n = game.drives.length;
  if (n > drivesBefore) ev.drv = n - 1;            // this play ended a drive
  else if (game.drive) ev.drv = n;                  // drive in progress
  else ev.drv = n - 1;                              // e.g. extra point after a TD
}
function driveObj(i) {
  if (i < game.drives.length) return game.drives[i];
  return game.drive ? Object.assign({}, game.drive, { result: null, top: game.ts[game.drive.team].top - game.drive.top0 }) : null;
}

function linescore() {
  const g = game, nq = g.qtr > 4 ? 5 : 4;
  const hdr = ['1', '2', '3', '4'].concat(nq > 4 ? ['OT'] : []);
  const row = i => { const t = g.teams[i]; const q = g.qs[i]; const cells = [0, 1, 2, 3].map(k => q[k] || 0); if (nq > 4) cells.push(q[4] || 0); return `<tr><td class="l"><span class="tcell">${crest(t, 22)} ${t.abbr}</span></td>${cells.map(c => `<td>${c}</td>`).join('')}<td><b>${g.score[i]}</b></td></tr>`; };
  return `<table class="t"><tr><th></th>${hdr.map(h => `<th>${h}</th>`).join('')}<th>T</th></tr>${row(1)}${row(0)}</table>`;
}
function renderLeadersBox() {
  const g = game, A = g.teams[1], H = g.teams[0];
  const best = (ti, key) => { let b = null; for (const p of g.teams[ti].players) { const s = g.ps[p.id]; if (s && (s[key] || 0) > 0 && (!b || s[key] > b.s[key])) b = { p, s }; } return b; };
  const cats = [
    ['Passing Yards', 'py', s => `<b>${s.py}</b> YDS · ${s.pc}/${s.pa}${s.ptd ? ' · ' + s.ptd + ' TD' : ''}${s.pint ? ' · ' + s.pint + ' INT' : ''}`],
    ['Rushing Yards', 'ry', s => `<b>${s.ry}</b> YDS · ${s.ra} CAR${s.rtd ? ' · ' + s.rtd + ' TD' : ''}`],
    ['Receiving Yards', 'recy', s => `<b>${s.recy}</b> YDS · ${s.rec} REC${s.rectd ? ' · ' + s.rectd + ' TD' : ''}`],
    ['Tackles', 'tk', s => `<b>${s.tk}</b> TKL${s.sacks ? ' · ' + s.sacks + ' SACK' : ''}${s.ints ? ' · ' + s.ints + ' INT' : ''}`],
  ];
  const cell = (ti, key, f, right) => { const b = best(ti, key), t = g.teams[ti]; return b ? `<div class="p${right ? ' r' : ''}">${crest(t, 26)}<div style="min-width:0"><div class="n">${esc(b.p.short)}</div><div class="s">${f(b.s)}</div></div></div>` : `<div class="p${right ? ' r' : ''} muted" style="font-size:12px">—</div>`; };
  if (!Object.keys(g.ps).length) { $('#leadersBox').innerHTML = `<div class="empty">Game leaders appear after kickoff.</div>`; return; }
  $('#leadersBox').innerHTML = `<div style="display:flex;justify-content:space-between;padding-top:8px;font-weight:900;font-size:12px"><span class="tcell">${A.abbr}</span><span class="tcell">${H.abbr}</span></div>` +
    cats.map(([n, k, f]) => `<div class="cat">${n}</div><div class="pair">${cell(1, k, f)}${cell(0, k, f, true)}</div>`).join('');
}
function renderScoring() {
  // ESPN-style: the try after a touchdown is folded into the touchdown line
  const g = game, items = [];
  g.events.forEach((e, i) => {
    if (e.kind === 'pat') {
      const last = items[items.length - 1], prev = g.events[i - 1];
      if (last && prev && last.ev === prev) {
        const two = /TWO-POINT/.test(e.text), ok = e.scoring != null;
        const kicker = (e.text.match(/^([A-Z]\. [A-Za-z'-]+)/) || [])[1];
        last.note = two ? `(2-pt conversion ${ok ? 'good' : 'failed'})` : `(${kicker || 'PAT'} kick${ok ? '' : ' failed'})`;
        if (ok) last.post = e.post;
        return;
      }
    }
    if (e.scoring != null) items.push({ ev: e, post: e.post, note: '' });
  });
  $('#scoringBox').innerHTML = items.length ? items.map(({ ev: e, post, note }) => {
    const t = g.teams[e.scoring];
    const what = e.kind === 'pat' ? (/TWO-POINT/.test(e.text) ? '2-Pt Conversion' : 'Extra Point') : e.banner === 'FIELD GOAL' ? 'Field Goal' : e.banner === 'SAFETY' ? 'Safety' : 'Touchdown';
    const txt = e.text.length > 110 ? e.text.slice(0, 107) + '…' : e.text;
    return `<div class="it">${crest(t, 28)}<div style="min-width:0"><div style="font-weight:800">${what} <span class="q">· ${qLabel(e.qtr)} ${fmt(e.post.clock)}</span></div><div class="muted" style="font-size:12px">${esc(txt)} ${esc(note)}</div></div><div class="sc">${post.score[1]}–${post.score[0]}</div></div>`;
  }).join('') : '<p class="muted" style="padding:2px 14px 12px;margin:0">No scoring yet.</p>';
}
function renderDriveBar() {
  const g=game, current=g.drive&&!g.over;
  const d=current?driveObj(g.drives.length):g.drives.findLast(x=>x.result);
  const team=d?g.teams[d.team]:null;
  const start=d?.start??0;
  const end=d?Math.max(0,Math.min(100,current?g.ball:start+d.yds)):0;
  const gain=end>=start;
  const flip=team&&!g.attackRight(d.team);
  const title=current?'Current drive':d?'Last drive':'Kickoff';
  const ticks=Array.from({length:9},(_,i)=>`<text x="${(i+1)*30}" y="15">${Math.min(i+1,9-i)*10}</text>`).join('');
  const down=current&&g.ball+g.togo<100?g.ball+g.togo:null;
  $('#driveBar').innerHTML=`<div class="driveTitle"><h3>${title}</h3>
    ${team?crest(team,24)+team.abbr:''}<span>${esc(d?.result||'')}</span></div>
    ${d?`<div class="driveFacts"><span><b>${d.plays}</b> Play${d.plays===1?'':'s'}</span><span><b>${d.yds}</b> Yards</span><span><b>${fmt(d.top||0)}</b> Time</span></div>`:''}
    <svg class="driveMap" viewBox="0 0 300 58" role="img" aria-label="${d?'Drive from '+esc(d.startSpot)+' for '+d.yds+' yards':'Waiting for kickoff'}">
      <defs><pattern id="yardLines" width="30" height="58" patternUnits="userSpaceOnUse">
        <path d="M0 0V58M15 0v5m0 48v5" stroke="currentColor" opacity=".24"/>
        <path d="M3 47h26" stroke="currentColor" opacity=".45" stroke-dasharray="1 2"/>
      </pattern></defs>
      <rect width="300" height="58" fill="url(#yardLines)"/>${ticks}
      <g transform="${flip?'translate(300 0) scale(-1 1)':''}">
      ${down!=null?`<path d="M${down*3} 0v58" stroke="#f8be3e" stroke-width="2"/>`:''}
      ${d?`<g stroke="${gain?'var(--run)':'#ff775c'}" fill="none" stroke-width="4" stroke-linecap="round">
        <path d="M${start*3} 32H${end*3}"/>
        ${Math.abs(end-start)>3?`<path d="M${end*3+(gain?-6:6)} 26l${gain?6:-6} 6 ${gain?-6:6} 6"/>`:''}
        <circle cx="${start*3}" cy="32" r="3" fill="var(--surface)"/></g>`:'<text x="150" y="36" class="waitKick">Waiting for kickoff</text>'}
      </g>
    </svg>`;
}
function renderPBP() {
  const g = game, box = $('#log'), seekable = !!(P && P.o.mode !== 'live');
  box.classList.toggle('seekable', seekable);
  const groups = []; let cur = null;
  for (const ev of g.events) {
    if (ev.drv == null) continue;
    if (ev.drv < 0) { groups.push({ sep: ev }); cur = null; continue; }
    if (!cur || cur.i !== ev.drv) { cur = { i: ev.drv, evs: [] }; groups.push(cur); }
    cur.evs.push(ev);
  }
  const lastIdx = groups.length ? groups[groups.length - 1].i : null;
  const rows = groups.slice().reverse().map(gr => {
    if (gr.sep) return `<div class="sep">${esc(gr.sep.text)}</div>`;
    const d = driveObj(gr.i); if (!d) return '';
    const t = g.teams[d.team], lastEv = gr.evs[gr.evs.length - 1];
    const open = pbpOpenAll || pbpOpen.has(gr.i) || (gr.i === lastIdx && !g.over);
    const res = d.result || 'In progress';
    const plays = gr.evs.slice().reverse().map(ev => {
      const cls = ev.scoring != null ? 'score' : ev.tags.includes('TO') || ev.tags.includes('DOWNS') ? 'to' : '';
      return `<div class="pl ${cls}" data-n="${ev.id}"${seekable ? ' title="Jump to this play"' : ''}><div class="t">${qLabel(ev.qtr)} ${fmt(ev.clockStart)}</div><div>${ev.preText ? `<div class="s">${esc(ev.preText)}</div>` : ''}${chipHTML(ev)}${esc(ev.text)}</div></div>`;
    }).join('');
    return `<div class="drv${open ? ' open' : ''}" data-i="${gr.i}"><button class="dh">${crest(t, 30)}<div style="min-width:0"><div class="res">${esc(res)}</div><div class="sum">${d.plays} play${d.plays === 1 ? '' : 's'}, ${d.yds} yds, ${fmt(d.top || 0)} · ${qLabel(d.qtr)} ${fmt(d.clock)}</div></div><div class="sc">${lastEv.post.score[1]}–${lastEv.post.score[0]}</div><span class="car">▸</span></button><div class="plays">${plays}</div></div>`;
  }).join('');
  box.innerHTML = rows || '<p class="muted" style="padding:12px 14px;margin:0">No plays yet.</p>';
  box.querySelectorAll('.drv').forEach(dv => dv.querySelector('.dh').onclick = () => {
    const i = +dv.dataset.i;
    if (dv.classList.toggle('open')) pbpOpen.add(i); else pbpOpen.delete(i);
  });
  $('#logCount').textContent = g.events.length + ' plays';
}
function renderTeamStats() {
  const g = game, A = g.teams[1], H = g.teams[0], a = g.ts[1], h = g.ts[0];
  const pct = (c, n) => n ? Math.round(100 * c / n) + '%' : '0%';
  const rows = [
    ['First Downs', x => x.fd], ['Total Yards', x => x.yds], ['Passing Yards', x => x.py - x.sky], ['Rushing Yards', x => x.ry],
    ['Yards per Play', x => +(x.yds / Math.max(1, x.pa + x.ra + x.sk)).toFixed(1)], ['3rd Down', x => x.d3c, x => `${x.d3c}/${x.d3a} (${pct(x.d3c, x.d3a)})`],
    ['Completions', x => x.pc, x => `${x.pc}/${x.pa}`], ['Sacks Allowed', x => x.sk, x => `${x.sk}-${x.sky}`], ['Turnovers', x => x.to],
    ['Penalties', x => x.pen, x => `${x.pen}-${x.peny}`], ['Possession', x => x.top, x => fmt(x.top)],
  ];
  $('#teamStats').innerHTML = `<div class="hdr"><span>${crest(A, 28)} ${A.abbr}</span><span>${H.abbr} ${crest(H, 28)}</span></div>` + rows.map(([n, f, lab]) => {
    const av = f(a), hv = f(h), tot = Math.max(1e-9, Math.abs(av) + Math.abs(hv));
    return `<div class="tsr"><div class="lab"><b>${lab ? lab(a) : av}</b><span>${n}</span><b>${lab ? lab(h) : hv}</b></div>
      <div class="bars"><div><i style="width:${100 * Math.abs(av) / tot}%;background:${A.colors[0]}"></i></div><div><i style="width:${100 * Math.abs(hv) / tot}%;background:${H.colors[0]}"></i></div></div></div>`;
  }).join('');
}
// Use only the incremental game, never the precomputed schedule of future plays.
function renderSnapReview(){
  const view=$('#snapReview');
  view.hidden=game.simVersion<2;
  if(view.hidden)return;
  const ev=game.events.findLast(e=>e.matchup);
  const title='<span class="engineMark">Gamecast 2.0</span>';
  if(!ev){
    view.innerHTML=`<header>${title} Offensive schemes</header><div class="schemes">${[1,0].map(i=>{
      const t=game.teams[i];
      return `<div>${crest(t,32)}<div><b>${esc(t.abbr)}</b><span>${esc(game.staff[i].name)}</span></div></div>`;
    }).join('')}</div>`;
    return;
  }
  const m=ev.matchup,o=ev.pre.poss;
  const label=m.type==='run'?'Run · '+m.lane:ev.kind==='sack'?'Sack':ev.kind==='run'?'Scramble':
    m.target?({med:'Intermediate',short:'Short',deep:'Deep',hail:'Hail Mary'}[m.depth]+' pass'):'Throwaway';
  const player=(i,id)=>{
    const t=game.teams[i],p=t.players.find(x=>x.id===id);
    return `<div class="snapPlayer">${crest(t,34)}<div><b>${esc(p?.short||'Practice squad')}</b>
      <small>${esc(t.abbr)}${p?' · '+esc(p.pos)+' #'+p.num:''} · ${i===o?'Offense':'Defense'}</small></div></div>`;
  };
  const pressure=m.pressure>.58?'Heavy pressure':m.pressure>.27?'Under pressure':'Clean pocket';
  const detail=m.type==='run'?(m.broken?'Broken tackle':m.space>1?'Open lane':m.space<0?'Lane closed':'Contested lane'):
    m.target?Math.max(0,m.space).toFixed(1)+' yd separation':pressure;
  view.innerHTML=`<header>${title}<b>Last matchup</b><time>${qLabel(ev.qtr)} · ${fmt(ev.snapClock)}</time></header>
    <div class="snapDuel">${player(o,m.attacker)}
      <div class="snapRead"><b>${esc(label)}</b><small>${detail} · ${m.blitz?'Blitz':m.type==='run'?'Base defense':m.target?pressure:'Four-man rush'}</small></div>
      ${player(1-o,m.defender)}</div>`;
}
function renderBox() {
  if (!game) return;
  renderSnapReview();
  renderLeadersBox();
  $('#lineScore').innerHTML = linescore();
  renderDriveBar();
  if (gcTab === 'cast') renderScoring();
  else if (gcTab === 'pbp') renderPBP();
  else if (gcTab === 'stats') renderTeamStats();
  else if (gcTab === 'box') {
    const seg = $('#boxTeam');
    seg.innerHTML = [1, 0].map(i => `<button data-i="${i}" class="${boxSide === i ? 'on' : ''}">${game.teams[i].abbr}</button>`).join('');
    seg.querySelectorAll('button').forEach(b => b.onclick = () => { boxSide = +b.dataset.i; renderBox(); });
    const t = game.teams[boxSide];
    $('#box').innerHTML = `<div class="sect" style="font-size:13px">${crest(t, 22)} ${esc(t.full)}</div>` + statTables(game.ps, t.players, t.colors[0], 10);
  }
}
function tableSec(title, color, head, rows) {
  if (!rows.length) return '';
  return `<div class="sect"><span class="sw" style="background:${color}"></span>${title}</div><div class="tblscroll"><table class="t"><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr>${rows.map(r => `<tr>${r.map((c, i) => `<td${i === 0 ? ' class="l"' : ''}>${c}</td>`).join('')}</tr>`).join('')}</table></div>`;
}
const pn = p => `${esc(p.short)} <span class="muted">#${p.num}</span>`;
function statRows(ps, players, filter) { return players.filter(p => ps[p.id] && filter(ps[p.id])).map(p => [p, ps[p.id]]); }
function teamBox(ti) {
  const g = game, t = g.teams[ti];
  return `<div class="sect" style="margin-top:18px;font-size:16px">${sw(t, 14)}${esc(t.full)}</div>` + statTables(g.ps, t.players, t.colors[0], 8);
}
function statTables(ps, players, c, defN) {
  const v = (s, k) => s[k] || 0;
  let h = '';
  h += tableSec('Passing', c, ['Player', 'C/ATT', 'YDS', 'AVG', 'TD', 'INT', 'SCK'], statRows(ps, players, s => s.pa).map(([p, s]) => [pn(p), `${v(s, 'pc')}/${v(s, 'pa')}`, v(s, 'py'), (v(s, 'py') / Math.max(1, v(s, 'pa'))).toFixed(1), v(s, 'ptd'), v(s, 'pint'), `${v(s, 'sk')}-${v(s, 'sky')}`]));
  h += tableSec('Rushing', c, ['Player', 'CAR', 'YDS', 'AVG', 'TD', 'LNG'], statRows(ps, players, s => s.ra).sort((a, b) => v(b[1], 'ry') - v(a[1], 'ry')).map(([p, s]) => [pn(p), v(s, 'ra'), v(s, 'ry'), (v(s, 'ry') / Math.max(1, v(s, 'ra'))).toFixed(1), v(s, 'rtd'), v(s, 'rlng')]));
  h += tableSec('Receiving', c, ['Player', 'REC', 'YDS', 'AVG', 'TD', 'LNG', 'TGT'], statRows(ps, players, s => s.tgt).sort((a, b) => v(b[1], 'recy') - v(a[1], 'recy')).map(([p, s]) => [pn(p), v(s, 'rec'), v(s, 'recy'), (v(s, 'recy') / Math.max(1, v(s, 'rec'))).toFixed(1), v(s, 'rectd'), v(s, 'reclng'), v(s, 'tgt')]));
  h += tableSec('Defense', c, ['Player', 'TKL', 'SACK', 'INT', 'FF', 'FR'], statRows(ps, players, s => s.tk || s.sacks || s.ints || s.ff || s.fr).sort((a, b) => v(b[1], 'tk') - v(a[1], 'tk')).slice(0, defN).map(([p, s]) => [pn(p) + ` <span class="muted">${p.pos}</span>`, v(s, 'tk'), v(s, 'sacks'), v(s, 'ints'), v(s, 'ff'), v(s, 'fr')]));
  h += tableSec('Kicking', c, ['Player', 'FG', 'LNG', 'XP', 'PTS'], statRows(ps, players, s => s.fga || s.xpa).map(([p, s]) => [pn(p), `${v(s, 'fgm')}/${v(s, 'fga')}`, v(s, 'fglng'), `${v(s, 'xpm')}/${v(s, 'xpa')}`, v(s, 'fgm') * 3 + v(s, 'xpm')]));
  h += tableSec('Punting', c, ['Player', 'NO', 'YDS', 'AVG'], statRows(ps, players, s => s.pn).map(([p, s]) => [pn(p), v(s, 'pn'), v(s, 'pny'), (v(s, 'pny') / Math.max(1, v(s, 'pn'))).toFixed(1)]));
  h += tableSec('Returns', c, ['Player', 'KR', 'YDS', 'PR', 'YDS', 'TD'], statRows(ps, players, s => s.kr || s.pr).map(([p, s]) => [pn(p), v(s, 'kr'), v(s, 'kry'), v(s, 'pr'), v(s, 'pry'), v(s, 'krtd') + v(s, 'prtd')]));
  return h;
}

// ---------------------------------------------------------------- SEASON
let standingsFilter = 'All';
let selWeek = null, lastSeason = null;
function offlineNote(where) { return `<div class="card notice">League mode needs the server. Start it with <code>node server.js</code> and open the address it prints. ${where || ''}</div>`; }
function maxWeek(reg) { return reg.reduce((m, g) => Math.max(m, +g.week || 0), 0) || 10; }
function renderSeason() {
  if (!NET.online || !NET.state || !NET.state.season) { $('#v-season').querySelector('.sgrid').classList.add('hide'); $('#champ').innerHTML = offlineNote(); $('#seasonTitle').textContent = 'Season'; $('#seasonStatus').textContent = ''; return; }
  $('#v-season').querySelector('.sgrid').classList.remove('hide');
  const S = NET.state.season, st = NET.state, games = S.games;
  const reg = games.filter(g => !g.playoff);
  const n = serverNow();
  const lg = liveGame(), ng = nextGame();
  const focus = lg || ng;
  if (selWeek == null || (selWeek === 'P' && !S.playoffs && lastSeason !== S.number)) selWeek = focus ? focus.week : (S.playoffs ? 'P' : 1);
  lastSeason = S.number;
  $('#seasonTitle').textContent = `IFL Season ${S.number}`;
  let status = '';
  if (S.champion) status = 'Season complete';
  else if (st.settings.paused) status = 'Schedule paused';
  else if (focus) {
    const started = !!lg || games.some(g => g.result);
    status = (!started ? `Starts ${fmtWhen(focus.airStart)}` : focus.playoff ? 'Playoffs' : `Week ${focus.week} of ${maxWeek(reg)}`) + (st.estimatedEnd ? ` · IFL Bowl around ${fmtWhen(st.estimatedEnd)}` : '');
  }
  $('#seasonStatus').textContent = status;
  const ch = S.champion ? teamById(S.champion) : null;
  const prev = st.historyIndex && st.historyIndex[0];
  const dc = !ch && prev && prev.champion && !games.some(g => g.result) ? teamById(prev.champion) : null;
  $('#champ').innerHTML = ch ? `<div class="card champ" style="margin-bottom:12px;border-left:8px solid ${ch.colors[0]}">${crest(ch, 44)} ${esc(ch.full)} are Season ${S.number} IFL Bowl champions 🏆${st.nextSeasonAt ? `<span class="muted" style="font-family:Inter;font-size:13px;margin-left:auto">Season ${S.number + 1} starts ${fmtWhen(st.nextSeasonAt)}</span>` : ''}</div>`
    : dc ? `<div class="card champ" style="margin-bottom:12px;border-left:8px solid ${dc.colors[0]};font-size:18px">${crest(dc, 34)} Defending champions: ${esc(dc.full)} (Season ${prev.number})</div>` : '';
  if (S.offseason) $('#champ').insertAdjacentHTML('beforeend', `<div style="margin-bottom:12px">${offseasonHTML(S.offseason, S.number)}</div>`);
  if (S.playoffs) $('#champ').insertAdjacentHTML('beforeend', `<div class="card panel" style="margin-bottom:10px"><div class="hd"><h3>Playoff Bracket</h3></div>${bracketBig(S)}</div>`);
  { const nd = IFL.divisionStandings(reg).length, wc = Math.max(0, IFL.PLAYOFF_TEAMS - nd); const sub = document.querySelector('#v-season .sgrid .card .hd .muted'); if (sub) sub.textContent = nd === 6 ? 'Per conference · 3 division winners + 1 wild card' : `Division winners + ${wc} wild card${wc === 1 ? '' : 's'} make the playoffs`; }
  const split = S.teams.length === 24;
  if (!split) standingsFilter = 'All';
  LeagueView.filters($('#standingFilters'), split ? ['All','OFC','RFC'] : [], standingsFilter, value => {
    standingsFilter = value;
    renderSeason();
  });
  $('#standings').innerHTML = standingsHTML(games, true, S.playoffs && S.playoffs.info, standingsFilter);
  // weeks
  const wk = $('#weeks'); wk.innerHTML = '';
  for (let i = 1; i <= maxWeek(reg); i++) {
    const wg = reg.filter(g => g.week === i);
    const b = el('button', { class: (selWeek === i ? 'on ' : '') + (wg.length && wg.every(g => g.result) ? 'done' : '') }, i);
    b.onclick = () => { selWeek = i; renderSeason(); }; wk.append(b);
  }
  const pb = el('button', { class: selWeek === 'P' ? 'on' : '' }, 'Playoffs'); pb.onclick = () => { selWeek = 'P'; renderSeason(); }; wk.append(pb);
  const gs = games.filter(g => g.week === selWeek);
  const box = $('#weekGames'); box.innerHTML = '';
  if (!gs.length) box.innerHTML = split
    ? '<p class="muted" style="padding:14px">Three division winners and one wild card qualify per conference. The winners of 1 vs 4 and 2 vs 3 play for each conference title. Both champions meet in the IFL Bowl.</p>'
    : '<p class="muted" style="padding:12px 16px">Playoffs start once the regular season is complete. The top 4 teams qualify: 1 vs 4 and 2 vs 3, then the IFL Bowl.</p>';
  gs.forEach(g => box.append(gameRow(g, n, S.number)));
  renderLeaders(S.stats, $('#leaders'));
}
function gameRow(g, n, seasonNo, histMode) {
  const H = teamById(g.home), A = teamById(g.away), r = g.result;
  const onAir = !histMode && g.airStart != null && g.airStart <= n && n < g.airStart + g.dur;
  const played = !!r && !onAir;
  const showRec = !histMode && !g.playoff;
  const ls = onAir ? liveState(g) : null; // live score as aired so far, kept current by patchLiveScores
  const line = (t, sc, win, side) => `<div class="ln ${played ? (win ? 'w' : 'lose') : ''}">${crest(t, 30)}<div style="min-width:0"><div class="n">${esc(t.full)}</div>${showRec ? `<div class="r">${recStr(recordOf(t.id))}</div>` : ''}</div>${ls ? `<b data-live="${g.gid}" data-side="${side}">${ls.score[side]}</b>` : `<b>${played ? sc : ''}</b>`}</div>`;
  const row = el('div', { class: 'gm' + (onAir ? ' onair' : '') });
  let tag;
  if (onAir) tag = `<span class="pill live">Live</span> <span data-liveq="${g.gid}" data-long>${liveQText(ls, true)}</span>`;
  else if (played) tag = '<span class="pill final">Final' + (r.ot ? '/OT' : '') + '</span>' + (r.instant ? 'Simmed' : g.airStart ? fmtWhen(g.airStart) : '');
  else tag = g.airStart ? fmtWhen(g.airStart) + ' · ' + esc(venueText(g.venue, H)) : 'Not scheduled yet' + (NET.state && NET.state.settings.paused ? ' (paused)' : '');
  row.innerHTML = `<div style="min-width:0">${g.label ? `<div class="tag" style="color:var(--text);margin-bottom:2px">${LeagueView.mark(LeagueView.gameCode(g.gid),19)}${g.label}</div>` : ''}${line(A, played && r.score[1], played && r.score[1] > r.score[0], 1)}${line(H, played && r.score[0], played && r.score[0] > r.score[1], 0)}<div class="tag" style="margin-top:4px">${tag}</div></div>`;
  const act = el('div', { class: 'act' });
  if (onAir) {
    const b = el('button', { class: 'btn primary' }, 'Watch Live');
    b.onclick = () => { followLive = true; showView('game'); syncLive(true); };
    act.append(b);
  } else if (played) {
    const b = el('button', { class: 'btn' }, 'Replay');
    b.onclick = async () => watchLocal(g, 'replay', `Season ${seasonNo} · ${gameLabel(g)} · ${A.abbr} @ ${H.abbr}`, histMode ? await seasonRosters(seasonNo) : null);
    act.append(b);
  } else if (!histMode && NET.state && NET.state.season) {
    const p = IFL.pregameWinProb(g.home, g.away, { rosters: NET.state.season.rosters, out: g.out || [], simVersion:g.simVersion, playoff: !!g.playoff, venue: g.venue || undefined });
    const fav = p >= 0.5 ? H : A, pct = Math.round(Math.max(p, 1 - p) * 100);
    act.innerHTML = `<span class="muted" style="font-size:11.5px;font-weight:700;text-align:right">${fav.abbr} ${pct}%<br><span style="font-weight:600">win chance</span></span>`;
  }
  row.append(act);
  return row;
}
function renderLeaders(stats, target, rosters) {
  const all = []; Object.values(rosters || curRosters()).forEach(list => list.forEach(p => { if (stats[p.id]) all.push([p, stats[p.id]]); }));
  const top = fn => all.map(([p, s]) => [p, fn(s)]).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const cats = [
    ['Passing Yards', s => s.py || 0], ['Passing TD', s => s.ptd || 0], ['Rushing Yards', s => s.ry || 0], ['Receiving Yards', s => s.recy || 0],
    ['Total TD', s => (s.rtd || 0) + (s.rectd || 0) + (s.krtd || 0) + (s.prtd || 0) + (s.deftd || 0)], ['Sacks', s => s.sacks || 0], ['Interceptions', s => s.ints || 0], ['Tackles', s => s.tk || 0],
  ];
  target.innerHTML = cats.map(([nm, fn]) => { const rows = top(fn); return `<div class="lb"><h4>${nm}</h4>${rows.length ? rows.map(([p, v]) => `<div><span>${sw(T[p.team])} ${esc(p.short)} <span class="muted">${T[p.team].abbr} · ${p.pos}</span></span><b>${v}</b></div>`).join('') : '<div class="muted">—</div>'}</div>`; }).join('');
}

// ---------------------------------------------------------------- HOME (ESPN-style front page)
const simCache = {};
function simOf(g, rosters) { // re-run a finished game (deterministic) to get its box score
  if (!simCache[(g.simVersion??1)+'|'+g.gid+'|'+g.seed]) simCache[(g.simVersion??1)+'|'+g.gid+'|'+g.seed] = IFL.simulateGame(g.home, g.away, g.seed, { simVersion:g.simVersion, playoff: !!g.playoff, rosters: rosters || curRosters(), out: g.out || [], venue: g.venue || undefined });
  return simCache[(g.simVersion??1)+'|'+g.gid+'|'+g.seed];
}
function starOf(sim, ti) {
  let b = null;
  const sc = s => (s.py || 0) / 25 + (s.ptd || 0) * 4 - (s.pint || 0) * 2 + (s.ry || 0) / 10 + (s.rtd || 0) * 6 + (s.recy || 0) / 10 + (s.rectd || 0) * 6 + (s.sacks || 0) * 3 + (s.ints || 0) * 4;
  for (const p of sim.teams[ti].players) { const s = sim.ps[p.id]; if (s) { const v = sc(s); if (!b || v > b.v) b = { p, s, v }; } }
  if (!b) return null;
  const s = b.s;
  const td = (s.rtd || 0) + (s.rectd || 0);
  const line = s.pa ? `${s.py} passing yards and ${s.ptd || 0} TD` : (s.ry || 0) >= 30 && (s.recy || 0) >= 30 ? `${s.ry} rushing and ${s.recy} receiving yards${td ? ', ' + td + ' TD' : ''}` : s.ra && (s.ry || 0) >= (s.recy || 0) ? `${s.ry} rushing yards${s.rtd ? ' and ' + s.rtd + ' TD' : ''}` : s.rec ? `${s.recy} receiving yards${s.rectd ? ' and ' + s.rectd + ' TD' : ''}` : s.sacks ? `${s.sacks} sacks` : `${s.ints || 0} interceptions`;
  return { p: b.p, line };
}
function headlines() {
  const S = NET.state.season, n = serverNow(), out = [];
  const aired = S.games.filter(g => g.result && g.airStart + g.dur <= n).sort((a, b) => ((b.result.at || 0) - (a.result.at || 0)) || (b.airStart - a.airStart));
  for (const g of aired.slice(0, 6)) {
    const sim = simOf(g), [hs, as] = g.result.score, wi = hs > as ? 0 : as > hs ? 1 : -1;
    if (wi < 0) { out.push({ t: g.airStart, gid:g.gid, team: teamById(g.home), h: `${teamById(g.away).full} and ${teamById(g.home).full} play to a ${hs}–${as} tie` }); continue; }
    const W = teamById(wi === 0 ? g.home : g.away), Lt = teamById(wi === 0 ? g.away : g.home), ws = Math.max(hs, as), ls = Math.min(hs, as);
    const star = starOf(sim, wi);
    const p = IFL.pregameWinProb(g.home, g.away, { rosters: curRosters(), out: g.out || [], simVersion:g.simVersion, playoff: !!g.playoff, venue: g.venue || undefined });
    const wp = wi === 0 ? p : 1 - p;
    const verb = ws - ls >= 21 ? 'rout' : ws - ls <= 3 ? 'edge' : 'beat';
    let h = g.gid === 'P-F' ? `${W.full} win the IFL Bowl, ${ws}–${ls} over the ${Lt.name}` : `${W.name} ${verb} ${Lt.name} ${ws}–${ls}${g.result.ot ? ' in overtime' : ''}`;
    let sub = star ? `${star.p.name} led the way with ${star.line}.` : '';
    if (wp < 0.35 && g.gid !== 'P-F') sub = `Upset: the ${W.name} had a ${Math.round(wp * 100)}% chance before kickoff. ` + sub;
    if (g.playoff && g.gid !== 'P-F') sub = `${W.full} advance to the ${IFL.destination(g.gid)}. ` + sub;
    out.push({ t: g.airStart, team: W, h, sub, gid: g.gid, tag: g.playoff ? (g.gid === 'P-F' ? 'IFL Bowl' : 'Playoffs') : 'Week ' + g.week });
  }
  // long-term injuries to starters
  const inj = Object.entries(S.injuries || {}).filter(([, x]) => x.total >= 4).slice(0, 3);
  for (const [, x] of inj) { const t = teamById(x.team); out.push({ t: 0, team: t, h: `${t.name} lose ${x.pos} ${x.name} ${x.total >= 99 ? 'for the season' : 'for ' + x.total + ' games'}`, sub: `${x.part.charAt(0).toUpperCase() + x.part.slice(1)} injury.`, tag: 'Injury' }); }
  // streaks and clinches
  const reg = S.games.filter(g => !g.playoff), st = IFL.standings(reg);
  for (const r of st) if (r.strk && /^W[3-9]/.test(r.strk)) out.push({ t: 0, team: teamById(r.id), h: `${teamById(r.id).name} have won ${r.strk.slice(1)} straight`, tag: 'Streak' });
  const cl = clinchMarks(reg) || {};
  for (const [id, m] of Object.entries(cl)) if (m !== 'e') out.push({ t: 0, team: teamById(id), h: `${teamById(id).full} clinch ${m === 'z' ? 'the top seed' : m === 'y' ? 'the ' + (divOfTeam(id) || {}).name + ' title' : 'a playoff spot'}`, tag: 'Clinched' });
  // expansion news
  const S1 = NET.state.season;
  if (S1.number === 4 || (S1.number === 5 && !reg.some(g => g.result))) {
    out.unshift(
      { team:teamById('KYL'), tag:'Realignment', h:'Kyleton sides with the six',
        sub:'The Polar Bears backed Miskauga and the other five breakaway clubs after years in the Silvers’ shadow. They join Laiyford, Bradyville and Troyersford in RFC Central.' },
      { team:teamById('ARG'), tag:'Rivalry', h:'Silvers hold the edge, +209 to +203',
        sub:'Including the playoffs, Argiroupolis and Kyleton led the IFL in point differential through Season 4. The Silvers won two Bowls. Kyleton never reached one.' },
      { team:teamById('WES'), tag:'Expansion', h:'Three new faces out West',
        sub:'Westfield brings the Vanguards to RFC West. The Capitalopolis Pilots and Brewstown Brewers join the Smokers and Wonders in OFC West.' },
      { team:teamById('NSO'), tag:'Divisions', h:'The reigning champions move to Central',
        sub:'New Southington and New Dodson Mill move to OFC Central. Laiyford shifts to RFC Central and Parikia heads east.' },
      { team:teamById('OC1'), tag:'Expansion', h:'Fillmore Park completes the field',
        sub:'The Falcons take the final place in OFC Central. Mt. Lebanon joins RFC East, while Bordenville and Syndicate round out OFC East. All six divisions now have four clubs.' });
  }
  return out.slice(0, 9);
}
function featuredGame() {
  const lg = liveGame(), ng = nextGame(), lf = lastFinished();
  return lg ? { g: lg, kind: 'live' } : ng ? { g: ng, kind: 'next' } : lf ? { g: lf, kind: 'final' } : null;
}
// The home feed refreshes every 15 seconds. Keep the player outside it.
const filmDialog = $('#splitFilm');
const film = filmDialog.querySelector('video');
const filmChapters = [...filmDialog.querySelectorAll('[data-start]')];
filmChapters.forEach(button => {
  button.onclick = () => {
    film.currentTime = Number(button.dataset.start);
    film.play().catch(() => {}); // Native controls stay available.
  };
});
film.addEventListener('timeupdate', () => {
  const active = filmChapters.filter(b => Number(b.dataset.start) <= film.currentTime).pop();
  filmChapters.forEach(b => {
    if (b === active) b.setAttribute('aria-current', 'time');
    else b.removeAttribute('aria-current');
  });
});
filmDialog.onclose = () => {
  film.pause();
  $('#watchFilm')?.focus({ preventScroll: true });
};
function showFilm() {
  filmDialog.showModal();
  if (!film.src) {
    film.poster = film.dataset.poster;
    film.src = $('#splitFilm a[download]').href;
  }
  film.play().catch(() => {}); // The player controls remain available if playback is blocked.
}
const updateStories = createHeadlineBanner($('#homeStories'), {
  crest, esc, divOfTeam,
  openClub(id) {
    selTeam = id;
    teamFilter = 'All';
    showView('teams');
    $('#teamDetail').scrollIntoView({block:'center'});
  },
  replay: gid => recWatch(NET.state.season.number, gid)
});
function renderHome() {
  const body = $('#homeBody');
  if (!NET.online || !NET.state || !NET.state.season) { $('#homeHeading').replaceChildren(); updateStories([]); body.innerHTML = offlineNote('The Live tab still plays exhibition games.'); return; }
  const S = NET.state.season, n = serverNow(), f = featuredGame();
  let hero = '';
  if (f) {
    const g = f.g, A = teamById(g.away), H = teamById(g.home), bowl = g.gid === 'P-F';
    const ls = f.kind === 'live' ? liveState(g) : null; // the score as aired so far (patched every second by patchLiveScores)
    const sc = f.kind === 'final' ? [g.result.score[0], g.result.score[1]] : ls ? ls.score : null;
    const status = f.kind === 'live' ? `<span class="pill live">Live</span> <span data-liveq="${g.gid}" data-long>${liveQText(ls, true)}</span>` : f.kind === 'next' ? `<span class="pill next">Up next</span> ${fmtWhen(g.airStart)} · kickoff in ${fmtIn(g.airStart - n)}` : '<span class="pill final">Final</span>';
    const p = IFL.pregameWinProb(g.home, g.away, { rosters: S.rosters, out: g.out || [], simVersion:g.simVersion, playoff: !!g.playoff, venue: g.venue || undefined });
    const side = (t, score, right) => `<div class="hs${right ? ' r' : ''}">${crest(t, 76)}<div><div class="hc">${esc(t.city)}</div><div class="hn">${esc(t.name)}</div><div class="hr">${g.playoff ? '' : recStr(recordOf(t.id))}</div></div>${score != null ? `<div class="hsc"${ls ? ` data-live="${g.gid}" data-side="${right ? 0 : 1}"` : ''}>${score}</div>` : ''}</div>`;
    hero = `<div class="card herocard${bowl ? ' bowl' : g.playoff ? ' po' : ''}">
      <div class="hhd">${bowl ? TROPHY + '<b>The IFL Bowl</b>' : g.playoff ? `${LeagueView.mark(LeagueView.gameCode(g.gid),24)}<b>${IFL.roundName(g.gid)}</b>` : `<b>Season ${S.number} · Week ${g.week}</b>`}<span>${status}</span></div>
      <div class="hbody">${side(A, sc ? sc[1] : null)}<div class="hvs">${sc ? '–' : '@'}</div>${side(H, sc ? sc[0] : null, true)}</div>
      <div class="hft"><span class="muted">${f.kind === 'next' ? `Pregame odds: ${A.abbr} ${Math.round((1 - p) * 100)}% · ${H.abbr} ${Math.round(p * 100)}%` : esc(venueText(g.venue, H)) + ' · ' + gameLabel(g)}</span>
      <button class="btn ${f.kind === 'live' ? 'live' : 'primary'}" id="heroBtn">${f.kind === 'live' ? 'Watch live' : f.kind === 'next' ? 'Go to Gamecast' : 'Replay'}</button></div></div>`;
  }
  const hl = headlines();
  const hlHTML = hl.length ? hl.map((x, i) => `<div class="hl${i === 0 ? ' top' : ''}">${crest(x.team, i === 0 ? 46 : 32)}<div><div class="tg">${x.tag || 'News'}</div><div class="hh">${esc(x.h)}</div>${x.sub ? `<div class="hs2">${esc(x.sub)}</div>` : ''}</div></div>`).join('') : '<p class="muted" style="padding:12px 14px;margin:0">Headlines appear once games are played.</p>';
  const focusWeek = f ? f.g.week : 1;
  const reg = S.games.filter(g => !g.playoff);
  const mini = IFL.divisionStandings(reg).map(d => `<div class="sect" data-conf="${d.conference || ''}" style="margin:10px 0 4px">${LeagueView.mark(d.conference)}${d.name}</div><table class="t">${d.rows.map(r => { const t = teamById(r.id); return `<tr><td class="l"><span class="tcell">${crest(t, 22)} ${esc(t.name)}</span></td><td>${recStr(r)}</td></tr>`; }).join('')}</table>`).join('');
  const newsPanel = `<div class="card panel" style="margin-bottom:10px"><div class="hd"><h3>Top Headlines</h3></div><div class="hls">${hlHTML}</div></div>`;
  const opening = S.number === 5 && !reg.some(g => g.result);
  body.classList.toggle('opening', opening);
  $('#homeHeading').innerHTML = LeagueView.masthead(S,NET.state.settings);
  updateStories(hl);
  body.innerHTML = `${LeagueView.alignment(S,crest)}<div class="homegrid">
    <div>${hero}${S.playoffs ? `<div class="card panel" style="margin-bottom:10px"><div class="hd"><h3>Playoff Bracket</h3></div>${bracketBig(S)}</div>` : ''}
      ${opening ? '' : newsPanel}
      <div class="card panel"><div class="hd"><h3>${focusWeek === 'P' ? 'Playoffs' : 'Week ' + focusWeek} Scoreboard</h3></div><div class="slate" id="homeSlate"></div></div></div>
    <aside>${opening ? newsPanel : `<div class="card panel" style="margin-bottom:10px"><div class="hd"><h3>Standings</h3></div><div style="padding:0 12px 12px">${mini}</div></div>
      <div class="card panel"><div class="hd"><h3>League Leaders</h3></div><div class="leaders" id="homeLeaders" style="grid-template-columns:1fr"></div></div>`}</aside></div>`;
  const watchFilm = $('#watchFilm');
  if (watchFilm) watchFilm.onclick = showFilm;
  body.querySelectorAll('[data-standings]').forEach(button => button.onclick = () => {
    standingsFilter = button.dataset.standings;
    showView('season');
    $('#standingFilters').scrollIntoView({block:'nearest'});
  });
  body.querySelectorAll('[data-club]').forEach(button => button.onclick = () => {
    selTeam = button.dataset.club;
    teamFilter = 'All';
    showView('teams');
    $('#teamDetail').scrollIntoView({block:'center'});
  });
  const slate = $('#homeSlate');
  S.games.filter(g => g.week === focusWeek).forEach(g => slate.append(gameRow(g, n, S.number)));
  if (!opening) renderLeaders(S.stats, $('#homeLeaders'));
  body.querySelectorAll('#homeLeaders .lb').forEach((lb, i) => { if (i > 3) lb.remove(); else lb.querySelectorAll('div').forEach((d, j) => { if (j >= 3) d.remove(); }); });
  const hb = $('#heroBtn');
  if (hb) hb.onclick = () => { const g = f.g; if (f.kind === 'final') watchLocal(g, 'replay', `Season ${S.number} · ${gameLabel(g)} · ${teamById(g.away).abbr} @ ${teamById(g.home).abbr}`); else { followLive = true; showView('game'); syncLive(true); } };
}
// a larger bracket for the Home and Season pages
// ---------------------------------------------------------------- HISTORY
const renderTimeline = createTimeline({
  root: $('#v-timeline'), NET, crest, esc, serverNow, offlineNote,
  replay: (number, gid) => recWatch(number, gid),
  archive: number => {
    histSel = number;
    showView('history', true);
  }
});
let histSel = null;
async function renderHistory(jumpToArchive = false) {
  const body = $('#histBody');
  if (!NET.online) { body.innerHTML = offlineNote(); return; }
  if (!NET.history) {
    body.innerHTML = '<p class="muted">Loading history…</p>';
    try { const r = await fetch('/api/history', { cache: 'no-store' }); NET.history = (await r.json()).history; } catch (e) { body.innerHTML = '<p class="muted">Could not load history.</p>'; return; }
  }
  const H = NET.history, S = NET.state.season;
  // all-time records include the current season's results
  const seasons = H.map(h => ({ number: h.number, games: h.games, champion: h.champion, runnerUp: h.runnerUp, seeds: h.seeds, done: h.done, stats: h.stats, standings: h.standings, format: h.format, seedInfo: h.seedInfo }));
  if (S) seasons.unshift({ number: S.number, games: S.games.filter(g => g.result && g.airStart + g.dur <= serverNow()), champion: S.champion, seeds: S.playoffs ? S.playoffs.seeds : null, current: true, stats: S.stats, format: S.format, seedInfo: S.playoffs && S.playoffs.info });
  const at = {}; T.forEach(t => at[t.id] = { id: t.id, w: 0, l: 0, t: 0, pf: 0, pa: 0, titles: 0, apps: 0, finals: 0 });
  const allGames = [];
  seasons.forEach(se => {
    se.games.forEach(g => {
      if (!g.result) return;
      allGames.push(Object.assign({ season: se.number }, g));
      const [hs, as] = g.result.score, h = at[g.home], a = at[g.away];
      h.pf += hs; h.pa += as; a.pf += as; a.pa += hs;
      if (hs > as) { h.w++; a.l++; } else if (as > hs) { a.w++; h.l++; } else { h.t++; a.t++; }
    });
    if (se.champion) at[se.champion].titles++;
    if (se.seeds) se.seeds.forEach(id => at[id].apps++);
    const fin = se.games.find(g => g.gid === 'P-F'); if (fin) { at[fin.home].finals++; at[fin.away].finals++; }
  });
  const atRows = Object.values(at).filter(r => r.w + r.l + r.t > 0 || inSeason(r.id)).sort((a, b) => b.titles - a.titles || (b.w + b.t / 2) / Math.max(1, b.w + b.l + b.t) - (a.w + a.t / 2) / Math.max(1, a.w + a.l + a.t));
  const champs = seasons.filter(se => se.champion);
  // records
  const recs = [];
  if (allGames.length) {
    const desc = g => `${teamById(g.away).abbr} ${g.result.score[1]} @ ${teamById(g.home).abbr} ${g.result.score[0]} · S${g.season} ${gameLabel(g)}`;
    const hi = allGames.reduce((b, g) => Math.max(...g.result.score) > Math.max(...b.result.score) ? g : b);
    const tot = allGames.reduce((b, g) => g.result.score[0] + g.result.score[1] > b.result.score[0] + b.result.score[1] ? g : b);
    const mar = allGames.reduce((b, g) => Math.abs(g.result.score[0] - g.result.score[1]) > Math.abs(b.result.score[0] - b.result.score[1]) ? g : b);
    const lo = allGames.reduce((b, g) => g.result.score[0] + g.result.score[1] < b.result.score[0] + b.result.score[1] ? g : b);
    recs.push(['Most points by a team', Math.max(...hi.result.score), desc(hi)], ['Highest-scoring game', tot.result.score[0] + tot.result.score[1], desc(tot)], ['Biggest blowout', '+' + Math.abs(mar.result.score[0] - mar.result.score[1]), desc(mar)], ['Lowest-scoring game', lo.result.score[0] + lo.result.score[1], desc(lo)]);
  }
  if (histSel == null || !seasons.find(x => x.number === histSel)) histSel = (H[0] || seasons[0] || {}).number;
  const sel = seasons.find(x => x.number === histSel);
  body.innerHTML = `
  <div class="hgrid" style="margin-bottom:12px">
    <div class="card panel"><div class="hd"><h3>Champions</h3><span class="muted">${champs.length} title${champs.length === 1 ? '' : 's'} awarded</span></div>
      <div class="champs">${champs.length ? champs.map(se => { const c = teamById(se.champion), ru = se.runnerUp ? teamById(se.runnerUp) : null; return `<div class="c"><span class="n">Season ${se.number}</span>${sw(c, 14)}<b>${esc(c.full)}</b>${ru ? `<span class="muted">def. ${esc(ru.abbr)}</span>` : ''}</div>`; }).join('') : '<p class="muted" style="padding:0 16px">No champions crowned yet.</p>'}</div></div>
    <div class="card panel"><div class="hd"><h3>All-Time Standings</h3><span class="muted">${allGames.length} games played across ${seasons.length} season${seasons.length === 1 ? '' : 's'}</span></div>
      <div class="tblscroll" style="padding:4px 10px 10px"><table class="t"><tr><th style="text-align:left">Team</th><th>Titles</th><th>Finals</th><th>Playoffs</th><th>W</th><th>L</th><th>T</th><th>PCT</th><th>PF</th><th>PA</th></tr>
      ${atRows.map(r => { const t = teamById(r.id), gp = r.w + r.l + r.t; return `<tr><td class="l">${sw(t)} ${esc(t.full)}</td><td><b>${r.titles}</b></td><td>${r.finals}</td><td>${r.apps}</td><td>${r.w}</td><td>${r.l}</td><td>${r.t}</td><td>${gp ? ((r.w + r.t / 2) / gp).toFixed(3).replace(/^0/, '') : '—'}</td><td>${r.pf}</td><td>${r.pa}</td></tr>`; }).join('')}</table></div></div>
  </div>
  ${recs.length ? `<div class="card panel" style="margin-bottom:12px"><div class="hd"><h3>League Records</h3></div><div class="tblscroll" style="padding:4px 10px 10px"><table class="t">${recs.map(r => `<tr><td class="l">${r[0]}</td><td><b>${r[1]}</b></td><td class="l muted">${esc(r[2])}</td></tr>`).join('')}</table></div></div>` : ''}
  <div class="card panel"><div class="hd"><h3>Season Archive</h3><select id="histSeason">${seasons.map(se => `<option value="${se.number}" ${se.number === histSel ? 'selected' : ''}>Season ${se.number}${se.current ? ' (current)' : se.done ? '' : ' (unfinished)'}</option>`).join('')}</select></div>
    <div id="histSeasonBody"></div></div>`;
  $('#histSeason').onchange = e => { histSel = +e.target.value; renderHistory(); };
  if (sel) {
    const sb = $('#histSeasonBody');
    sb.innerHTML = '<p class="muted" style="padding:12px 16px">Loading season…</p>';
    let det = {};
    try { det = sel.current ? NET.state.season : await seasonDetail(sel.number); } catch (e) {}
    if (histSel !== sel.number) return; // user switched seasons while loading
    const playoffTree = sel.seeds && sel.seedInfo ? bracketBig({ ...sel, playoffs:{ seeds:sel.seeds, info:sel.seedInfo } }) : '';
    sb.innerHTML = playoffTree + `<div class="sgrid"  style="padding:12px 16px"><div><div class="sect">${sel.current ? 'Standings' : 'Final standings'}</div>${standingsHTML(det.games || sel.games, !!sel.format && String(sel.format).startsWith('div'), sel.seedInfo)}<div class="sect">Leaders</div><div class="leaders" id="histLeaders" style="padding:0"></div></div><div><div class="sect">Results</div><div id="histGames" class="slate" style="padding:0"></div></div></div>` +
      (det.offseason ? `<div style="padding:0 16px 14px">${offseasonHTML(det.offseason, sel.number)}</div>` : '');
    renderLeaders(det.stats || sel.stats || {}, $('#histLeaders'), det.rosters);
    const hg = $('#histGames');
    const order = g => (g.playoff ? 100 : g.week) * 10 + (g.gid === 'P-F' ? 5 : g.gid.endsWith('-CC') ? 3 : 0);
    const list = sel.games.slice().sort((a, b) => order(b) - order(a) || (b.airStart || 0) - (a.airStart || 0));
    if (!list.length) hg.innerHTML = '<p class="muted">No games played.</p>';
    list.forEach(g => hg.append(gameRow(g, serverNow(), sel.number, true)));
    if (jumpToArchive && view === 'history') $('#histSeason').scrollIntoView({block:'start',behavior:'instant'});
  }
}

// Offseason report: retirements, draft, biggest rating changes. Shown in the Season tab and History.
function offseasonHTML(rep, seasonNo) {
  const tm = id => { const t = teamById(id); return `${sw(t)} ${t.abbr}`; };
  const arrow = m => { const d = m.to - m.from; return `<b style="color:${d >= 0 ? 'var(--good)' : 'var(--bad)'}">${d >= 0 ? '▲' : '▼'}${Math.abs(d)}</b>`; };
  const rounds = {};
  rep.drafted.forEach(d => (rounds[d.round] = rounds[d.round] || []).push(d));
  return `<details class="card exh" style="margin:0"><summary>Offseason before Season ${seasonNo} <span class="muted" style="font-weight:500">· ${rep.retired.length} retirements · ${rep.drafted.length} rookies drafted</span></summary>
    <div class="two" style="padding:0 16px 14px">
      <div>
        <div class="sect">Draft</div>
        <div class="tblscroll"><table class="t"><tr><th>Pick</th><th style="text-align:left">Team</th><th style="text-align:left">Player</th><th>Pos</th><th>Age</th><th>OVR</th></tr>
        ${rep.drafted.map(d => `<tr><td>${d.round}.${String(d.pick).padStart(2, '0')}</td><td class="l">${tm(d.team)}</td><td class="l">${esc(d.name)}</td><td>${d.pos}</td><td>${d.age}</td><td><b>${d.r}</b></td></tr>`).join('')}</table></div>
      </div>
      <div>
        <div class="sect">Retired</div>
        <div class="tblscroll"><table class="t"><tr><th style="text-align:left">Team</th><th style="text-align:left">Player</th><th>Pos</th><th>Age</th><th>Seasons</th><th>OVR</th></tr>
        ${rep.retired.slice().sort((a, b) => b.r - a.r).map(p => `<tr><td class="l">${tm(p.team)}</td><td class="l">${esc(p.name)}</td><td>${p.pos}</td><td>${p.age}</td><td>${p.yrs || '—'}</td><td>${p.r}</td></tr>`).join('')}</table></div>
        <div class="sect">Biggest jumps</div>
        <table class="t">${rep.improved.slice(0, 5).map(m => `<tr><td class="l">${tm(m.team)} ${esc(m.name)} <span class="muted">${m.pos}, ${m.age}</span></td><td>${m.from} → ${m.to}</td><td>${arrow(m)}</td></tr>`).join('')}</table>
        <div class="sect">Biggest drops</div>
        <table class="t">${rep.declined.slice(0, 5).map(m => `<tr><td class="l">${tm(m.team)} ${esc(m.name)} <span class="muted">${m.pos}, ${m.age}</span></td><td>${m.from} → ${m.to}</td><td>${arrow(m)}</td></tr>`).join('')}</table>
      </div>
    </div></details>`;
}
function injuryLabel(inj) { return inj.total >= 99 ? 'Out for season' : `Out ${inj.left} more game${inj.left === 1 ? '' : 's'}`; }

// ---------------------------------------------------------------- TEAMS
let teamFilter = 'All';
let selTeam = 'MIS';
function stadiumLine(t) {
  const V = NET.state && NET.state.venues;
  const st = V && V.stadiums[t.id];
  if (st) return `🏟 ${esc(st.name)} · ${esc(st.town)}`;
  const owners = V ? Object.keys(V.stadiums) : [];
  if (!owners.length && !IFL.located(t)) return 'Stadium and location pending';
  if (!owners.length) return `Home games in ${esc(t.city)} · X ${t.x.toLocaleString()}, Z ${t.z.toLocaleString()}`;
  const at = owners.includes(V.homeAt[t.id]) ? V.homeAt[t.id] : owners.includes('MIS') ? 'MIS' : owners[0];
  return `No stadium yet · home games at ${esc(V.stadiums[at].name)}, ${esc(V.stadiums[at].town)}`;
}
function clubProgress(team,season) {
  if(!season || season.number<5 || !season.teamRatings?.[team.id])return '';
  const past=(NET.state.historyIndex||[]).filter(s=>s.teamRatings?.[team.id])
    .sort((a,b)=>a.number-b.number);
  const years=[...past,season].slice(-8);
  const titles=past.filter(s=>s.champion===team.id).length;
  const ratings=season.teamRatings[team.id], previous=past.at(-1)?.teamRatings[team.id];
  const improved=team.players.filter(p=>p.r>p.prevR).length;
  const drafted=team.players.filter(p=>p.rookie).length;
  const changes=[['ovr','Overall'],['off','Offense'],['def','Defense']].map(([key,label])=>{
    const change=previous?ratings[key]-previous[key]:null;
    const direction=change>0?'gain':change<0?'loss':'';
    const value=change==null?'New':change===0?'Even':change>0?'+'+change:String(change);
    return `<div><small>${label}</small><b>${ratings[key]}</b> <span class="${direction}">${value}</span></div>`;
  }).join('');
  const trend=years.map(s=>{
    const value=s.teamRatings[team.id].ovr;
    const title=s.champion===team.id?' · Bowl champion':'';
    return `<div title="Season ${s.number} · ${value} overall${title}"><b>${value}</b>
      <i style="height:${Math.max(3,Math.min(100,(value-55)*2.5))}%"></i><small>S${s.number}${title?' ★':''}</small></div>`;
  }).join('');
  const details=[];
  if(previous)details.push(improved+' players improved');
  if(drafted)details.push(drafted+' rookies');
  if(titles)details.push(titles+' IFL Bowl '+(titles===1?'title':'titles'));
  return `<section class="clubProgress"><div><h3>Roster progress</h3>
    <p>Season ${season.number} · ${previous?'Change since S'+past.at(-1).number:'First season'} · Healthy roster</p>
    <div class="clubChanges">${changes}</div>
    ${details.length?'<p>'+details.join(' · ')+'</p>':''}</div>
    <div class="clubTrend" aria-label="Overall rating history">${trend}</div></section>`;
}
function renderTeams() {
  // team picker: every team visible, grouped by division
  const chips = $('#teamChips'); chips.innerHTML = '';
  const current = NET.state?.season;
  const legacy = current && current.number < 5;
  if (!legacy && teamFilter === 'Current season') teamFilter = 'All';
  LeagueView.filters($('#clubFilters'), legacy ? ['All','OFC','RFC','Current season'] : ['All','OFC','RFC'], teamFilter, value => {
    teamFilter = value;
    if (value === 'Current season') selTeam = current.teams[0];
    else if (value !== 'All' && teamById(selTeam).conference !== value) selTeam = T.find(t => t.conference === value).id;
    renderTeams();
  });
  $('#clubEra').textContent = legacy && teamFilter !== 'Current season' ? 'Season 5 alignment' : '';
  const divisions = teamFilter === 'Current season' ? seasonDivisions() : IFL.DIVISIONS;
  for (const d of divisions) {
    if (d.conference && teamFilter !== 'All' && teamFilter !== d.conference) continue;
    const grp = el('div', { class: 'tpgrp ' + (d.conference || '') }, `<div class="tplab">${LeagueView.mark(d.conference,26)}${esc(d.name)}</div>`);
    const grid = el('div', { class: 'tpgrid' });
    for (const id of d.teams) {
      const t = teamById(id);
      const b = el('button', { class: 'tp' + (t.placeholder ? ' vacant' : '') + (t.id === selTeam ? ' on' : ''), style: `--tc:${t.colors[0]}`, 'aria-pressed': t.id === selTeam ? 'true' : 'false' },
        `${crest(t, 30)}<span><small>${esc(t.city)}${inSeason(t.id) ? '' : ' · <em class="joins">Expansion</em>'}</small><b>${esc(t.name)}</b></span>`);
      b.onclick = () => { selTeam = t.id; renderTeams(); };
      grid.append(b);
    }
    grp.append(grid); chips.append(grp);
  }
  const S = NET.state && NET.state.season;
  if (!inSeason(selTeam)) {
    const tt = teamById(selTeam), c0 = tt.colors[0];
    const tile0 = LOGOS[tt.id] ? crest(tt, 84) : `<span style="background:#fff;border-radius:3px;padding:5px;display:inline-flex">${crest(tt, 74)}</span>`;
    $('#teamDetail').innerHTML = `<div class="card">
      <div class="thero" style="--tc:${c0};--tc2:${tt.colors[1]};--ti:${ink(c0)}"><div class="in">${tile0}
        <div><h2>${esc(tt.full)}</h2><div class="sub">${tt.placeholder ? 'Open franchise' : 'Expansion team'} · joins ${esc(divOfTeam(tt.id).name)} in Season ${IFL.PRE_SPLIT.includes(tt.id) ? 2 : 5}</div><div class="sub" style="margin-top:3px">${stadiumLine(tt)}</div></div></div><div class="stripe"></div></div>
      <div class="pad" style="padding:18px 20px">
        <p style="margin:0 0 8px;font-weight:700">The ${esc(tt.name)} start playing when Season ${IFL.PRE_SPLIT.includes(tt.id) ? 2 : 5} begins.</p>
        <p class="muted" style="margin:0">Their roster of new players is created at that moment, together with the offseason for the rest of the league, so it isn't shown yet. From then on they play a full ${((NET.state.calendar || {}).next || {}).weeks || ''}-game season in ${esc(divOfTeam(tt.id).name)}.</p>
      </div></div>`;
    return;
  }
  const rosters = curRosters();
  const injuries = (S && S.injuries) || {};
  const injIds = Object.keys(injuries).filter(pid => injuries[pid].team === selTeam);
  const t = IFL.buildTeam(selTeam, rosters[selTeam], injIds), c = t.colors[0], rt = t.rt;
  const healthy = IFL.buildTeam(selTeam, rosters[selTeam]).rt;
  const bar = (n, v) => `<div class="rate"><span>${n}</span><div class="b"><i style="width:${Math.max(0, Math.min(100, (v - 45) / 54 * 100))}%;background:${c}"></i></div><b>${Math.round(v)}</b></div>`;
  const groups = [['Offense', ['QB', 'RB', 'WR', 'TE', 'OL']], ['Defense', ['DL', 'LB', 'CB', 'S']], ['Special Teams', ['K', 'P']]];
  const status = (p, i) => {
    if (injuries[p.id]) return `<span style="color:var(--bad);font-weight:600">${injuryLabel(injuries[p.id])}</span>`;
    if (p.rookie) return '<span class="chip FLAG" style="margin:0">ROOKIE</span>';
    return i < IFL.STARTERS[p.pos] ? 'Starter' : '<span class="muted">Backup</span>';
  };
  const delta = p => { if (p.prevR == null) return '<span class="muted">—</span>'; const d = p.r - p.prevR; return d === 0 ? '<span class="muted">0</span>' : `<span style="color:${d > 0 ? 'var(--good)' : 'var(--bad)'}">${d > 0 ? '▲' : '▼'}${Math.abs(d)}</span>`; };
  const rosterTbl = pos => `<div class="tblscroll"><table class="t"><tr><th>Pos</th><th>#</th><th style="text-align:left">Name</th><th>Age</th><th>OVR</th><th>±</th><th style="text-align:left">Status</th></tr>${pos.flatMap(ps => {
    const list = t.depth[ps].filter(p => !p.filler).concat(t.players.filter(p => p.pos === ps && t.out.has(p.id)));
    return list.map((p, i) => `<tr><td class="l">${p.pos}</td><td>${p.num}</td><td class="l">${esc(p.name)}</td><td>${p.age}</td><td><b>${p.r}</b></td><td>${delta(p)}</td><td class="l">${status(p, i)}</td></tr>`);
  }).join('')}</table></div>`;
  // rating history across seasons
  const hist = [];
  ((NET.state && NET.state.historyIndex) || []).slice().reverse().forEach(h => { if (h.teamRatings && h.teamRatings[selTeam]) hist.push([h.number, h.teamRatings[selTeam].ovr, h.champion === selTeam]); });
  if (S && S.teamRatings && S.teamRatings[selTeam]) hist.push([S.number, S.teamRatings[selTeam].ovr, S.champion === selTeam]);
  const injList = injIds.map(pid => injuries[pid]).sort((a, b) => b.left - a.left);
  // record + place in the division this season
  const division = divOfTeam(t.id);
  const splitStory = S?.number >= 5 && ({
    KYL: 'The Polar Bears backed Miskauga’s six-club split and moved to RFC Central after four seasons without a Bowl appearance. Their +203 point differential, including playoffs, trailed only the Silvers (+209).',
    ARG: 'The Silvers edged Kyleton 30–27 in the first IFL semifinal between the rivals. Argiroupolis won two of the first four Bowls. Kyleton was still chasing its first appearance when it left for the RFC.'
  })[t.id];
  let place = division?.name || IFL.divName(t.div), recTxt = '';
  if (S) {
    const reg = S.games.filter(g => !g.playoff);
    if (reg.some(g => g.result)) {
      const d = IFL.divisionStandings(reg).find(x => x.rows.some(row => row.id === t.id));
      const i = d ? d.rows.findIndex(r => r.id === t.id) : -1;
      if (i >= 0) place = `${['1st', '2nd', '3rd', '4th', '5th', '6th'][i] || (i + 1) + 'th'} in ${d.name}`;
      recTxt = recStr(recordOf(t.id));
    }
  }
  const tile = LOGOS[t.id] ? crest(t, 84) : `<span style="background:#fff;border-radius:3px;padding:5px;display:inline-flex">${crest(t, 74)}</span>`;
  $('#teamDetail').innerHTML = `<div class="card">
    <div class="thero" style="--tc:${c};--tc2:${t.colors[1]};--ti:${ink(c)}"><div class="in">${tile}
      <div><h2>${esc(t.full)}</h2><div class="sub affiliation">${LeagueView.mark(division?.conference)}${recTxt ? recTxt + ' · ' : ''}${esc(place)}</div><div class="sub" style="margin-top:3px">${stadiumLine(t)}</div></div>
      <div class="stats"><div><b>${rt.ovr}</b><span>Overall</span></div><div><b>${rt.off}</b><span>Offense</span></div><div><b>${rt.def}</b><span>Defense</span></div></div></div><div class="stripe"></div></div>
    ${clubProgress(t,S)}
    ${splitStory ? `<aside class="clubHistory"><strong>The conference split</strong> ${splitStory}</aside>` : ''}
    <div class="pad two">
      <div>${bar('Quarterback', rt.qb)}${bar('Running Back', rt.rb)}${bar('Receivers', rt.rec)}${bar('Offensive Line', rt.ol)}${bar('Pass Rush', rt.rush)}${bar('Run Defense', rt.runD)}${bar('Coverage', rt.cov)}${bar('Kicker', rt.k)}${bar('Punter', rt.p)}</div>
      <div>
        <div class="sect">Injury report</div>
        ${injList.length ? `<table class="t">${injList.map(x => `<tr><td class="l">${x.pos} ${esc(x.short)}</td><td class="l muted">${x.part}</td><td class="l" style="color:var(--bad)">${injuryLabel(x)}</td></tr>`).join('')}</table>
          <p class="muted" style="font-size:12px">Healthy, this team rates ${healthy.ovr} overall.</p>` : '<p class="muted">No injuries.</p>'}
        ${S?.number>=5&&S.teamRatings?.[t.id]?'':`<div class="sect">Rating by season</div>
        ${hist.length ? `<div class="row" style="gap:6px">${hist.map(([n, o, ch]) => `<span class="chip TIMEOUT" style="font-size:12px;padding:3px 8px">S${n} <b style="color:var(--text)">${o}</b>${ch ? ' 🏆' : ''}</span>`).join('')}</div>` : '<p class="muted">—</p>'}`}
        <p class="muted" style="font-size:12px;margin-top:12px">Players age every offseason: young players usually improve, veterans decline and eventually retire, and the draft brings in new rookies (worst team picks first). Injuries keep players out for a number of games; the best healthy player starts.</p>
      </div>
    </div>
    <div class="pad two" style="padding-top:0">${groups.map(([n, ps]) => `<div><div class="sect">${n}</div>${rosterTbl(ps)}</div>`).join('')}</div>
  </div>`;
  if (S) {
    $('#teamDetail').insertAdjacentHTML('beforeend', '<div class="card panel" style="margin-top:10px"><div class="hd"><h3>Schedule &amp; Results</h3></div><div class="slate" id="teamSlate"></div></div>');
    const slate = $('#teamSlate'), n = serverNow();
    S.games.filter(g => g.home === selTeam || g.away === selTeam).forEach(g => slate.append(gameRow(g, n, S.number)));
  }
}

// ---------------------------------------------------------------- MAP
// ---------------------------------------------------------------- RETIRED & FORMER PLAYERS
// Data comes from the public API (/api/v1/players/former), which rebuilds every career from the season archives.
const POS_ORDER = ['QB', 'RB', 'WR', 'TE', 'OL', 'DL', 'LB', 'CB', 'S', 'K', 'P'];
const FUI = { group: 'season', status: 'all', team: '', pos: '', q: '' };
let formerData = null, formerKey = '', formerLoading = false;
const formerOpen = new Set(), formerDetail = {};
function careerLineJS(pos, t) { // mirrors careerLine() in api.js, for one season's stats
  t = t || {}; const n = k => (Math.round((t[k] || 0) * 10) / 10).toLocaleString();
  if (pos === 'OL') return 'Offensive line (no individual stats are kept)';
  if (!t.gp) return 'No recorded stats';
  if (pos === 'QB') return `${n('py')} pass yds, ${n('ptd')} TD, ${n('pint')} INT`;
  if (pos === 'RB') return `${n('ry')} rush yds, ${n('rtd')} TD`;
  if (pos === 'WR' || pos === 'TE') return `${n('rec')} catches, ${n('recy')} yds, ${n('rectd')} TD`;
  if (pos === 'DL' || pos === 'LB') return `${n('tk')} tackles, ${n('sacks')} sacks`;
  if (pos === 'CB' || pos === 'S') return `${n('tk')} tackles, ${n('ints')} INT`;
  if (pos === 'K') return `${n('fgm')}/${n('fga')} FG, ${n('xpm')} XP`;
  if (pos === 'P') return `${n('pn')} punts, ${t.pn ? Math.round(10 * t.pny / t.pn) / 10 : 0} avg`;
  return `${n('gp')} games`;
}
async function renderFormer() {
  const body = $('#formerBody');
  if (!NET.online || !NET.state) { body.innerHTML = offlineNote(); return; }
  // players only leave the league between seasons, so refetch only when a season starts or is archived
  const key = (NET.state.season ? NET.state.season.number : 0) + '|' + (NET.state.historyIndex || []).length;
  if (!formerData || formerKey !== key) {
    if (formerLoading) return;
    formerLoading = true;
    if (!formerData) body.innerHTML = '<div class="card"><div class="empty">Loading former players…</div></div>';
    try {
      const r = await fetch('/api/v1/players/former?limit=2000', { cache: 'no-store' });
      if (!r.ok) throw new Error('bad');
      formerData = await r.json(); formerKey = key;
    } catch (e) { formerLoading = false; if (!formerData) body.innerHTML = '<div class="card"><div class="empty">Could not load former players. Try again in a moment.</div></div>'; return; }
    formerLoading = false;
  }
  drawFormer();
}
function drawFormer() {
  const body = $('#formerBody'), D = formerData, all = D.players;
  if (!all.length) {
    body.innerHTML = `<div class="card"><div class="empty" style="padding:28px 16px">No players have left the league yet.<br><span style="font-weight:500">Every offseason, older and declining players retire. They are listed here with their whole careers, grouped by season, team or position.</span></div></div>`;
    return;
  }
  const gone = p => (p.retired ? p.retired.afterSeason : p.lastSeason);
  const q = FUI.q.trim().toLowerCase();
  const list = all.filter(p => (FUI.status === 'all' || p.status === FUI.status) && (!FUI.pos || p.position === FUI.pos) && (!FUI.team || (p.team && p.team.id === FUI.team) || p.teams.some(t => t.id === FUI.team)) && (!q || p.name.toLowerCase().includes(q)));
  // categories
  const groups = new Map();
  const put = (k, label, p) => { if (!groups.has(k)) groups.set(k, { label, players: [] }); groups.get(k).players.push(p); };
  for (const p of list) {
    if (FUI.group === 'season') put(gone(p), `${p.status === 'retired' || list.every(x => x.status === 'retired') ? 'Retired' : 'Left'} after Season ${gone(p)}`, p);
    else if (FUI.group === 'team') put(p.team ? p.team.id : '?', p.team ? p.team.name : 'Unknown team', p);
    else put(p.position, p.position, p);
  }
  const keys = [...groups.keys()].sort(FUI.group === 'season' ? (a, b) => b - a : FUI.group === 'position' ? (a, b) => POS_ORDER.indexOf(a) - POS_ORDER.indexOf(b) : (a, b) => groups.get(a).label.localeCompare(groups.get(b).label));
  const cats = D.categories, hasFormer = (cats.status.former || 0) > 0;
  const teamsIn = Object.keys(cats.byTeam).sort((a, b) => teamById(a).full.localeCompare(teamById(b).full));
  const seasonsTxt = p => p.firstSeason === p.lastSeason ? `S${p.firstSeason}` : `S${p.firstSeason}–S${p.lastSeason}`;
  const originTxt = o => !o ? '' : o.type === 'draft' ? `Drafted S${o.season}, round ${o.round} (#${o.pick})` : o.type === 'original' ? 'Original roster' : 'Expansion roster';
  const row = p => {
    const t = p.team ? teamById(p.team.id) : null, open = formerOpen.has(p.id);
    const rings = p.championships.length ? `<span class="ring" title="IFL Bowl champion: Season ${p.championships.join(', ')}">🏆${p.championships.length > 1 ? '×' + p.championships.length : ''}</span>` : '';
    const left = p.retired ? `Age ${p.retired.age} · rated ${p.retired.finalRating}` : 'No longer in the league';
    return `<tr class="fp${open ? ' open' : ''}" data-id="${esc(p.id)}">
      <td class="l"><span class="tcell">${t ? crest(t, 26) : ''}<span><span class="nm">${esc(p.name)}</span><span class="pos">${p.position}</span><div class="sub">${t ? esc(t.name) : ''}${p.teams.length > 1 ? ' · also ' + p.teams.filter(x => !p.team || x.id !== p.team.id).map(x => x.abbr).join(', ') : ''}</div></span></span></td>
      <td>${seasonsTxt(p)}<div class="sub">${p.seasons} season${p.seasons === 1 ? '' : 's'}${p.gamesPlayed ? ' · ' + p.gamesPlayed + ' GP' : ''}</div></td>
      <td class="o">${p.peakRating ?? '—'}<div class="sub">peak, S${p.peakSeason}</div></td>
      <td class="car">${esc(p.summary)}</td>
      <td class="o2">${left}<div class="sub">${originTxt(p.origin)}</div></td>
      <td>${rings}</td></tr>${open ? `<tr class="fdet"><td colspan="6">${formerDetailHTML(p)}</td></tr>` : ''}`;
  };
  const seg = (name, opts) => `<div class="seg" data-seg="${name}">${opts.map(([v, l]) => `<button data-val="${v}" class="${FUI[name] === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  body.innerHTML = `
    <div class="card panel" style="margin-bottom:10px">
      <div class="fctl">
        <label><span class="lbl">Group by</span>${seg('group', [['season', 'Season'], ['team', 'Team'], ['position', 'Position']])}</label>
        ${hasFormer ? `<label><span class="lbl">Show</span>${seg('status', [['all', 'All'], ['retired', 'Retired'], ['former', 'Former']])}</label>` : ''}
        <label><span class="lbl">Team</span><select id="fTeam"><option value="">All teams</option>${teamsIn.map(id => `<option value="${id}"${FUI.team === id ? ' selected' : ''}>${esc(teamById(id).full)}</option>`).join('')}</select></label>
        <label><span class="lbl">Position</span><select id="fPos"><option value="">All positions</option>${POS_ORDER.filter(x => cats.byPosition[x]).map(x => `<option${FUI.pos === x ? ' selected' : ''}>${x}</option>`).join('')}</select></label>
        <label><span class="lbl">Search</span><input type="text" id="fQ" placeholder="Player name" value="${esc(FUI.q)}"></label>
      </div>
      <div class="fsum"><span>${all.length} former player${all.length === 1 ? '' : 's'}</span>${Object.entries(cats.status).map(([k, v]) => `<span>${v} ${k}</span>`).join('')}${list.length !== all.length ? `<span>${list.length} shown</span>` : ''}</div>
    </div>
    ${keys.length ? keys.map(k => { const g = groups.get(k); g.players.sort((a, b) => (b.peakRating || 0) - (a.peakRating || 0)); return `<div class="card panel" style="margin-bottom:10px"><div class="hd"><h3>${esc(g.label)}</h3><span class="muted" style="font-size:12.5px">${g.players.length} player${g.players.length === 1 ? '' : 's'}</span></div>
      <div class="tblscroll"><table class="t former"><tr><th>Player</th><th style="text-align:left">Seasons</th><th class="o" style="text-align:left">Rating</th><th style="text-align:left">Career</th><th class="o2" style="text-align:left">When they left</th><th></th></tr>${g.players.map(row).join('')}</table></div></div>`; }).join('')
      : '<div class="card"><div class="empty">No players match these filters.</div></div>'}`;
  body.querySelectorAll('[data-seg]').forEach(sg => sg.querySelectorAll('button').forEach(b => b.onclick = () => { FUI[sg.dataset.seg] = b.dataset.val; drawFormer(); }));
  $('#fTeam').onchange = e => { FUI.team = e.target.value; drawFormer(); };
  $('#fPos').onchange = e => { FUI.pos = e.target.value; drawFormer(); };
  $('#fQ').oninput = e => { FUI.q = e.target.value; const pos = e.target.selectionStart; drawFormer(); const i = $('#fQ'); i.focus(); try { i.setSelectionRange(pos, pos); } catch (er) {} };
  body.querySelectorAll('tr.fp').forEach(tr => tr.onclick = async () => {
    const id = tr.dataset.id;
    if (formerOpen.has(id)) { formerOpen.delete(id); drawFormer(); return; }
    formerOpen.add(id); drawFormer();
    if (!formerDetail[id]) {
      try { const r = await fetch('/api/v1/players/' + encodeURIComponent(id)); formerDetail[id] = r.ok ? await r.json() : { error: true }; } catch (e) { formerDetail[id] = { error: true }; }
      if (view === 'former') drawFormer();
    }
  });
}
function formerDetailHTML(p) {
  const d = formerDetail[p.id];
  if (!d) return '<div class="muted" style="padding:8px 0">Loading career…</div>';
  if (d.error || !d.bySeason) return '<div class="muted" style="padding:8px 0">Could not load this career.</div>';
  return `<table class="t" style="margin-top:6px"><tr><th>Season</th><th style="text-align:left">Team</th><th>#</th><th>Age</th><th>Rating</th><th>GP</th><th style="text-align:left">Season line</th></tr>
    ${d.bySeason.map(s => `<tr><td class="l">S${s.season}${s.champion ? ' <span class="ring">🏆</span>' : ''}</td><td class="l"><span class="tcell">${crest(teamById(s.team.id), 20)} ${esc(s.team.abbr)}</span></td><td>${s.number ?? ''}</td><td>${s.age}</td><td>${s.rating}</td><td>${s.stats ? s.stats.gp || 0 : p.position === 'OL' ? '—' : 0}</td><td class="l" style="white-space:normal">${s.stats || p.position === 'OL' ? esc(careerLineJS(p.position, s.stats)) : '<span class="muted">No recorded stats</span>'}</td></tr>`).join('')}
    <tr><td class="l"><b>Career</b></td><td></td><td></td><td></td><td><b>${p.peakRating}</b></td><td><b>${p.gamesPlayed}</b></td><td class="l"><b>${esc(p.summary)}</b></td></tr></table>`;
}

// ---------------------------------------------------------------- RECORDS
// Everything comes from /api/v1/records (see records.js): the longest plays, best games and seasons, streaks and careers.
const RUI = { scope: 'all', group: 'plays' };
const recData = {};
let recLoading = false;
const recTeam = o => (o && (teamById(o.id) || { id: o.id, abbr: o.abbr, full: o.name, name: o.name, colors: o.colors || ['#555', '#999'] })) || null;
const recSig = () => { const S = NET.state && NET.state.season; return (S ? S.number + ':' + S.games.filter(g => g.result).length : '0') + '|' + ((NET.state && NET.state.historyIndex) || []).length; };
function recValue(c, v) {
  if (c.unit === 'time') return Math.floor(v / 60) + ':' + String(Math.round(v % 60)).padStart(2, '0');
  return v.toLocaleString('en-US');
}
const REC_UNIT = { yards: 'yds', points: 'pts', wins: 'wins', games: 'games', plays: 'plays', time: '' };
async function renderRecords() {
  const body = $('#recordsBody');
  if (!NET.online || !NET.state) { body.innerHTML = offlineNote(); return; }
  const sig = recSig(), cached = recData[RUI.scope];
  if (!cached || cached.sig !== sig) {
    if (recLoading) return;
    recLoading = true;
    if (!cached) body.innerHTML = '<div class="card"><div class="empty">Working out the record book…</div></div>';
    try {
      const r = await fetch('/api/v1/records?limit=10' + (RUI.scope === 'all' ? '' : '&season=' + RUI.scope), { cache: 'no-store' });
      if (!r.ok) throw new Error('bad');
      recData[RUI.scope] = { sig, data: await r.json() };
    } catch (e) { recLoading = false; if (!cached) body.innerHTML = '<div class="card"><div class="empty">Could not load the records. Try again in a moment.</div></div>'; return; }
    recLoading = false;
  }
  drawRecords();
}
async function recWatch(season, gid, n) { // open the replay of a record game, paused just before the play when there is one
  const cur = NET.state && NET.state.season && NET.state.season.number === season;
  let S; try { S = await seasonDetail(season); } catch (e) { return; }
  const g = (S.games || []).find(x => x.gid === gid); if (!g) return;
  watchLocal(g, 'replay', `Season ${season} · ${gameLabel(g)} · ${teamById(g.away) ? teamById(g.away).abbr : g.away} @ ${teamById(g.home) ? teamById(g.home).abbr : g.home}`, cur ? null : S.rosters);
  if (n) setTimeout(() => { try { Scrub.seekTo(n - 1); } catch (e) {} }, 60);
}
function drawRecords() {
  const body = $('#recordsBody'), D = recData[RUI.scope].data;
  const all = recData.all ? recData.all.data : D;
  const seasons = all.seasons.slice().sort((a, b) => b - a);
  let groups = D.groups;
  if (!groups.some(g => g.id === RUI.group)) RUI.group = groups[0] ? groups[0].id : 'plays';
  const grp = groups.find(g => g.id === RUI.group);
  const whenOf = e => e.game ? `S${e.game.season} ${esc(e.game.label || '')}` : '';
  const vsOf = e => e.game ? `${esc(e.game.away.abbr)} @ ${esc(e.game.home.abbr)}` : '';
  const holder = (c, e) => {
    const t = recTeam(e.team);
    if (e.player) return `<span class="rwho">${t ? crest(t, 34) : ''}<span style="min-width:0"><span class="nm">${esc(e.player.name)}<span class="pos">${esc(e.player.position || '')}</span></span><span class="muted" style="font-size:12px">${t ? esc(t.full) : ''}</span></span></span>`;
    if (t) return `<span class="rwho">${crest(t, 34)}<span style="min-width:0"><span class="nm">${esc(t.full)}</span></span></span>`;
    if (e.game) return `<span class="rwho"><span style="min-width:0"><span class="nm">${vsOf(e)}</span><span class="muted" style="font-size:12px">${e.game.score ? e.game.score.away + '–' + e.game.score.home : ''}</span></span></span>`;
    return '';
  };
  const detail = (c, e) => { // the line under the holder
    const bits = [];
    const scoreTxt = e.game && e.game.score && e.team && e.game.home && e.game.away ? (() => { const mine = e.team.id === e.game.home.id ? e.game.score.home : e.game.score.away, theirs = e.team.id === e.game.home.id ? e.game.score.away : e.game.score.home; return (mine > theirs ? 'W ' : mine < theirs ? 'L ' : 'T ') + mine + '–' + theirs; })() : '';
    if (c.key.startsWith('longest')) bits.push(`${e.opponent ? 'vs ' + esc(e.opponent.abbr) + ' · ' : ''}<span class="when">${whenOf(e)} · ${e.play.quarter <= 4 ? 'Q' + e.play.quarter : 'OT'} ${esc(e.play.clock)}</span>`);
    else if (c.key.startsWith('g_')) { const st = e.statLine || {}; bits.push(`${e.opponent ? 'vs ' + esc(e.opponent.abbr) + ' · ' : ''}<span class="when">${whenOf(e)}${scoreTxt ? ' · ' + scoreTxt : ''}</span>`); const x = recStatLine(c.key, st); if (x) bits.push(x); }
    else if (c.key.startsWith('t_')) bits.push(`${e.opponent ? 'vs ' + esc(e.opponent.abbr) + ' · ' : ''}<span class="when">${whenOf(e)}${scoreTxt ? ' · ' + scoreTxt : ''}${c.key === 't_qpts' && e.quarter ? ' · ' + (e.quarter <= 4 ? 'Q' + e.quarter : 'OT') : ''}</span>`);
    else if (c.key.startsWith('d_')) { const d = e.drive; bits.push(`${e.opponent ? 'vs ' + esc(e.opponent.abbr) + ' · ' : ''}<span class="when">${whenOf(e)}</span>`, `${d.plays} plays, ${d.yards} yards, ${Math.floor(d.seconds / 60)}:${String(d.seconds % 60).padStart(2, '0')}${d.from ? ' · from ' + esc(d.from) : ''}${d.result ? ' · ' + esc(d.result) : ''}`); }
    else if (c.key.startsWith('ts_')) bits.push(`<span class="when">Season ${e.season}</span> · ${esc(e.record)} · ${e.pointsFor} for, ${e.pointsAgainst} against`);
    else if (c.key.startsWith('s_')) bits.push(`<span class="when">Season ${e.season}</span>${e.gamesPlayed ? ' · ' + e.gamesPlayed + ' games' : ''}${e.inProgress ? '<span class="rtag live">In progress</span>' : ''}`);
    else if (c.key === 'st_win' || c.key === 'st_loss') bits.push(`${esc(e.from)} to ${esc(e.to)}${e.ongoing ? '<span class="rtag live">Active</span>' : ''}`);
    else if (c.key === 'st_titles' || c.key === 'st_finals') bits.push(`<span class="when">Seasons ${e.seasons.join(', ')}</span>`);
    else if (c.key.startsWith('c_')) bits.push(`<span class="when">${e.firstSeason === e.lastSeason ? 'Season ' + e.firstSeason : 'Seasons ' + e.firstSeason + '–' + e.lastSeason}</span> · ${e.seasons} season${e.seasons === 1 ? '' : 's'}<span class="rtag${e.status === 'active' ? ' live' : ''}">${esc(e.status)}</span>`);
    return bits;
  };
  const short = (c, e) => { // one line for the lower ranks
    const t = recTeam(e.team);
    const nm = e.player ? `<b>${esc(e.player.name)}</b>${t ? ' · ' + esc(t.abbr) : ''}` : t ? `<b>${esc(t.full)}</b>` : e.game ? `<b>${vsOf(e)}</b>` : '';
    const where = e.game ? `S${e.game.season} ${esc(e.game.label || '')}` : e.season ? 'S' + e.season : e.seasons && Array.isArray(e.seasons) ? 'S' + e.seasons.join(', S') : e.firstSeason ? (e.firstSeason === e.lastSeason ? 'S' + e.firstSeason : 'S' + e.firstSeason + '–S' + e.lastSeason) : '';
    return `${nm}<div class="sub">${where}${e.opponent && e.game ? ' · vs ' + esc(e.opponent.abbr) : ''}</div>`;
  };
  const card = c => {
    const top = c.entries[0], unit = REC_UNIT[c.unit] || '';
    if (!top) return `<div class="rcard"><h4>${esc(c.label)}</h4><div class="muted" style="font-size:13px">Not set yet.</div></div>`;
    const t = recTeam(top.team), col = t ? t.colors[0] : null;
    const watch = e => e.game ? `<a data-w="${e.game.season}|${esc(e.game.id)}|${e.play ? e.play.n : 0}" title="Watch the replay${e.play ? ' of this play' : ''}">▶</a>` : '';
    const tiedTxt = top.tied ? `<span class="rtag">Tied</span>` : '';
    return `<div class="rcard" style="${col ? '--rc:' + col : ''}"><h4>${esc(c.label)}</h4>
      <div class="rtop"><div class="rval">${recValue(c, top.value)}${unit ? '<small>' + unit + '</small>' : ''}</div>${holder(c, top)}</div>
      <div class="rsub">${detail(c, top).join('<br>')}${tiedTxt}</div>
      ${top.play && top.play.text ? `<div class="rplay">${esc(top.play.text)}</div>` : ''}
      ${top.game ? `<div class="ract"><button class="btn" data-w="${top.game.season}|${esc(top.game.id)}|${top.play ? top.play.n : 0}">▶ Watch ${top.play ? 'the play' : 'the game'}</button></div>` : ''}
      ${c.entries.length > 1 ? `<details class="rmore"><summary>Top ${c.entries.length}</summary>${listHTML(c)}</details>` : ''}
    </div>`;
  };
  // a card's full top-10 list is a second element so the summary can sit in the button row
  const listHTML = c => `<table class="rt">${c.entries.slice(1).map(e => `<tr><td class="rk">${e.tied ? 'T' : ''}${e.rank}</td><td>${short(c, e)}</td><td class="v">${recValue(c, e.value)}${watchLink(e)}</td></tr>`).join('')}</table>`;
  const watchLink = e => e.game ? `<a data-w="${e.game.season}|${esc(e.game.id)}|${e.play ? e.play.n : 0}" title="Watch the replay${e.play ? ' of this play' : ''}">▶</a>` : '';
  const seg = (name, opts) => `<div class="seg" data-seg="${name}">${opts.map(([v, l]) => `<button data-val="${v}" class="${String(RUI[name]) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  body.innerHTML = `
    <div class="card panel" style="margin-bottom:10px">
      <div class="fctl">
        <label><span class="lbl">Records from</span><select id="rScope"><option value="all"${RUI.scope === 'all' ? ' selected' : ''}>All time (${all.seasons.length} season${all.seasons.length === 1 ? '' : 's'})</option>${seasons.map(n => `<option value="${n}"${String(RUI.scope) === String(n) ? ' selected' : ''}>Season ${n} only</option>`).join('')}</select></label>
      </div>
      <div class="fsum" style="padding-bottom:10px"><span>${all.gamesAnalysed.toLocaleString('en-US')} games on record</span>${RUI.scope !== 'all' ? '<span>Streaks and careers need the all-time view</span>' : ''}</div>
      <div class="rnav">${groups.map(g => `<button data-g="${g.id}" class="${g.id === RUI.group ? 'on' : ''}">${esc(g.label)}</button>`).join('')}</div>
    </div>
    ${grp ? `<div class="rnote">${esc(grp.note || '')}</div><div class="rgrid">${grp.categories.map(c => card(c)).join('')}</div>` : '<div class="card"><div class="empty">No records yet. They appear as games are played.</div></div>'}`;
  body.querySelectorAll('[data-g]').forEach(b => b.onclick = () => { RUI.group = b.dataset.g; drawRecords(); });
  $('#rScope').onchange = e => { RUI.scope = e.target.value; renderRecords(); };
  body.onclick = e => { const a = e.target.closest('[data-w]'); if (!a) return; const [se, gid, n] = a.dataset.w.split('|'); recWatch(+se, gid, +n); };
}
// "514 yds, 36/48, 3 TD" style detail for a single-game stat line
function recStatLine(key, s) {
  const p = [];
  if (key === 'g_py' || key === 'g_pc' || key === 'g_ptd' || key === 'g_pint' || key === 'g_sk') { p.push((s.pc || 0) + '/' + (s.pa || 0) + ', ' + (s.py || 0) + ' yds'); if (s.ptd) p.push(s.ptd + ' TD'); if (s.pint) p.push(s.pint + ' INT'); }
  else if (key === 'g_ry' || key === 'g_ra' || key === 'g_rtd') { p.push((s.ra || 0) + ' carries, ' + (s.ry || 0) + ' yds'); if (s.rtd) p.push(s.rtd + ' TD'); }
  else if (key === 'g_recy' || key === 'g_rec' || key === 'g_rectd') { p.push((s.rec || 0) + ' catches, ' + (s.recy || 0) + ' yds'); if (s.rectd) p.push(s.rectd + ' TD'); }
  else if (key === 'g_fgm') p.push((s.fgm || 0) + '/' + (s.fga || 0) + ' FG' + (s.fglng ? ', long ' + s.fglng : ''));
  else if (key === 'g_tdtotal') { const b = []; if (s.rtd) b.push(s.rtd + ' rushing'); if (s.rectd) b.push(s.rectd + ' receiving'); if (s.krtd) b.push(s.krtd + ' kick return'); if (s.prtd) b.push(s.prtd + ' punt return'); if (s.deftd) b.push(s.deftd + ' defensive'); p.push(b.join(', ')); }
  else if (key === 'g_sacks' || key === 'g_tk' || key === 'g_ints' || key === 'g_ff') { if (s.tk) p.push(s.tk + ' tackles'); if (s.sacks) p.push(s.sacks + ' sacks'); if (s.ints) p.push(s.ints + ' INT'); if (s.ff) p.push(s.ff + ' forced fumbles'); }
  return p.join(' · ');
}

// ---------------------------------------------------------------- ADMIN
let adminKey = store.get('ifl-admin', true);
let adminMsg = null;
async function adminCall(action, body) {
  const r = await fetch('/api/admin/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin-Key': adminKey || '' }, body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'Request failed'), { status: r.status });
  return j;
}
function stadiumAdminHTML() {
  const V = (NET.state && NET.state.venues) || { stadiums: {}, homeAt: {} }, bv = NET.state && NET.state.bowlVenue, S = NET.state && NET.state.season;
  const rows = T.map(t => {
    const st = V.stadiums[t.id] || {};
    return `<tr data-id="${t.id}"><td class="l"><span class="tcell">${crest(t, 24)} ${esc(t.full)}</span></td>
      <td class="l"><input type="text" class="stName" maxlength="40" placeholder="No stadium" value="${esc(st.name || '')}"></td>
      <td class="l"><input type="text" class="stTown" maxlength="30" placeholder="${esc(t.city)}" value="${esc(st.town || '')}"></td>
      <td class="l"><select class="stAt"></select></td></tr>`;
  }).join('');
  const bowlTxt = bv ? (bv.name ? `${esc(bv.name)}, ${esc(bv.town)}` : esc(bv.town)) : '—';
  return `<div class="card panel" style="margin-top:12px"><div class="hd"><h3>Stadiums</h3><span class="muted" style="font-size:12.5px">Leave the name empty if a team has no stadium yet.</span></div>
    <div class="kv" style="padding-bottom:4px"><span>Season ${S ? S.number : ''} IFL Bowl</span><span><b>${bowlTxt}</b> <span class="muted">· ${S && S.number > 1 ? "previous champion's stadium (Miskauga if they have none)" : 'hosted by Miskauga, the founding team'}</span></span></div>
    <div class="tblscroll" style="padding:4px 12px 4px"><table class="t stadtbl"><tr><th style="text-align:left">Team</th><th style="text-align:left">Stadium name</th><th style="text-align:left">Town</th><th style="text-align:left">Home games without a stadium</th></tr>${rows}</table></div>
    <div class="muted" style="padding:6px 16px 0;font-size:12px">Teams without a stadium play home games at the stadium you pick, a neutral site with no home advantage unless that stadium's team is playing. With no stadiums at all, every team hosts in its own city. Changes apply to games that haven't started yet.</div>
    <div class="row" style="padding:10px 16px 6px"><button class="btn primary" id="btnStadiums">Save stadiums</button><button class="btn" id="btnStExport" title="Download these stadiums as a file">Export…</button><button class="btn" id="btnStImport" title="Load stadiums from a file you exported before">Import…</button><button class="btn" id="btnStClear" title="Empty the table (nothing changes until you press Save stadiums)">Clear all</button><input type="file" id="stFile" accept=".json,application/json" hidden></div>
    <div class="msg" id="stMsg" style="margin:0 16px 12px"></div></div>`;
}
function wireStadiumAdmin(act) {
  const V = (NET.state && NET.state.venues) || { stadiums: {}, homeAt: {} };
  const tbl = document.querySelector('.stadtbl'); if (!tbl) return;
  const refresh = () => { // the "home games at" choice only applies to teams without a stadium, and lists teams that have one
    const rows = [...tbl.querySelectorAll('tr[data-id]')];
    const owners = rows.filter(tr => tr.querySelector('.stName').value.trim()).map(tr => tr.dataset.id);
    rows.forEach(tr => {
      const id = tr.dataset.id, sel = tr.querySelector('.stAt'), has = !!tr.querySelector('.stName').value.trim();
      const prev = sel.value || V.homeAt[id] || '';
      if (has) { sel.innerHTML = '<option>Own stadium</option>'; sel.disabled = true; return; }
      sel.disabled = !owners.length;
      if (!owners.length) { sel.innerHTML = '<option>Own city (no stadiums yet)</option>'; return; }
      const def = owners.includes('MIS') ? 'MIS' : owners[0];
      sel.innerHTML = owners.map(o => { const nm = rows.find(x => x.dataset.id === o).querySelector('.stName').value.trim(); return `<option value="${o}">${esc(nm)} (${teamById(o).abbr})</option>`; }).join('');
      sel.value = owners.includes(prev) ? prev : def;
    });
  };
  tbl.querySelectorAll('.stName').forEach(i => i.addEventListener('input', refresh));
  refresh();
  const collect = () => { // what the table shows right now
    const stadiums = {}, homeAt = {};
    tbl.querySelectorAll('tr[data-id]').forEach(tr => {
      const id = tr.dataset.id, name = tr.querySelector('.stName').value.trim();
      let town = tr.querySelector('.stTown').value.trim();
      if (name) stadiums[id] = { name, town: town || teamById(id).city };
      else if (!tr.querySelector('.stAt').disabled) homeAt[id] = tr.querySelector('.stAt').value;
    });
    return { stadiums, homeAt };
  };
  const say = (text, kind) => { const m = $('#stMsg'); m.className = 'msg' + (kind ? ' ' + kind : ''); m.innerHTML = text || ''; };
  $('#btnStadiums').onclick = () => act(() => adminCall('stadiums', collect()), 'Stadiums saved. Upcoming games now use them.');
  // export: a small JSON file with the stadiums as they are in the table (including edits not saved yet)
  $('#btnStExport').onclick = () => {
    const c = collect(), n = Object.keys(c.stadiums).length;
    const blob = new Blob([JSON.stringify({ format: 'ifl-stadiums', version: 1, exportedAt: new Date().toISOString(), stadiums: c.stadiums, homeAt: c.homeAt }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'ifl-stadiums.json'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    say(`Exported ${n} stadium${n === 1 ? '' : 's'} to <b>ifl-stadiums.json</b>.`, 'ok');
  };
  // clear: empties every stadium in the table so the league can be saved with none (every team then hosts in its own city)
  $('#btnStClear').onclick = () => {
    tbl.querySelectorAll('tr[data-id]').forEach(tr => { tr.querySelector('.stName').value = ''; tr.querySelector('.stTown').value = ''; });
    refresh(); say('All stadiums cleared in the table. Press <b>Save stadiums</b> to apply it: every team will then host its home games in its own city.', 'ok');
  };
  // import: fills the table from the file so it can be checked; nothing changes in the league until "Save stadiums"
  $('#btnStImport').onclick = () => { $('#stFile').value = ''; $('#stFile').click(); };
  $('#stFile').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      if (f.size > 1e6) throw new Error('That file is too big to be a stadium list.');
      let d; try { d = JSON.parse(await f.text()); } catch (er) { throw new Error('That is not a stadium file (it is not valid JSON).'); }
      if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('That is not a stadium file.');
      if (d.format && d.format !== 'ifl-stadiums') throw new Error('That file is not an IFL stadium export.');
      const st = d.stadiums && typeof d.stadiums === 'object' && !Array.isArray(d.stadiums) ? d.stadiums : null; if (!st) throw new Error('That file has no stadiums in it.');
      const ha = d.homeAt && typeof d.homeAt === 'object' ? d.homeAt : {}, clean = (x, n) => String(x == null ? '' : x).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
      const known = new Set(T.map(t => t.id)), skipped = [], fixed = [];
      let loaded = 0;
      tbl.querySelectorAll('tr[data-id]').forEach(tr => { tr.querySelector('.stName').value = ''; tr.querySelector('.stTown').value = ''; });
      for (const [id, v] of Object.entries(st)) {
        if (!known.has(id)) { skipped.push(id); continue; }
        const name = clean(v && v.name, 40); if (!name) continue;
        const tr = tbl.querySelector('tr[data-id="' + id + '"]'); tr.querySelector('.stName').value = name;
        let town = clean(v.town, 30); if (!town) { town = teamById(id).city; fixed.push(teamById(id).abbr); } tr.querySelector('.stTown').value = town; loaded++;
      }
      refresh();
      let badHome = 0;
      for (const [id, owner] of Object.entries(ha)) {
        const tr = known.has(id) && tbl.querySelector('tr[data-id="' + id + '"]'), sel = tr && tr.querySelector('.stAt');
        if (!sel || sel.disabled || ![...sel.options].some(o => o.value === owner)) { badHome++; continue; }
        sel.value = owner;
      }
      const notes = [];
      if (skipped.length) notes.push(`${skipped.length} team${skipped.length === 1 ? '' : 's'} in the file (${esc(skipped.slice(0, 6).join(', '))}) ${skipped.length === 1 ? 'is' : 'are'} not in this league and ${skipped.length === 1 ? 'was' : 'were'} skipped`);
      if (fixed.length) notes.push('no town given for ' + esc(fixed.join(', ')) + ', so the team city is used');
      if (badHome) notes.push(`${badHome} "home games at" choice${badHome === 1 ? ' was' : 's were'} ignored (that team has its own stadium, or the host has none)`);
      say(`Loaded <b>${loaded}</b> stadium${loaded === 1 ? '' : 's'} from <b>${esc(f.name)}</b>. Look them over, then press <b>Save stadiums</b> to use them.${notes.length ? '<br>' + notes.join('; ') + '.' : ''}`, loaded ? 'ok' : 'err');
    } catch (er) { say(esc(er.message), 'err'); }
  };
}
// replay videos an admin saved on the server (made with ⬇ Video on any replay)
async function adminVideosCard(act) {
  const box = $('#adminVideos'); if (!box) return;
  let data; try { const r = await fetch('/api/v1/videos?limit=500', { cache: 'no-store' }); data = await r.json(); } catch (e) { box.innerHTML = '<div class="hd"><h3>Saved videos</h3></div><div class="empty">Could not load the list.</div>'; return; }
  if (!$('#adminVideos')) return;
  const mb = n => n <= 0 ? '0 MB' : n >= 1e9 ? (n / 1e9).toFixed(2) + ' GB' : Math.max(1, Math.round(n / 1e6)) + ' MB';
  const rows = data.videos.map(v => `<tr><td class="l">S${v.season} · ${esc(v.label || v.game)}</td><td class="l">${v.away ? esc(v.away.abbr) + ' @ ' + esc(v.home.abbr) : esc(v.game)}${v.score ? ' <span class="muted">' + v.score.away + '–' + v.score.home + '</span>' : ''}</td><td>${v.height ? v.height + 'p' + (v.fps || '') : ''}</td><td>${mb(v.bytes)}</td><td>${v.seconds ? Math.floor(v.seconds / 60) + ':' + String(Math.round(v.seconds % 60)).padStart(2, '0') : ''}</td><td class="l"><a href="${v.downloadUrl}" download>Download</a> · <a href="#" class="vdel" data-s="${v.season}" data-g="${esc(v.game)}" style="color:var(--bad)">Delete</a></td></tr>`).join('');
  box.innerHTML = `<div class="hd"><h3>Saved videos</h3><span class="muted" style="font-size:12.5px">${data.total} saved · ${mb(data.totalBytes)} on disk</span></div>` + (data.total
    ? `<div class="tblscroll"><table class="t"><tr><th style="text-align:left">Game</th><th style="text-align:left">Teams</th><th>Quality</th><th>Size</th><th>Length</th><th style="text-align:left"></th></tr>${rows}</table></div>`
    : '<div class="empty">No videos saved yet. Open any replay, choose <b>⬇ Video</b>, render it, and tick “Also save this video on the server”. Everyone can then download it instantly and the API serves it.</div>')
    + '<div class="muted" style="padding:8px 16px 14px;font-size:12px">Videos are stored in the data folder under <code>videos/</code>. Delete the ones you do not need to free the space.</div>';
  box.querySelectorAll('.vdel').forEach(a => a.onclick = e => { e.preventDefault(); if (confirm('Delete the saved video for ' + a.dataset.g + ' (season ' + a.dataset.s + ')? Anyone can still render it again.')) act(() => adminCall('deleteVideo', { season: +a.dataset.s, gid: a.dataset.g }), 'Video deleted.'); });
}
function renderAdmin() {
  const body = $('#adminBody');
  if (!NET.online) { body.innerHTML = offlineNote(); return; }
  if (!adminKey) {
    body.innerHTML = `<div class="card panel" style="max-width:460px"><div class="hd"><h3>Admin sign-in</h3></div>
      <form class="form" id="loginForm" style="grid-template-columns:1fr"><label>Admin password<input type="password" id="pw" autocomplete="current-password"></label>
      <div class="row"><button class="btn primary" type="submit">Sign in</button><span class="msg err" id="loginMsg"></span></div>
      <div class="hint muted" style="font-size:12px">The password is set by whoever runs the server (see README). Everyone else can watch without signing in.</div></form></div>`;
    $('#loginForm').onsubmit = async e => {
      e.preventDefault();
      adminKey = $('#pw').value;
      try { await adminCall('check'); store.set('ifl-admin', adminKey, true); renderAdmin(); }
      catch (er) { adminKey = null; $('#loginMsg').textContent = er.message; }
    };
    return;
  }
  const st = NET.state, s = st.settings, S = st.season;
  const played = S ? S.games.filter(g => g.result).length : 0;
  const total = S ? S.games.filter(g => !g.playoff).length + (S.teams.length === 24 ? 7 : 3) : 0;
  const lg = liveGame(), ng = nextGame();
  // the next round: the first game still to be played (not yet on air) and the others of that week
  const nowT = serverNow(), toGo = S ? S.games.filter(g => !g.result && !(g.airStart != null && g.airStart <= nowT)) : [];
  const nextRound = toGo.length ? { label: gameLabel(toGo[0]), games: toGo.filter(g => g.week === toGo[0].week), first: toGo[0] } : null;
  // can the start of the (next) season still be moved? Only before its first game has begun.
  const nowMs = serverNow(), started = !!S && S.games.some(g => g.result || (g.airStart != null && g.airStart <= nowMs));
  const firstAir = S ? S.games.reduce((m, g) => (g.airStart != null && g.airStart < m ? g.airStart : m), Infinity) : Infinity;
  let ss;
  if (S && !S.champion && !started) ss = { can: true, label: `Season ${S.number} kicks off`, when: isFinite(firstAir) ? firstAir : null };
  else if (S && S.champion && st.nextSeasonAt) ss = { can: true, label: `Season ${S.number + 1} is set to kick off`, when: st.nextSeasonAt };
  else if (S && S.champion) ss = { can: false, note: `Season ${S.number} is complete and the next season is not set to start automatically. Turn on "Start the next season automatically" in Schedule settings, or use "Start new season".` };
  else ss = { can: false, note: `Season ${S ? S.number : ''} is under way, so its start can no longer move. Once it ends, the next season's start can be changed here.` };
  const today = new Date(), todayStr = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
  body.innerHTML = `
  <div class="hgrid">
  <div>
    <div class="card panel" style="margin-bottom:12px"><div class="hd"><h3>Season start</h3></div>
      ${ss.can ? `<div class="kv"><span>${ss.label}</span><span><b>${ss.when ? fmtWhen(ss.when) : s.paused ? 'when the schedule is resumed' : '—'}</b></span></div>
      <div class="form"><label>New start date<input type="date" id="ssDate" min="${todayStr}"><span class="hint" id="ssHint">Games start at ${esc(s.dailyStart)} (First game each day, in Schedule settings), server time (${esc(st.tz)}).</span></label></div>
      <div class="row" style="padding:0 16px 14px"><button class="btn primary" id="btnSeasonStart" disabled>Change start date</button></div>`
      : `<div class="muted" style="padding:12px 16px 14px;font-size:13px">${esc(ss.note)}</div>`}
    </div>
    <div class="card panel" style="margin-bottom:12px"><div class="hd"><h3>Broadcast status</h3><span style="flex:1"></span><button class="btn" id="btnSignOut">Sign out</button></div>
      <div class="kv">
        <span>Season</span><span>${S ? 'Season ' + S.number + (S.champion ? ' (complete)' : '') : '—'}</span>
        <span>Games played</span><span>${played} of ${total}</span>
        <span>On air</span><span>${lg ? `${teamById(lg.away).abbr} @ ${teamById(lg.home).abbr} (${gameLabel(lg)})` : 'Nothing right now'}</span>
        <span>Next game</span><span>${ng ? `${teamById(ng.away).abbr} @ ${teamById(ng.home).abbr} · ${fmtWhen(ng.airStart)}` : s.paused ? 'Paused' : '—'}</span>
        <span>IFL Bowl</span><span>${S && S.champion ? 'Played' : st.estimatedEnd ? 'around ' + fmtWhen(st.estimatedEnd) : '—'}</span>
        <span>Schedule</span><span>${s.paused ? '<b style="color:var(--bad)">Paused</b>' : 'Running'}</span>
        ${st.nextSeasonAt ? `<span>Next season</span><span>${fmtWhen(st.nextSeasonAt)}</span>` : ''}
        <span>Server time zone</span><span>${esc(st.tz)}</span>
      </div>
      <div class="row" style="padding:0 16px 14px">
        <button class="btn ${s.paused ? 'primary' : ''}" id="btnPause">${s.paused ? 'Resume schedule…' : 'Pause schedule'}</button>
        ${!s.paused && nextRound ? '<button class="btn" id="btnNextRound">Set next round start…</button>' : ''}
        <button class="btn" id="btnAirNow" ${lg ? 'disabled' : ''}>Start next game now</button>
        <button class="btn" id="btnSimNext">Sim next game instantly</button>
      </div>
      <div id="resumePanel" class="hide" style="margin:0 16px 14px"></div>
    </div>
    <div class="card panel"><div class="hd"><h3>Season</h3></div>
      <div class="form">
        <label>New season first game<input type="datetime-local" id="nsAt"><span class="hint">Leave empty to start at the next daily slot.</span></label>
      </div>
      <div class="row" style="padding:0 16px 14px">
        <button class="btn" id="btnNewSeason">Start new season</button>
        <button class="btn" id="btnSimAll">Finish season instantly</button>
      </div>
      <div class="muted" style="padding:0 16px 14px;font-size:12px">Starting a new season archives the current one in History, even if it isn't finished. "Instantly" options skip the broadcast and only record results.</div>
    </div>
    <div class="card panel" style="margin-top:12px;border-color:color-mix(in srgb, var(--bad) 45%, var(--border))"><div class="hd"><h3 style="color:var(--bad)">Reset league</h3></div>
      <div class="muted" style="padding:12px 16px 0;font-size:13px">Starts over at <b>Season 1</b> with the original rosters. All seasons, history, records, injuries and roster changes are erased. Schedule settings and the admin password are kept. A backup of the old league is saved in the server's <code>data</code> folder. The first game uses the date above if set, otherwise the next daily slot.</div>
      <div class="form" style="grid-template-columns:1fr">
        <label>Type RESET to confirm<input type="text" id="resetConfirm" autocomplete="off" placeholder="RESET"></label>
      </div>
      <div class="row" style="padding:0 16px 14px"><button class="btn" id="btnReset" style="color:var(--bad);border-color:var(--bad)" disabled>Reset league to Season 1</button></div>
    </div>
  </div>
  <div class="card panel"><div class="hd"><h3>Schedule settings</h3></div>
    <form class="form" id="setForm">
      <label>First game each day<input type="time" id="sDaily" value="${s.dailyStart}"><span class="hint">Server time (${esc(st.tz)}).</span></label>
      <label>Season length (days)<input type="number" id="sDays" min="1" max="60" value="${s.seasonDays}"><span class="hint">From the first kickoff to the IFL Bowl. The last day is finals day.</span></label>
      <label>Minutes between game starts<input type="number" id="sGap" min="9" max="240" value="${s.gapMin}"><span class="hint">Games average 8 minutes. Longer games can delay the next kickoff.</span></label>
      <label>Break between seasons (days)<input type="number" id="sBreak" min="0" max="60" value="${s.breakDays}"><span class="hint">0 = next season starts the day after the IFL Bowl.</span></label>
      <label style="flex-direction:row;align-items:center;gap:8px;text-transform:none;letter-spacing:0;font-size:13px;color:var(--text)"><input type="checkbox" id="sAuto" ${s.autoNext ? 'checked' : ''}> Start the next season automatically</label>
    </form>
    <div class="kv" id="preview" style="padding-top:0"></div>
    <div class="row" style="padding:0 16px 14px"><button class="btn primary" id="btnSave">Save schedule</button><span class="msg" id="setMsg"></span></div>
  </div>
  </div>
  ${stadiumAdminHTML()}
  <div class="card panel" id="adminVideos" style="margin-top:12px"><div class="hd"><h3>Saved videos</h3></div><div class="empty">Loading…</div></div>
  <p class="msg ${adminMsg && adminMsg.err ? 'err' : 'ok'}" id="adminMsg">${adminMsg ? esc(adminMsg.text) : ''}</p>`;
  // mirrors the server's calendar: regular weeks spread over the first days, playoffs on the final day
  const preview = () => {
    const D = Math.max(1, Math.min(60, Math.round(+$('#sDays').value || 1)));
    const gap = Math.max(9, +$('#sGap').value || 9), brk = Math.max(0, Math.round(+$('#sBreak').value || 0));
    const [hh, mm] = ($('#sDaily').value || '19:00').split(':').map(Number);
    const regDays = Math.max(1, D - 1), semis = D - 1, fin = D - 1;
    const days = {};
    const cal = (NET.state && NET.state.calendar) || {}, nWeeks = cal.regWeeks || 10, perWeek = cal.perWeek || 4;
    for (let w = 1; w <= nWeeks; w++) { const d = Math.floor((w - 1) * regDays / nWeeks); (days[d] = days[d] || { weeks: [], n: 0 }).weeks.push(w); days[d].n += perWeek; }
    (days[semis] = days[semis] || { weeks: [], n: 0 }).semis = true; days[semis].n += perWeek === 12 ? 6 : 2;
    (days[fin] = days[fin] || { weeks: [], n: 0 }).bowl = true; days[fin].n += 1;
    const clock = m => String(Math.floor(m / 60) % 24).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
    const rows = Object.keys(days).map(Number).sort((a, b) => a - b).map(d => {
      const x = days[d], parts = [];
      if (x.weeks.length) parts.push(x.weeks.length > 1 ? `Weeks ${x.weeks[0]}–${x.weeks[x.weeks.length - 1]}` : `Week ${x.weeks[0]}`);
      if (x.semis) parts.push(perWeek === 12 ? 'Semifinals + conference championships' : 'Semifinals'); if (x.bowl) parts.push('IFL Bowl');
      const end = hh * 60 + mm + (x.n - 1) * gap + 7;
      return `<span>Day ${d + 1}</span><span>${parts.join(' + ')} · ${x.n} game${x.n === 1 ? '' : 's'}, ${clock(hh * 60 + mm)}–${clock(end)}${(x.n * gap > 1440) ? ' <b style="color:var(--bad)">(too many for one day)</b>' : ''}</span>`;
    });
    rows.push(`<span>Next season</span><span>${$('#sAuto').checked ? `starts on day ${D + brk + 1}` : 'started manually'}</span>`);
    if (cal.next && cal.next.teams > (cal.teamsNow || 0)) {
      const nd = Math.max(1, D - 1, cal.next.autoBump ? cal.next.recommendedDays - 1 : 0), per = {};
      for (let w = 1; w <= cal.next.weeks; w++) { const d = Math.floor((w - 1) * nd / cal.next.weeks); per[d] = (per[d] || 0) + cal.next.perWeek; }
      const most = Math.max(...Object.values(per)), end = hh * 60 + mm + (most - 1) * gap + 7;
      rows.push(`<span>From next season</span><span>${cal.next.teams} teams, ${cal.next.weeks} weeks of ${cal.next.perWeek} games · busiest night ${most} games, ${clock(hh * 60 + mm)}–${clock(end)}${cal.next.autoBump && D < cal.next.recommendedDays ? ` <span class="muted">(the season length moves to ${cal.next.recommendedDays} days automatically when the new teams join, unless you change it)</span>` : ''}</span>`);
    }
    $('#preview').innerHTML = rows.join('');
  };
  ['#sDaily', '#sDays', '#sGap', '#sBreak', '#sAuto'].forEach(id => { $(id).oninput = preview; $(id).onchange = preview; }); preview();
  const act = async (fn, okText) => { try { const res = await fn(); adminMsg = { text: typeof okText === 'function' ? okText(res) : okText }; NET.rev = 0; await poll(); renderAdmin(); } catch (er) { if (er.status === 401) { adminKey = null; store.del('ifl-admin', true); } adminMsg = { text: er.message, err: true }; renderAdmin(); } };
  $('#btnSignOut').onclick = () => { adminKey = null; store.del('ifl-admin', true); adminMsg = null; renderAdmin(); };
  // Resuming never starts a game by itself: the admin picks when the next round starts, then the schedule carries on as normal.
  const pad = n => String(n).padStart(2, '0'), localInput = ms => { const d = new Date(ms); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const openRound = resuming => {
    const panel = $('#resumePanel'); if (!panel.classList.contains('hide')) { panel.classList.add('hide'); return; }
    const slot = st.nextDailySlot || (serverNow() + 3600000), roundTxt = nextRound ? `${esc(nextRound.label)}: ${nextRound.games.length} game${nextRound.games.length === 1 ? '' : 's'}, starting with ${teamById(nextRound.first.away).abbr} @ ${teamById(nextRound.first.home).abbr}` : 'No games are left this season.';
    panel.innerHTML = `<div class="card" style="padding:12px 14px;background:var(--surface-2)">
      <div style="font-weight:800;margin-bottom:6px">${resuming ? 'Resume the schedule' : 'Move the next round'}</div>
      <div class="muted" style="font-size:13px;margin-bottom:8px">Next round: <b>${roundTxt}</b></div>
      <label class="lbl" for="rsAt">When should it start?</label>
      <input type="datetime-local" id="rsAt" value="${localInput(slot)}" style="max-width:260px">
      <div class="row" style="margin:8px 0;gap:6px;flex-wrap:wrap"><button class="btn" id="rsSlot" type="button">Next daily start</button><button class="btn" id="rs15" type="button">In 15 minutes</button><button class="btn" id="rsNow" type="button">Right now</button></div>
      <div class="muted" style="font-size:12.5px;margin-bottom:10px" id="rsHint"></div>
      <div class="row" style="gap:8px"><button class="btn primary" id="rsGo">${resuming ? 'Resume at this time' : 'Move it to this time'}</button><button class="btn" id="rsCancel">Cancel</button></div>
    </div>`;
    panel.classList.remove('hide');
    const inp = $('#rsAt'), hint = () => { const t = new Date(inp.value).getTime(); $('#rsHint').innerHTML = isFinite(t) ? `That round starts <b>${fmtWhen(t)}</b>. Games on the same day follow it ${s.gapMin} minutes apart, and every later day starts at ${esc(s.dailyStart)} as usual (server time, ${esc(st.tz)}).` : 'Pick a date and time.'; };
    inp.oninput = hint; hint();
    $('#rsSlot').onclick = () => { inp.value = localInput(slot); hint(); };
    $('#rs15').onclick = () => { inp.value = localInput(serverNow() + 15 * 60000); hint(); };
    $('#rsNow').onclick = () => go(serverNow());
    $('#rsCancel').onclick = () => panel.classList.add('hide');
    const go = at => { if (!isFinite(at)) { alert('Pick a date and time first.'); return; } act(() => adminCall('resume', { startAt: at }), res => res.nothingToSchedule ? 'Schedule resumed (no games are left this season).' : `Schedule resumed. ${res.round || 'The next round'} starts ${fmtWhen(res.firstGame)}.`); };
    $('#rsGo').onclick = () => go(new Date(inp.value).getTime());
  };
  $('#btnPause').onclick = () => { if (s.paused) openRound(true); else act(() => adminCall('pause', { paused: true }), 'Schedule paused.'); };
  if ($('#btnNextRound')) $('#btnNextRound').onclick = () => openRound(false);
  $('#btnAirNow').onclick = () => act(() => adminCall('airNow'), 'Next game is starting now.');
  $('#btnSimNext').onclick = () => act(() => adminCall('simNext'), 'Next game simulated.');
  $('#btnSimAll').onclick = () => { if (confirm('Finish the rest of this season instantly? Remaining games will not be broadcast.')) act(() => adminCall('simAll'), 'Season finished.'); };
  $('#resetConfirm').oninput = e => { $('#btnReset').disabled = e.target.value.trim() !== 'RESET'; };
  $('#btnReset').onclick = () => {
    if (!confirm('Erase the whole league and start over at Season 1? This cannot be undone from the site.')) return;
    const v = $('#nsAt').value; const at = v ? new Date(v).getTime() : null;
    act(async () => { const r = await adminCall('resetLeague', { confirm: $('#resetConfirm').value.trim(), startAt: at }); NET.history = null; for (const k in seasonCache) delete seasonCache[k]; histSel = null; followLive = true; return r; }, 'League reset. Season 1 is scheduled. The old league was backed up on the server.');
  };
  $('#btnNewSeason').onclick = () => {
    if (!confirm('Start a new season now? The current season will be moved to History.')) return;
    const v = $('#nsAt').value; const at = v ? new Date(v).getTime() : null;
    act(() => adminCall('newSeason', { startAt: at }), 'New season created.');
  };
  if (ss.can) {
    const dateEl = $('#ssDate'), btn = $('#btnSeasonStart');
    dateEl.oninput = () => { // show when the first game would actually kick off
      btn.disabled = !dateEl.value;
      if (!dateEl.value) return;
      const [y, m, d] = dateEl.value.split('-').map(Number), [hh, mm] = s.dailyStart.split(':').map(Number);
      let k = new Date(y, m - 1, d, hh, mm); if (k.getTime() < serverNow()) k = new Date(k.getTime() + 86400000);
      $('#ssHint').textContent = `First kickoff: ${fmtWhen(k.getTime())}. Games start at ${s.dailyStart} (First game each day, in Schedule settings), server time (${st.tz}).`;
    };
    btn.onclick = () => act(() => adminCall('seasonStart', { startDate: dateEl.value }), r => `Season start moved to ${fmtWhen(r.firstGame)}.${r.paused ? ' The schedule is paused, so games will be timed when you resume it.' : ''}`);
  }
  wireStadiumAdmin(act);
  adminVideosCard(act);
  $('#btnSave').onclick = () => act(() => adminCall('settings', { dailyStart: $('#sDaily').value, seasonDays: +$('#sDays').value, gapMin: +$('#sGap').value, breakDays: +$('#sBreak').value, autoNext: $('#sAuto').checked }), 'Schedule saved and games rescheduled.');
}

// ---------------------------------------------------------------- state changes
function onState() {
  if (NET.online) syncLive(false);
  renderBar(); renderTicker(); renderEvBanner();
  if (P) renderStage();
  if (view === 'home') renderHome();
  if (view === 'season') renderSeason();
  if (view === 'teams') renderTeams();
  if (view === 'timeline') renderTimeline();
  if (view === 'history' && !NET.history) renderHistory();
  if (view === 'former') renderFormer();
  if (view === 'records') renderRecords();
  if (view === 'admin' && !document.activeElement.closest('#adminBody')) renderAdmin();
}
// once a second: keep the broadcast bar countdown fresh and switch to newly started games
setInterval(() => {
  if (!NET.online) return;
  syncLive(false);
  renderBar(); renderTicker(); renderEvBanner(); patchLiveScores();
  if (P && P.o.mode === 'live' && vtime() < -PRE) pregame(-vtime());
}, 1000);
setInterval(poll, 10000);
setInterval(() => { if (view === 'home' && NET.online && !document.hidden) renderHome(); }, 15000);

// ---------------------------------------------------------------- init
(async function init() {
  await loadLogos();
  const query = new URLSearchParams(location.search);
  const demo = query.get('demo') === 'kyl-arg';
  if (demo) followLive = false;
  await poll();
  if (demo) {
    history.replaceState(null, '', location.pathname + '#/game');
    const highlight = query.get('play');
    if (highlight === 'bowl') {
      $('#bowlFinish').click();
    } else await showcase();
    if (highlight === 'blocked-punt' || highlight === 'contact') {
      const n = P.full.events.findIndex(e => highlight === 'blocked-punt'
        ? e.banner === 'BLOCKED PUNT'
        : e.kind === 'pass' && /pass deep/.test(e.text) && e.path?.at(-1)?.m === 'carry' && !e.banner && !/ran ob/.test(e.text));
      if (n >= 0) {
        Scrub.seekTo(n);
        P.vt = P.tl[n].start;
        P.paused = true;
        P.wall = performance.now();
        updateButtons();
      }
    }
    return;
  }
  if (!NET.online) {
    loadPlayer({ mode: 'exh', home: 'GHB', away: 'PAR', seed: String(Math.floor(Math.random() * 1e9)), label: 'Parikia @ Greene Hill' });
  } else if (!P) {
    // nothing scheduled: show an exhibition preview so the field isn't empty
    loadPlayer({ mode: 'exh', home: 'KYL', away: 'ARG', seed: '2', label: 'Silvers @ Polar Bears · Exhibition' });
  }
  renderBar();
  const tab = requestedTab() || store.get('ifl-tab') || (NET.online ? 'home' : 'game'); if (tab !== 'game') showView(NET.online || tab !== 'home' ? tab : 'game');
})();
})();
