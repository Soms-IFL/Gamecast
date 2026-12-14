/* International Football League — broadcast server.
 * Zero dependencies. Run with:  node server.js
 * Settings come from data/config.json (written by the setup scripts): { "port": 3000, "host": "0.0.0.0", "adminPassword": "..." }
 * Env vars override the file (all optional):
 *   PORT=3000                 port to listen on
 *   HOST=0.0.0.0              interface to bind
 *   IFL_ADMIN_PASSWORD=...    admin password (otherwise read from / generated into data/config.json)
 *   IFL_DATA_DIR=./data       where league data is saved
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const zlib = require('zlib');
const IFL = require('./public/engine.js');
const nextRound = require('./postseason');

const PUB = path.join(__dirname, 'public');
const preview = process.argv.includes('--preview');
const DATA_DIR = preview ? path.join(__dirname, '.preview') : path.resolve(process.env.IFL_DATA_DIR || path.join(__dirname, 'data'));
const DB_FILE = path.join(DATA_DIR, 'league.json');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
// Validate an existing save before creating directories, credentials or caches.
const checkUpgrade = process.argv.includes('--check-upgrade');
const expanding = process.argv.includes('--expand-season5');
function readSave() {
  let raw;
  try { raw = fs.readFileSync(DB_FILE, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT' && !checkUpgrade && !expanding) return null;
    throw error;
  }
  const save = JSON.parse(raw.trim());
  const s = save?.season;
  // A bootstrap database may specify the initial season counter and settings only.
  if (!s && !checkUpgrade && !expanding && save?.settings && Number.isInteger(save.seasonNo) &&
      Array.isArray(save.history) && !save.history.length) return save;
  if (!s?.rosters || !Array.isArray(s.games) || !Array.isArray(save.history) ||
      !save.settings || s.number !== save.seasonNo) {
    throw Error('Unsupported league file. Check the data folder or restore a complete backup.');
  }
  return save;
}
function canExpand(save) {
  const s = save.season;
  return s.number === 5 && save.settings.paused && !s.playoffs && !s.champion &&
    s.teams?.length === 12 && IFL.PRE_SPLIT.every(id => s.teams.includes(id) && s.rosters[id]?.length) &&
    s.games.every(g => !g.result && g.airStart == null) && s.stats && !Object.keys(s.stats).length;
}
let db = readSave();
if (checkUpgrade) {
  const s = db.season;
  const ids = s.teams || teamsFor(s.number);
  console.log(DB_FILE);
  console.log('Season %d | %d clubs | %d completed games | %d archived seasons | %s',
    s.number, ids.length, s.games.filter(g=>g.result).length, db.history.length,
    db.settings.paused ? 'paused' : 'active');
  if (canExpand(db)) console.log('Ready for node server.js --expand-season5 on a backed-up copy.');
  else if (s.number >= 5 && ids.length !== 24) {
    console.error('Do not expand this save. Check the season, pause status and played games. See UPDATE.txt.');
    process.exit(1);
  } else console.log('No conversion needed. Start normally.');
  process.exit(0);
}
if (expanding && !canExpand(db)) throw Error('Expected a paused, unplayed 12-club Season 5.');
const BREAK_MS = 60 * 1000; // minimum break after a game before the next can start
fs.mkdirSync(DATA_DIR, { recursive: true });
const thumbs = require('./thumbs.js')(path.join(DATA_DIR, 'thumbs')); // smaller copies of big logo files (originals untouched)
const videos = require('./videos.js')(path.join(DATA_DIR, 'videos'), { maxBytes: (+process.env.IFL_VIDEO_MAX_MB || 3072) * 1048576 }); // saved replay videos
const LOGO_W = 384; // width the site asks for; enough for a 190px logo on a 2x screen

// ------------------------------------------------------------------ config / password
function readJSON(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8').trim()); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; } }
function writeJSON(file, obj, pretty) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, pretty ? 2 : 0));
  fs.renameSync(tmp, file);
}
const config = readJSON(CONFIG_FILE, {});
const PORT = +process.env.PORT || +config.port || (preview ? 3055 : 3000);
const HOST = preview ? '127.0.0.1' : process.env.HOST || config.host || '0.0.0.0';
let ADMIN_PASSWORD = process.env.IFL_ADMIN_PASSWORD || config.adminPassword;
if (!ADMIN_PASSWORD) {
  ADMIN_PASSWORD = crypto.randomBytes(9).toString('base64url');
  config.adminPassword = ADMIN_PASSWORD;
  writeJSON(CONFIG_FILE, config, true);
  console.log('\n  No admin password was set, so one was generated and saved to ' + CONFIG_FILE + ':');
  console.log('  Admin password: ' + ADMIN_PASSWORD + '\n');
}
const PW_HASH = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
function checkPassword(pw) {
  if (typeof pw !== 'string' || !pw) return false;
  const h = crypto.createHash('sha256').update(pw).digest();
  return crypto.timingSafeEqual(h, PW_HASH);
}

// ------------------------------------------------------------------ database
const DEFAULT_SETTINGS = { dailyStart: '19:00', seasonDays: 4, gapMin: 10, breakDays: 0, autoNext: true, paused: false };

if (!db) db = { version: 2, rev: 1, settings: { ...DEFAULT_SETTINGS, ...(preview ? {paused:true, autoNext:false, seasonDays:9} : {}) }, seasonNo: preview ? 4 : 0, season: null, nextSeason: null, history: [] };
db.settings = Object.assign({}, DEFAULT_SETTINGS, db.settings);
// The league's stadiums. A brand-new league starts with these; after that the admin's Stadiums panel owns them
// (a league that already has its own list, even an empty one, is never overwritten). Teams without a stadium
// play home games at the stadium named in homeAt.
const DEFAULT_VENUES = {
  stadiums: {
    MIS: { name: 'Alloy Field', town: 'Miskauga' },
    LAI: { name: 'Maeve Golden Stadium', town: 'New Shelby' },
    GHB: { name: 'Unicellular Stadium', town: 'Greene Hill' },
    DEN: { name: 'Spearhead-Camdyn Field', town: 'Dennison' },
    KYL: { name: 'Kyleton Stadium', town: 'Kyleton' },
    ASH: { name: 'Enigma-Turing Field', town: 'Ashford' },
    ARG: { name: 'Argyros Stadium', town: 'Argiroupolis' },
    NSO: { name: 'Skyline Stadium', town: 'Kennedy Park' },
    NWT: { name: 'Stoneridge Stadium', town: 'Newtown' },
  },
  homeAt: { PAR: 'DEN', MON: 'GHB', BRV: 'NSO' },
};
db.venues = db.venues || JSON.parse(JSON.stringify(DEFAULT_VENUES));
delete db.settings.gamesPerDay; delete db.settings.autoNextHours; delete db.nextSeasonAt;
let dirty = false;
function touch() { db.rev++; dirty = true; }
function save() { if (!dirty) return; dirty = false; try { writeJSON(DB_FILE, db); } catch (e) { console.error('Save failed:', e.message); dirty = true; } }
setInterval(save, 2000);
process.on('SIGINT', () => { save(); process.exit(0); });
process.on('SIGTERM', () => { save(); process.exit(0); });

// ------------------------------------------------------------------ season calendar
// A season spans `seasonDays` calendar days. Regular-season weeks are spread over the first days,
// the last day holds all playoff rounds. Games on a day start at
// `dailyStart` and follow each other every `gapMin` minutes. All times are the server's local time.
// season format: how many regular-season weeks and games per week
function fmtOf(S) {
  if (!S) return nextFormat();
  const reg = S.games.filter(g => !g.playoff), weeks = reg.reduce((m, g) => Math.max(m, +g.week || 0), 0) || 10;
  return { weeks, perWeek: Math.round(reg.length / weeks) || 4 };
}
function recommendedDays(nTeams) { return nTeams >= 24 ? 9 : nTeams >= 12 ? 6 : nTeams >= 10 ? 5 : 4; }
function teamsFor(number) {
  return number >= 5 ? IFL.TEAMS.map(t => t.id) : number === 1 ? IFL.ORIGINAL_TEAMS : IFL.PRE_SPLIT;
}
const formats = new Map();
function nextFormat() {
  const ids = teamsFor(db.seasonNo + 1);
  if (!formats.has(ids.length)) {
    const w = IFL.makeSchedule(ids, 'probe');
    formats.set(ids.length, { weeks: w.length, perWeek: w[0].length, teams: ids.length });
  }
  return formats.get(ids.length);
}
function hhmm() { return db.settings.dailyStart.split(':').map(Number); }
function addDays(ms, n) { const d = new Date(ms); d.setDate(d.getDate() + n); d.setHours(0, 0, 0, 0); return d.getTime(); }
function slotTime(S, day, k) { const [hh, mm] = hhmm(); const d = new Date(S.day0); d.setDate(d.getDate() + day); d.setHours(hh, mm, 0, 0); return d.getTime() + k * db.settings.gapMin * 60000; }
// the next time a game day starts (the daily start time) that is still a little way off
function nextDailySlot(after) { const [hh, mm] = hhmm(); const d = new Date(after); d.setHours(hh, mm, 0, 0); if (d.getTime() < after + 60000) d.setDate(d.getDate() + 1); return d.getTime(); }
function firstDay(after) { const [hh, mm] = hhmm(); const d = new Date(after); d.setHours(hh, mm, 0, 0); if (d.getTime() < after) d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0); return d.getTime(); }
// Regular-season weeks are spread evenly over every day but the last; the last day is reserved for the playoffs.
function layout(s, F) {
  const D = s.seasonDays, regDays = Math.max(1, D - 1);
  return { regDays, semisDay: D - 1, finalDay: D - 1, weeks: (F || nextFormat()).weeks };
}
function weekDay(lay, week) { return Math.floor((week - 1) * lay.regDays / lay.weeks); }
function maxGamesPerDay(s, F) {
  F = F || nextFormat();
  const lay = layout(s, F), per = {};
  for (let w = 1; w <= F.weeks; w++) { const d = weekDay(lay, w); per[d] = (per[d] || 0) + F.perWeek; }
  per[lay.semisDay] = (per[lay.semisDay] || 0) + (F.perWeek === 12 ? 6 : 2); per[lay.finalDay] = (per[lay.finalDay] || 0) + 1;
  return Math.max(...Object.values(per));
}
function assignPlan(S) {
  const lay = layout(db.settings, fmtOf(S)), k = {};
  for (const g of S.games) {
    if (!g.playoff) g.day = weekDay(lay, g.week);
    else g.day = g.gid === 'P-F' ? lay.finalDay : lay.semisDay;
    k[g.day] = k[g.day] || 0; g.k = k[g.day]++;
  }
  return lay;
}
function liveGame(now) {
  if (!db.season) return null;
  return db.season.games.find(g => g.airStart != null && !g.result && g.airStart <= now && now < g.airStart + g.dur) || null;
}
function reschedule(forceFirstAt) {
  const S = db.season; if (!S) return;
  assignPlan(S);
  const now = Date.now();
  let t = now;
  for (const g of S.games) if (g.airStart != null && g.airStart <= now && !g.result) t = Math.max(t, g.airStart + g.dur + BREAK_MS);
  const pending = S.games.filter(g => !g.result && !(g.airStart != null && g.airStart <= now));
  if (db.settings.paused) { pending.forEach(g => g.airStart = null); touch(); return; }
  // An admin chose when the next round starts (S.hold): the games of that day follow one another from that moment, later days run on
  // the normal daily schedule. It lapses once that day's remaining games have started.
  const hold = S.hold && pending.some(g => g.day === S.hold.day) ? S.hold : null;
  if (!hold) S.hold = null;
  const gapMs = db.settings.gapMin * 60000;
  // far behind schedule (after a long pause or server downtime): push the whole calendar back by whole days
  if (pending.length && !forceFirstAt && !hold) {
    let guard = 0;
    while (slotTime(S, pending[0].day, pending[0].k) < t - 6 * 3600000 && guard++ < 1000) S.day0 = addDays(S.day0, 1);
  }
  let first = true;
  for (const g of pending) {
    const planned = hold && g.day === hold.day ? hold.at + (g.k - hold.k0) * gapMs : slotTime(S, g.day, g.k);
    // the IFL Bowl gets a 5-minute pregame show after the preceding round
    let floor = t;
    if (g.gid === 'P-F') { const semiEnd = Math.max(0, ...S.games.filter(x => x.playoff && x.gid !== 'P-F' && x.airStart != null).map(x => x.airStart + x.dur)); floor = Math.max(t, semiEnd + 5 * 60000); }
    const at = first && forceFirstAt ? Math.max(forceFirstAt, t) : Math.max(planned, floor);
    g.airStart = at; t = at + g.dur + BREAK_MS; first = false;
  }
  touch();
}
function estimateEnd() {
  const S = db.season; if (!S || db.settings.paused) return null;
  const lay = layout(db.settings, fmtOf(S));
  let last = 0;
  for (const g of S.games) if (g.airStart) last = Math.max(last, g.airStart + g.dur);
  if (!S.games.find(g => g.gid === 'P-F')) {
    const kf = S.games.filter(g => g.day === lay.finalDay && !g.playoff).length + (fmtOf(S).perWeek === 12 ? 6 : 2);
    last = Math.max(last, slotTime(S, lay.finalDay, kf) + 7.5 * 60000);
  }
  return last;
}

// ------------------------------------------------------------------ season lifecycle
function simOpts(g, rosters) { return { simVersion:g.simVersion, playoff: !!g.playoff, rosters: rosters || db.season.rosters, out: g.out || [], venue: g.venue || undefined }; }

// ------------------------------------------------------------------ stadiums & venues
// Rules:
//  * A team with a stadium hosts its home games there.
//  * A team without one plays its home games at a neutral stadium the admin picks (default: Miskauga's, else the first one).
//    The stadium's owner gets home advantage only if they're one of the two teams playing.
//  * The IFL Bowl: Season 1 is hosted by Miskauga (the founding team); after that by the previous season's champion.
//    If that champion has no stadium, it falls back to Miskauga.
//  * With no stadiums entered at all, every team hosts in its own city exactly as before.
//  * Only games that haven't started are ever changed, so played games keep how they were played.
const FOUNDER = 'MIS';
const squashTown = x => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
function townCoords(town, fallbackId) {
  const t = IFL.TEAMS.find(x => IFL.located(x) && squashTown(x.city) === squashTown(town)) || IFL.getTeam(fallbackId);
  return { x: t.x, z: t.z };
}
function stadiumVenue(owner) {
  const st = db.venues.stadiums[owner]; if (!st) return null;
  return Object.assign({ name: st.name, town: st.town, host: owner }, townCoords(st.town, owner));
}
function founderVenue() {
  const M = IFL.getTeam(FOUNDER);
  return stadiumVenue(FOUNDER) || { name: null, town: M.city, host: FOUNDER, x: M.x, z: M.z };
}
function bowlVenue(S) {
  if (!S || S.number <= 1) return founderVenue();
  const prev = db.history.find(h => h.number === S.number - 1);
  const champ = prev && prev.champion;
  return (champ && stadiumVenue(champ)) || founderVenue();
}
function venueFor(g, S) {
  if (g.gid === 'P-F') return bowlVenue(S);
  const own = stadiumVenue(g.home);
  if (own) return own;
  const owners = Object.keys(db.venues.stadiums);
  if (!owners.length) return null; // no stadiums at all: original home-city rule
  const pick = db.venues.homeAt[g.home];
  const neutral = owners.includes(pick) ? pick : owners.includes(FOUNDER) ? FOUNDER : owners[0];
  return stadiumVenue(neutral);
}
// give every game that hasn't started its venue; re-time the ones that changed
function applyVenues(S) {
  if (!S) return false;
  const now = Date.now();
  let changed = false;
  for (const g of S.games) {
    if (g.result || (g.airStart != null && g.airStart <= now)) continue;
    const v = venueFor(g, S);
    if (JSON.stringify(v || null) !== JSON.stringify(g.venue || null)) {
      if (v) g.venue = v; else delete g.venue;
      prepGame(g, S.rosters); changed = true;
    }
  }
  return changed;
}
function prepGame(g, rosters) {
  const sim = IFL.simulateGame(g.home, g.away, g.seed, simOpts(g, rosters));
  g.dur = Math.round(IFL.gameDuration(sim, IFL.stageOf(g)));
  return g;
}
function archiveSeason() {
  const S = db.season; if (!S) return;
  const st = IFL.standings(S.games.filter(g => !g.playoff));
  let runnerUp = null;
  const fin = S.games.find(g => g.gid === 'P-F');
  if (fin && fin.result) runnerUp = S.champion === fin.home ? fin.away : fin.home;
  db.history.unshift({
    number: S.number, seed: S.seed, format: S.format || null, teams: S.teams || IFL.ORIGINAL_TEAMS, startedAt: S.createdAt, endedAt: Date.now(), done: !!S.champion,
    champion: S.champion, runnerUp, seeds: S.playoffs ? S.playoffs.seeds : null, seedInfo: S.playoffs ? S.playoffs.info || null : null,
    standings: st.map(r => ({ id: r.id, w: r.w, l: r.l, t: r.t, pf: r.pf, pa: r.pa })),
    games: S.games.filter(g => g.result).map(g => ({ gid: g.gid, week: g.week, home: g.home, away: g.away, seed: g.seed, simVersion:g.simVersion, playoff: !!g.playoff, label: g.label || null, airStart: g.airStart, out: g.out || [], venue: g.venue || null, result: g.result })),
    stats: S.stats, rosters: S.rosters, offseason: S.offseason || null, teamRatings: S.teamRatings || null,
  });
}
function draftOrder(S) {
  const st = IFL.standings(S.games.filter(g => !g.playoff)); // best first
  const worstFirst = st.slice().reverse().map(r => r.id);
  if (!S.playoffs) return worstFirst;
  const fin = S.games.find(g => g.gid === 'P-F');
  const champ = S.champion, runner = fin && fin.result ? (champ === fin.home ? fin.away : fin.home) : null;
  const late = [runner, champ].filter(Boolean);
  const playoff = S.playoffs.seeds.filter(id => !late.includes(id));
  return worstFirst.filter(id => !S.playoffs.seeds.includes(id)).concat(worstFirst.filter(id => playoff.includes(id)), late);
}
function regularSchedule(teams, seed, rosters) {
  const weeks = IFL.makeSchedule(teams, seed);
  const games = [];
  weeks.forEach(w => w.forEach(g => games.push(prepGame({ gid: g.gid, week: g.week, home: g.home, away: g.away, seed: g.seed, simVersion:IFL.seasonSimulation(db.seasonNo), playoff: false, out: [], airStart: null, result: null }, rosters))));
  return { weeks, games };
}
function newSeason(firstGameAfter) {
  const prev = db.season;
  if (prev) archiveSeason();
  db.seasonNo++;
  const seed = 'S' + db.seasonNo + '-' + crypto.randomBytes(4).toString('hex');
  let rosters, report = null;
  if (prev && prev.rosters) { const o = IFL.offseason(prev.rosters, draftOrder(prev), seed, db.seasonNo); rosters = o.rosters; report = o.report; }
  else rosters = IFL.initialRosters();
  const teams = teamsFor(db.seasonNo);
  if (!prev) rosters = Object.fromEntries(teams.map(id => [id, rosters[id]]));
  const joined = teams.filter(id => !rosters[id]);
  for (const id of joined) rosters[id] = IFL.expansionRoster(id, rosters, seed);
  if (joined.length && report) report.expansion = joined;
  // a bigger league needs more nights: lengthen the season once when it grows (the admin can change it back)
  const wantDays = recommendedDays(teams.length);
  if (prev && joined.length && db.settings.seasonDays < wantDays && (!db.settings.expansionDays || teams.length === 24)) { db.settings.seasonDays = wantDays; db.settings.expansionDays = true; console.log('League grew: season length set to ' + wantDays + ' days.'); }
  const { weeks, games } = regularSchedule(teams, seed, rosters);
  db.season = { number: db.seasonNo, seed, format: 'div' + weeks.length, teams, divisions: IFL.divisionsFor(teams), createdAt: Date.now(), day0: firstDay(Math.max(Date.now(), firstGameAfter || 0)), games, stats: {}, playoffs: null, champion: null,
    rosters, injuries: {}, offseason: report, teamRatings: IFL.teamRatings(rosters) };
  if (report) console.log(`Offseason: ${report.retired.length} retirements, ${report.drafted.length} rookies drafted.`);
  if (joined.length) console.log('Expansion teams joined: ' + joined.map(id => IFL.getTeam(id).full).join(', '));
  db.nextSeason = null;
  applyVenues(db.season);
  reschedule();
  const g0 = games.slice().sort((a, b) => (a.airStart || 0) - (b.airStart || 0))[0];
  console.log(`Season ${db.seasonNo} created (${games.length} regular-season games). First game: ${g0.airStart ? new Date(g0.airStart).toLocaleString() : 'paused'}`);
}
function finalize(g) {
  const S = db.season;
  const sim = IFL.simulateGame(g.home, g.away, g.seed, simOpts(g));
  const sm = sim.summary();
  g.result = { score: sm.score, qs: sm.qs, ot: sm.ot, at: Date.now(), injuries: sm.injuries };
  applyInjuries(S, g, sm.injuries);
  if (g.airStart == null || g.airStart + g.dur > Date.now()) { g.airStart = Date.now() - g.dur; g.result.instant = true; } // simmed without airing
  for (const [pid, st] of Object.entries(sm.ps)) {
    const tot = S.stats[pid] || (S.stats[pid] = { gp: 0 });
    tot.gp++;
    for (const k in st) { if (/lng$/.test(k)) tot[k] = Math.max(tot[k] || 0, st[k]); else tot[k] = (tot[k] || 0) + st[k]; }
  }
  if (computeOuts(S)) reschedule();
  touch();
  const H = IFL.getTeam(g.home), A = IFL.getTeam(g.away);
  console.log(`Final: ${A.abbr} ${g.result.score[1]} @ ${H.abbr} ${g.result.score[0]}${g.result.ot ? ' (OT)' : ''}  [${g.label || 'Week ' + g.week}]`);
  advance();
}
// Injuries: a player hurt with "games: n" misses his team's next n games (99 = rest of season).
function applyInjuries(S, g, fresh) {
  for (const pid of g.out || []) { const inj = S.injuries[pid]; if (inj) { inj.left--; if (inj.left <= 0) delete S.injuries[pid]; } }
  for (const x of fresh || []) {
    if (x.games <= 0) continue;
    S.injuries[x.pid] = { team: x.team, name: x.name, short: x.short, pos: x.pos, part: x.part, total: x.games, left: x.games >= 99 ? 999 : x.games, gid: g.gid, week: g.week };
  }
}
// Work out who is inactive for every game that hasn't started yet; re-time games whose lineups changed.
function computeOuts(S) {
  const now = Date.now(), k = {};
  let changed = false;
  for (const g of S.games) {
    if (g.result || (g.airStart != null && g.airStart <= now)) continue;
    const out = [];
    for (const t of [g.home, g.away]) {
      const idx = k[t] || 0;
      for (const [pid, inj] of Object.entries(S.injuries)) if (inj.team === t && inj.left > idx) out.push(pid);
      k[t] = idx + 1;
    }
    out.sort();
    if (JSON.stringify(out) !== JSON.stringify(g.out || [])) { g.out = out; prepGame(g, S.rosters); changed = true; }
  }
  return changed;
}
function advance() {
  const S = db.season; if (!S) return;
  const reg = S.games.filter(g => !g.playoff);
  if (!S.playoffs && reg.every(g => g.result)) {
    const seeds = IFL.playoffSeeds(reg);
    const s = seeds.map(x => x.id);
    S.playoffs = { seeds: s, info: seeds };
  }
  if (S.playoffs && !S.champion) {
    const games = nextRound(S);
    if (games.length) {
      for (const game of games) S.games.push(prepGame({ ...game, week:'P', playoff:true, simVersion:IFL.seasonSimulation(S.number),
        seed:S.seed + game.gid.slice(1), out:[], airStart:null, result:null }));
      applyVenues(S); computeOuts(S); reschedule();
    }
  }
  const fin = S.games.find(g => g.gid === 'P-F');
  if (fin && fin.result && !S.champion) {
    S.champion = fin.result.score[0] > fin.result.score[1] ? fin.home : fin.away;
    S.endedAt = Date.now();
    planNextSeason();
    console.log(`${IFL.getTeam(S.champion).full} win the IFL Bowl!`);
    touch();
  }
}
// Next season begins on the day after this season's final day (plus any break days).
function planNextSeason() {
  const S = db.season;
  if (!S || !S.champion || !db.settings.autoNext) { db.nextSeason = null; return; }
  const day0 = Math.max(addDays(S.day0, db.settings.seasonDays + db.settings.breakDays), firstDay(Date.now() + 60000));
  const [hh, mm] = hhmm(); const first = new Date(day0); first.setHours(hh, mm, 0, 0);
  db.nextSeason = { firstGame: first.getTime(), createAt: Math.min(Date.now() + 30 * 60000, first.getTime() - 5 * 60000) };
}
function tick() {
  const now = Date.now();
  if (db.season) {
    for (const g of db.season.games) if (!g.result && g.airStart != null && g.airStart + g.dur <= now) finalize(g);
  }
  if (!db.settings.paused && db.nextSeason && now >= db.nextSeason.createAt) newSeason(db.nextSeason.firstGame - 1000);
  save();
}
// Opt-in conversion of a paused, unplayed twelve-club Season 5. Never run another draft.
if (expanding) {
  const S = db.season;
  const backup = path.join(DATA_DIR, 'pre-split-' + Date.now() + '.json');
  fs.copyFileSync(DB_FILE, backup, fs.constants.COPYFILE_EXCL);
  S.teams = teamsFor(5);
  const added = S.teams.filter(id => !S.rosters[id]);
  for (const id of added) S.rosters[id] = IFL.expansionRoster(id, S.rosters, S.seed);
  if (S.offseason) S.offseason.expansion = added;
  const { weeks, games } = regularSchedule(S.teams, S.seed, S.rosters);
  Object.assign(S, { games, format: 'div' + weeks.length, divisions: IFL.divisionsFor(S.teams),
    teamRatings: IFL.teamRatings(S.rosters) });
  db.settings.seasonDays = Math.max(db.settings.seasonDays, recommendedDays(S.teams.length));
  applyVenues(S);
  reschedule();
  writeJSON(DB_FILE, db);
  console.log('Season 5 expanded. Original saved to ' + backup);
  process.exit(0);
}
if (!db.season) newSeason();
// re-time games that haven't aired yet (e.g. after an update that changed broadcast pacing)
if (db.season) {
  // Pin old broadcasts before any re-timing. A started game must keep the
  // same plays even if this process was offline when its slot ended.
  const now=Date.now();
  let changed=false;
  for(const g of db.season.games){
    const version = IFL.fixtureSimulation(g, now);
    if (g.simVersion === version) continue;
    g.simVersion = version;
    changed = true;
  }
  changed=applyVenues(db.season)||changed;
  for (const g of db.season.games) if (!g.result && !(g.airStart != null && g.airStart <= now)) { const d = g.dur; prepGame(g, db.season.rosters); if (g.dur !== d) changed = true; }
  if (changed) reschedule();
}
setInterval(tick, 1000);
tick();

// ------------------------------------------------------------------ http helpers
const TYPES = { '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif' };
// Team logos: any image in public/logos named after the team (id, city, mascot or full name, any case/spacing).
const LOGO_DIR = path.join(PUB, 'logos');
const squash = x => String(x).toLowerCase().replace(/[^a-z0-9]/g, '');
function findLogos() {
  let files = [];
  try { files = fs.readdirSync(LOGO_DIR).filter(f => /\.(png|webp|svg|jpe?g|gif)$/i.test(f)); } catch (e) { return {}; }
  files.sort((a,b) => Number(/\.svg$/i.test(b)) - Number(/\.svg$/i.test(a)));
  const out = {};
  for (const t of IFL.TEAMS) {
    const keys = [t.id, t.city, t.name, t.city + t.name].map(squash);
    const hit = files.find(f => keys.includes(squash(f.replace(/\.[^.]+$/, ''))));
    if (hit) { let v = 0; try { v = Math.round(fs.statSync(path.join(LOGO_DIR, hit)).mtimeMs); } catch (e) {} out[t.id] = 'logos/' + encodeURIComponent(hit) + '?v=' + v + '&w=' + LOGO_W; }
  }
  return out;
}
function send(res, code, body, type) {
  res.writeHead(code, { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 16384) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
// ---- caching + compression
// Static files: logos (their URL carries a version) are cached for a year, other images for a day, and code/pages are
// revalidated with an ETag, so a returning visitor downloads nothing but a tiny "304 not modified" per file.
// Text is compressed with brotli or gzip (once per file, kept in memory).
const COMPRESSIBLE = /^(text\/|application\/(json|javascript)|image\/svg)/;
const pickEncoding = req => { const h = String(req.headers['accept-encoding'] || ''); return /\bbr\b/.test(h) ? 'br' : /\bgzip\b/.test(h) ? 'gzip' : null; };
function compress(enc, buf, quality) {
  return new Promise((resolve, reject) => {
    const cb = (e, out) => (e ? reject(e) : resolve(out));
    if (enc === 'br') zlib.brotliCompress(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: quality || 9, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length } }, cb);
    else zlib.gzip(buf, { level: quality ? 6 : 9 }, cb);
  });
}
const etagMatches = (header, etag) => !!header && String(header).split(',').some(x => x.trim().replace(/^W\//, '') === etag.replace(/^W\//, '') || x.trim() === '*');
const packed = new Map(); // "etag|encoding" -> compressed Buffer
function remember(key, make) {
  if (packed.has(key)) return packed.get(key);
  const p = make().catch(e => { packed.delete(key); throw e; });
  packed.set(key, p);
  if (packed.size > 200) packed.delete(packed.keys().next().value);
  return p;
}
async function serveStatic(req, res, p, url) {
  let rel; try { rel = decodeURIComponent(p === '/' ? '/index.html' : p); } catch (e) { return send(res, 400, 'Bad request', 'text/plain'); }
  if (rel === '/index.html') return servePage(req, res);
  const file = path.normalize(path.join(PUB, rel));
  if (!file.startsWith(PUB + path.sep)) return send(res, 403, 'Forbidden', 'text/plain');
  let st; try { st = await fs.promises.stat(file); } catch (e) { return send(res, 404, 'Not found', 'text/plain'); }
  if (!st.isFile()) return send(res, 404, 'Not found', 'text/plain');
  const ext = path.extname(file).toLowerCase(), type = TYPES[ext] || 'application/octet-stream';
  const isImage = /^image\//.test(type) && ext !== '.svg';
  // a smaller copy of a big logo, when the page asks for one (?w=384)
  const w = rel.startsWith('/logos/') ? +url.searchParams.get('w') : 0;
  const thumb = w ? thumbs.get(file, w) : null;
  const etag = 'W/"' + st.size.toString(36) + '-' + Math.round(st.mtimeMs).toString(36) + (thumb ? '-w' + w : '') + '"';
  // versioned URLs never change content: logos (?v=mtime) and the scripts the page links as app.js?v=… / engine.js?v=…
  const versioned = url.searchParams.has('v') && (rel.startsWith('/logos/') || rel === '/app.js' || rel === '/engine.js' || rel === '/video.js');
  const head = {
    'Content-Type': type, 'ETag': etag, 'X-Content-Type-Options': 'nosniff',
    'Cache-Control': versioned ? 'public, max-age=31536000, immutable' : isImage ? 'public, max-age=86400' : 'no-cache',
  };
  const squash = COMPRESSIBLE.test(type);
  if (squash) head['Vary'] = 'Accept-Encoding';
  if (etagMatches(req.headers['if-none-match'], etag)) { res.writeHead(304, head); return res.end(); }
  if (ext === '.mp4') return videos.streamVideo(req, res, file, st.size, head);
  const enc = squash ? pickEncoding(req) : null;
  if (enc) {
    const body = await remember(file + '|' + etag + '|' + enc, async () => compress(enc, await fs.promises.readFile(file), 9));
    res.writeHead(200, Object.assign({ 'Content-Encoding': enc, 'Content-Length': body.length }, head));
    return res.end(req.method === 'HEAD' ? undefined : body);
  }
  if (thumb) { res.writeHead(200, Object.assign({ 'Content-Length': thumb.length }, head)); return res.end(req.method === 'HEAD' ? undefined : thumb); }
  res.writeHead(200, Object.assign({ 'Content-Length': st.size }, head));
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}
// The page itself, prepared once per change so a visit needs as few round trips as possible:
//  * the scripts are linked as app.js?v=… / engine.js?v=…, so returning visitors use them straight from cache
//  * the logo list is written into the page (no /api/logos request) and the league state request starts in <head>,
//    while the scripts are still downloading, instead of after them
let pageCache = null;
async function renderPage() {
  const names = ['index.html', 'engine.js', 'app.js', 'video.js'];
  const sts = await Promise.all(names.map(n => fs.promises.stat(path.join(PUB, n))));
  const logosJson = JSON.stringify(findLogos());
  const sig = sts.map(s => s.size + '-' + Math.round(s.mtimeMs)).join('|') + '|' + logosJson;
  if (pageCache && pageCache.sig === sig) return pageCache;
  const ver = i => Math.round(sts[i].mtimeMs).toString(36) + sts[i].size.toString(36);
  let html = await fs.promises.readFile(path.join(PUB, 'index.html'), 'utf8');
  html = html.replace('<script src="engine.js"></script>', `<script src="engine.js?v=${ver(1)}"></script>`)
    .replace('<script src="app.js"></script>', `<script src="app.js?v=${ver(2)}"></script>`);
  const boot = '<script>window.IFL_BOOT={t0:Date.now(),video:"video.js?v=' + ver(3) + '",logos:' + logosJson.replace(/</g, '\\u003c') +
    ",state:fetch('/api/state',{cache:'no-store'}).then(function(r){r.t1=Date.now();return r},function(){return null})};</script>";
  html = html.replace('</title>', '</title>\n' + boot);
  const buf = Buffer.from(html);
  pageCache = { sig, buf, etag: 'W/"p-' + crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16) + '"' };
  return pageCache;
}
async function servePage(req, res) {
  const pg = await renderPage();
  const head = { 'Content-Type': 'text/html; charset=utf-8', 'ETag': pg.etag, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Vary': 'Accept-Encoding' };
  if (etagMatches(req.headers['if-none-match'], pg.etag)) { res.writeHead(304, head); return res.end(); }
  const enc = pickEncoding(req);
  const body = enc ? await remember('page|' + pg.etag + '|' + enc, () => compress(enc, pg.buf, 9)) : pg.buf;
  res.writeHead(200, Object.assign(enc ? { 'Content-Encoding': enc } : {}, { 'Content-Length': body.length }, head));
  res.end(req.method === 'HEAD' ? undefined : body);
}
// JSON API replies: compressed when big. `key` lets identical bodies share one compressed copy; `etag` allows a 304.
async function sendJSON(req, res, body, opt) {
  opt = opt || {};
  const json = typeof body === 'string' ? body : JSON.stringify(body);
  const head = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': opt.etag ? 'no-cache' : 'no-store', 'X-Content-Type-Options': 'nosniff', 'Vary': 'Accept-Encoding' };
  if (opt.now) head['X-Server-Now'] = String(opt.now);
  if (opt.etag) { head['ETag'] = opt.etag; if (etagMatches(req.headers['if-none-match'], opt.etag)) { res.writeHead(304, head); return res.end(); } }
  const enc = json.length > 1024 ? pickEncoding(req) : null;
  if (!enc) { res.writeHead(200, head); return res.end(json); }
  const buf = Buffer.from(json), out = opt.key ? await remember(opt.key + '|' + enc, () => compress(enc, buf, 4)) : await compress(enc, buf, 4);
  res.writeHead(200, Object.assign({ 'Content-Encoding': enc, 'Content-Length': out.length }, head));
  res.end(out);
}

const fails = new Map();
function rateLimited(ip) {
  const r = fails.get(ip); if (!r) return false;
  if (Date.now() - r.t > 60000) { fails.delete(ip); return false; }
  return r.n >= 10;
}
function noteFail(ip) { const r = fails.get(ip) || { n: 0, t: Date.now() }; r.n++; fails.set(ip, r); }

let stateCache = null;
function stateBody() { // cached per revision (and for at most 5s, as a safety net)
  const t = Date.now();
  if (!stateCache || stateCache.rev !== db.rev || t - stateCache.at > 5000) {
    const s = publicState(); delete s.now; // the clock travels in the X-Server-Now header so every viewer can share one body
    stateCache = { rev: db.rev, at: t, json: JSON.stringify(s) };
  }
  return stateCache;
}
function publicState() {
  const S = db.season;
  return {
    rev: db.rev, now: Date.now(), engineVersion: IFL.VERSION,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    settings: db.settings, calendar: Object.assign({ maxPerDay: maxGamesPerDay(db.settings, fmtOf(S)), regWeeks: fmtOf(S).weeks, perWeek: fmtOf(S).perWeek,
      next: Object.assign({ maxPerDay: maxGamesPerDay(db.settings, nextFormat()), recommendedDays: recommendedDays(nextFormat().teams), autoBump: !db.settings.expansionDays || db.seasonNo === 4 }, nextFormat()),
      teamsNow: S && S.teams ? S.teams.length : IFL.ORIGINAL_TEAMS.length }, layout(db.settings, fmtOf(S))),
    nextSeasonAt: db.nextSeason ? db.nextSeason.firstGame : null, estimatedEnd: estimateEnd(), nextDailySlot: nextDailySlot(Date.now()),
    season: S && { number: S.number, seed: S.seed, format: S.format, teams: S.teams || IFL.ORIGINAL_TEAMS, createdAt: S.createdAt, champion: S.champion, playoffs: S.playoffs, stats: S.stats,
      rosters: S.rosters, injuries: S.injuries, offseason: S.offseason || null, teamRatings: S.teamRatings || null,
      games: S.games.map(g => ({ gid: g.gid, week: g.week, home: g.home, away: g.away, seed: g.seed, simVersion:g.simVersion, playoff: g.playoff, label: g.label || null, airStart: g.airStart, dur: g.dur, out: g.out || [], venue: g.venue || null, result: g.result })) },
    venues: db.venues, bowlVenue: S ? bowlVenue(S) : null,
    historyIndex: db.history.map(h => ({ number: h.number, champion: h.champion, runnerUp: h.runnerUp, done: h.done, endedAt: h.endedAt, teamRatings: h.teamRatings || null })),
  };
}

// ------------------------------------------------------------------ admin actions
const admin = {
  check: () => ({ ok: true }),
  settings: b => {
    const s = Object.assign({}, db.settings); // validate on a copy so a bad value changes nothing
    if (b.dailyStart != null) { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(b.dailyStart)) throw new Error('Daily start must be HH:MM (24h).'); s.dailyStart = b.dailyStart; }
    if (b.seasonDays != null) { const n = Math.round(+b.seasonDays); if (!(n >= 1 && n <= 60)) throw new Error('Season length must be 1–60 days.'); s.seasonDays = n; }
    if (b.gapMin != null) { const n = Math.round(+b.gapMin); if (!(n >= 9 && n <= 240)) throw new Error('Minutes between games must be 9–240 (games average 8 minutes and can run longer).'); s.gapMin = n; }
    if (b.breakDays != null) { const n = Math.round(+b.breakDays); if (!(n >= 0 && n <= 60)) throw new Error('Break between seasons must be 0–60 days.'); s.breakDays = n; }
    if (b.autoNext != null) s.autoNext = !!b.autoNext;
    if (Math.max(maxGamesPerDay(s, fmtOf(db.season)), maxGamesPerDay(s, nextFormat())) * s.gapMin > 1440) throw new Error('That many games per day with that gap does not fit in one day. Use more season days or a shorter gap.');
    Object.assign(db.settings, s);
    if (db.season && db.season.champion) planNextSeason();
    reschedule();
    return { ok: true };
  },
  pause: b => {
    if (b && b.paused === false) return admin.resume(b); // never restarts on its own: the next round goes at a chosen time
    db.settings.paused = true; reschedule(); return { ok: true };
  },
  // Resume the schedule (or, while it is running, move the next round) so that the next round of games starts at startAt.
  // Without startAt it is the next daily start time. Games of that day follow from that moment; later days are as usual.
  resume: b => {
    const S = db.season, now = Date.now();
    if (!S) { db.settings.paused = false; reschedule(); return { ok: true }; }
    assignPlan(S);
    const pending = S.games.filter(g => !g.result && !(g.airStart != null && g.airStart <= now)).sort((a, c) => a.day - c.day || a.k - c.k);
    if (!pending.length) { db.settings.paused = false; reschedule(); return { ok: true, nothingToSchedule: true }; }
    let at = b && b.startAt != null && b.startAt !== '' ? +b.startAt : nextDailySlot(now);
    if (!(at > 0)) throw new Error('Pick a start time for the next round.');
    if (at < now - 90000) throw new Error('That time has already passed. Pick a time from now on, or choose "Right now".');
    if (at > now + 90 * 86400000) throw new Error('That is more than 90 days away.');
    at = Math.max(at, now);
    const first = pending[0], d = new Date(at); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - first.day);
    S.day0 = d.getTime(); // later days keep the normal daily schedule, counted from the chosen day
    S.hold = { day: first.day, k0: first.k, at };
    db.settings.paused = false;
    reschedule();
    return { ok: true, firstGame: first.airStart, round: first.label || ('Week ' + first.week), games: pending.filter(g => g.day === first.day && g.week === first.week).length };
  },
  airNow: () => {
    const now = Date.now();
    if (liveGame(now)) throw new Error('A game is already on air.');
    if (!db.season || !db.season.games.some(g => !g.result)) throw new Error('No games left to air this season.');
    db.settings.paused = false;
    reschedule(now + 3000);
    return { ok: true };
  },
  simNext: () => {
    const now = Date.now();
    const g = db.season && db.season.games.find(x => !x.result && !(x.airStart != null && x.airStart <= now));
    if (!g) throw new Error('No upcoming game to sim (a game may be on air).');
    finalize(g); reschedule();
    return { ok: true };
  },
  simAll: () => {
    let guard = 0;
    while (db.season && !db.season.champion && guard++ < db.season.games.length) {
      const now = Date.now();
      const g = db.season.games.find(x => !x.result && !(x.airStart != null && x.airStart <= now));
      if (!g) break;
      finalize(g);
    }
    reschedule();
    return { ok: true };
  },
  newSeason: b => {
    let at = b && b.startAt ? +b.startAt : null;
    if (at != null && !(at > 0)) throw new Error('Bad start time.');
    newSeason(at && at > Date.now() ? at : null);
    return { ok: true };
  },
  // Move the start of a season that hasn't begun. Works in two situations:
  //  1) The season exists but no game has started yet (for example the new season created after the IFL Bowl): its whole
  //     calendar moves, so Week 1 begins on the first daily slot at or after the chosen time.
  //  2) The last season is finished and the next one is waiting to be created automatically: its start is moved.
  // Games always start at "First game each day" (Schedule settings); this picks the day.
  seasonStart: b => {
    const now = Date.now(), [hh, mm] = hhmm();
    let at = NaN;
    const ymd = b && typeof b.startDate === 'string' && b.startDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (ymd) at = new Date(+ymd[1], +ymd[2] - 1, +ymd[3], hh, mm, 0, 0).getTime(); // a calendar date, read in the server's time zone
    else if (b && b.startAt != null) at = +b.startAt;
    if (!(at > 0)) throw new Error('Pick a start date.');
    if (at < now - 86400000) throw new Error('That date has already passed.');
    const S = db.season, day0 = firstDay(Math.max(now, at)), slot = new Date(day0); slot.setHours(hh, mm, 0, 0);
    if (!S) throw new Error('There is no season to schedule.');
    if (!S.champion) {
      if (S.games.some(g => g.result || (g.airStart != null && g.airStart <= now))) throw new Error('This season has already started, so its start date can no longer change. Use "Start new season" to archive it and begin another.');
      S.day0 = day0; S.hold = null;
      reschedule();
      return { ok: true, firstGame: slot.getTime(), paused: !!db.settings.paused };
    }
    if (!db.nextSeason) throw new Error('The next season is not set to start automatically. Use "Start new season" and choose its first game.');
    db.nextSeason = { firstGame: slot.getTime(), createAt: Math.min(db.nextSeason.createAt, slot.getTime() - 5 * 60000) };
    touch();
    return { ok: true, firstGame: slot.getTime(), pending: true };
  },
  // Wipe every season, all history and roster changes; start over at Season 1. Settings and password are kept.
  stadiums: b => {
    const clean = (x, n) => String(x == null ? '' : x).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
    const ids = IFL.TEAMS.map(t => t.id), stadiums = {}, homeAt = {};
    for (const [id, st] of Object.entries((b && b.stadiums) || {})) {
      if (!ids.includes(id) || !st) continue;
      const name = clean(st.name, 40), town = clean(st.town, 30);
      if (!name) continue;
      if (!town) throw new Error(`Give ${IFL.getTeam(id).full}'s stadium a town.`);
      stadiums[id] = { name, town };
    }
    for (const [id, owner] of Object.entries((b && b.homeAt) || {})) if (ids.includes(id) && stadiums[owner] && !stadiums[id]) homeAt[id] = owner;
    db.venues = { stadiums, homeAt };
    if (applyVenues(db.season)) reschedule();
    touch();
    return { ok: true };
  },
  deleteVideo: b => {
    const season = b && +b.season, gid = b && String(b.gid || '');
    if (!videos.remove(season, gid)) throw new Error('No saved video for that game.');
    return { ok: true };
  },
  resetLeague: b => {
    if (!b || b.confirm !== 'RESET') throw new Error('Type RESET to confirm.');
    let at = b.startAt ? +b.startAt : null;
    if (at != null && !(at > 0)) throw new Error('Bad start time.');
    const backup = path.join(DATA_DIR, 'backup-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json');
    writeJSON(backup, db);
    db = { version: 3, rev: db.rev + 1, settings: Object.assign({}, db.settings, { paused: false }), venues: db.venues, seasonNo: 0, season: null, nextSeason: null, history: [] };
    newSeason(at && at > Date.now() ? at : null);
    console.log('League reset to Season 1. Previous league saved to ' + backup);
    return { ok: true, backup: path.basename(backup) };
  },
};

// ------------------------------------------------------------------ public API (read-only, see API.md)
const publicApi = require('./api.js')({ IFL, getDb: () => db, liveGame, estimateEnd, findLogos, videos });

// ------------------------------------------------------------------ server
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/api/v1' || p.startsWith('/api/v1/')) return publicApi.handle(req, res, p.slice('/api/v1'.length), url.searchParams);
    if (p === '/api/state' && req.method === 'GET') {
      const since = +url.searchParams.get('rev'), now = Date.now();
      if (since && since === db.rev) return send(res, 200, { rev: db.rev, now, unchanged: true });
      // the full state is the same for every viewer until something changes, so build and compress it once
      const sc = stateBody();
      return sendJSON(req, res, sc.json, { now, key: 'state|' + sc.rev + '|' + sc.at });
    }
    if (p === '/api/logos' && req.method === 'GET') return send(res, 200, findLogos());
    if (p === '/api/history' && req.method === 'GET') return sendJSON(req, res, { history: db.history.map(h => Object.assign({}, h, { rosters: undefined, stats: undefined, offseason: undefined })) });
    const hm = p.match(/^\/api\/history\/(\d+)$/);
    if (hm && req.method === 'GET') {
      const h = db.history.find(x => x.number === +hm[1]);
      // an archived season never changes, so the browser can keep it and just ask "still the same?"
      return h ? sendJSON(req, res, h, { etag: 'W/"s' + h.number + '-' + h.endedAt + '"', key: 'hist|' + h.number + '|' + h.endedAt }) : send(res, 404, { error: 'No such season' });
    }
    // PUT /api/admin/video/<season>/<game>?w=&h=&fps=&seconds=&codec=   the body is the MP4 file
    const vm = p.match(/^\/api\/admin\/video\/(\d+)\/([A-Za-z0-9_-]+)$/);
    if (vm && req.method === 'PUT') {
      const ip = req.socket.remoteAddress || '?';
      const no = (code, msg) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Connection': 'close', 'Cache-Control': 'no-store' }); res.end(JSON.stringify({ error: msg }), () => req.destroy()); };
      if (rateLimited(ip)) return no(429, 'Too many wrong passwords. Try again in a minute.');
      if (!checkPassword(req.headers['x-admin-key'])) { noteFail(ip); return no(401, 'Wrong admin password.'); }
      const season = +vm[1], gid = vm[2].toUpperCase();
      const S = db.season && db.season.number === season ? db.season : db.history.find(h => h.number === season);
      const g = S && S.games.find(x => x.gid.toUpperCase() === gid);
      if (!g) return no(404, 'No game ' + gid + ' in season ' + season + '.');
      if (!g.result || (S === db.season && g.airStart != null && g.airStart + (g.dur || 0) > Date.now())) return no(409, 'That game has not finished airing, so it has no video yet.');
      try { const v = await videos.receive(req, season, gid, url.searchParams); return send(res, 200, { ok: true, video: { season: v.season, gid: v.gid, bytes: v.bytes } }); }
      catch (e) { return no(e.status || 500, e.message); }
    }
    if (p.startsWith('/api/admin/') && req.method === 'POST') {
      const ip = req.socket.remoteAddress || '?';
      if (rateLimited(ip)) return send(res, 429, { error: 'Too many wrong passwords. Try again in a minute.' });
      if (!checkPassword(req.headers['x-admin-key'])) { noteFail(ip); return send(res, 401, { error: 'Wrong admin password.' }); }
      const action = p.slice('/api/admin/'.length);
      if (!Object.prototype.hasOwnProperty.call(admin, action)) return send(res, 404, { error: 'Unknown action' });
      let body; try { body = await readBody(req); } catch (e) { return send(res, 400, { error: 'The request was not valid JSON (or was too large).' }); }
      try { const out = admin[action](body); save(); return send(res, 200, out); }
      catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p.startsWith('/api/')) return send(res, 404, { error: 'Not found' });
    // static files
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', 'text/plain');
    return await serveStatic(req, res, p, url);
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'Server error' });
  }
});
server.requestTimeout = 30 * 60 * 1000; // a saved video can be several hundred MB; headers still have to arrive within the normal 60s
server.listen(PORT, HOST, () => {
  console.log(`International Football League is live on http://localhost:${PORT}`);
  const lan = Object.values(os.networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => `http://${a.address}:${PORT}`);
  if (lan.length && HOST !== '127.0.0.1') console.log('Friends on your network can use: ' + lan.join('  '));
  console.log(`Data folder: ${DATA_DIR}`);
  // build the smaller logo copies in the background so the first visitor doesn't have to wait for them
  let files = []; try { files = fs.readdirSync(LOGO_DIR).filter(f => /\.png$/i.test(f)); } catch (e) {}
  const warm = () => { const f = files.shift(); if (!f) return; try { thumbs.get(path.join(LOGO_DIR, f), LOGO_W); } catch (e) {} setTimeout(warm, 100); };
  setTimeout(warm, 1500);
});
