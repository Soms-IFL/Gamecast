/* IFL Gamecast — public read-only REST API (v1).
 * Mounted by server.js under /api/v1. JSON in, JSON out, GET only, CORS open, no key needed.
 * See API.md for the endpoint reference.
 *
 * Spoiler rule: this API never reveals more than a viewer of the broadcast would know. A game that
 * has not aired has no score or plays; a game on air only exposes the plays that have already
 * finished airing, with the score as of that moment. Games are deterministic from their seed, so
 * the server re-simulates them on demand and cuts the result at the broadcast clock.
 */
'use strict';

const MAX_LIMIT = 200;
const RATE_PER_MIN = process.env.IFL_API_RATE != null ? +process.env.IFL_API_RATE : 120; // requests / minute / IP, 0 = off

// stat categories for /leaders: key -> [label, value function over a player's season stat line]
const CATEGORIES = {
  passingYards:   ['Passing Yards', s => s.py || 0],
  passingTD:      ['Passing TD', s => s.ptd || 0],
  rushingYards:   ['Rushing Yards', s => s.ry || 0],
  receivingYards: ['Receiving Yards', s => s.recy || 0],
  receptions:     ['Receptions', s => s.rec || 0],
  totalTD:        ['Total TD', s => (s.rtd || 0) + (s.rectd || 0) + (s.krtd || 0) + (s.prtd || 0) + (s.deftd || 0)],
  sacks:          ['Sacks', s => s.sacks || 0],
  interceptions:  ['Interceptions', s => s.ints || 0],
  tackles:        ['Tackles', s => s.tk || 0],
  fieldGoals:     ['Field Goals Made', s => s.fgm || 0],
};

module.exports = function createApi(ctx) {
  const { IFL, getDb, liveGame, estimateEnd, findLogos, videos } = ctx;

  class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
  const notFound = msg => new HttpError(404, msg);
  const bad = msg => new HttpError(400, msg);

  // ------------------------------------------------------------ small helpers
  const iso = ms => (ms == null ? null : new Date(ms).toISOString());
  const int = (v, d, lo, hi) => { if (v == null || v === '') return d; const n = Math.floor(+v); if (!Number.isFinite(n)) throw bad('Expected a whole number, got "' + v + '".'); return Math.max(lo, Math.min(hi, n)); };
  const round = (x, n) => { const k = Math.pow(10, n); return Math.round(x * k) / k; };
  // A game whose airtime is over counts as final even in the second before the server records its result.
  const gameStatus = (g, now) => g.result ? 'final' : (g.airStart == null || now < g.airStart) ? 'scheduled' : now < g.airStart + (g.dur || 0) ? 'live' : 'final';

  // "season" = the current season or an archived one, in one shape
  function seasonOf(q) {
    const db = getDb(), cur = db.season;
    const raw = q.get('season');
    if (raw == null || raw === '' || raw === 'current' || (cur && +raw === cur.number)) {
      if (!cur) throw notFound('No season has been created yet.');
      return { number: cur.number, current: true, S: cur, teams: cur.teams || IFL.ORIGINAL_TEAMS, games: cur.games, stats: cur.stats || {}, rosters: cur.rosters, champion: cur.champion, playoffs: cur.playoffs, injuries: cur.injuries || {}, ratings: cur.teamRatings || null };
    }
    if (!/^\d+$/.test(raw)) throw bad('season must be a number or "current".');
    const h = db.history.find(x => x.number === +raw);
    if (!h) throw notFound('No season ' + raw + '.');
    return { number: h.number, current: false, S: h, teams: h.teams || IFL.ORIGINAL_TEAMS, games: h.games, stats: h.stats || {}, rosters: h.rosters, champion: h.champion, playoffs: h.seeds ? { seeds: h.seeds, info: h.seedInfo } : null, injuries: {}, ratings: h.teamRatings || null };
  }

  let logos = null, logosAt = 0;
  function logoOf(id) { // re-scan the logo folder at most every 30s
    if (!logos || Date.now() - logosAt > 30000) { try { logos = findLogos(); } catch (e) { logos = {}; } logosAt = Date.now(); }
    return logos[id] ? '/' + logos[id].split('?')[0] : null;
  }
  function teamRef(id) {
    const t = IFL.getTeam(id);
    return { id: t.id, abbr: t.abbr, name: t.full, city: t.city, nickname: t.name, placeholder: !!t.placeholder, colors: t.colors, logo: logoOf(t.id) };
  }
  const divisionOf = (se, id) => { const d = IFL.divisionsFor(se.teams).find(x => x.teams.includes(id)); return d ? { id: d.id, name: d.name, conference: d.conference } : null; };
  function venueOut(v) { return v ? { name: v.name || null, town: v.town || null, host: v.host || null } : null; }

  // ------------------------------------------------------------ simulation cache (games are deterministic)
  const fullCache = new Map(), partCache = new Map(); // two LRUs so live snapshots never evict whole-game sims
  function remember(cache, max, key, make) {
    if (cache.has(key)) { const v = cache.get(key); cache.delete(key); cache.set(key, v); return v; }
    const v = make(); cache.set(key, v);
    if (cache.size > max) cache.delete(cache.keys().next().value);
    return v;
  }
  const gameOpts = (g, rosters) => ({ simVersion:g.simVersion, playoff: !!g.playoff, rosters, out: g.out || [], venue: g.venue || undefined });
  const gameKey = (se, g) => [se.number, g.gid, g.seed, g.simVersion??1, (g.out || []).join(','), g.venue ? g.venue.host + g.venue.town : ''].join('|');
  function fullSim(se, g) { // the finished game plus its broadcast timeline
    return remember(fullCache, 24, gameKey(se, g), () => {
      const sim = IFL.simulateGame(g.home, g.away, g.seed, gameOpts(g, se.rosters));
      return { sim, tl: IFL.timeline(sim.events, IFL.stageOf(g)) };
    });
  }
  // How many plays of a game on air have finished airing (same rule the web client uses).
  function playsAired(tl, elapsed) { let n = 0; while (n < tl.length && tl[n].start + tl[n].pre + tl[n].act <= elapsed) n++; return n; }
  function partialSim(se, g, n) { // a fresh Game stepped n plays forward: running stats and state
    return remember(partCache, 8, n + '|' + gameKey(se, g), () => {
      const game = new IFL.Game(g.home, g.away, Object.assign({ seed: g.seed }, gameOpts(g, se.rosters)));
      for (let i = 0; i < n; i++) game.step();
      return game;
    });
  }

  // What the broadcast shows right now for a game: { n, total, score, state, over }
  function liveView(se, g, now) {
    const { sim, tl } = fullSim(se, g);
    const n = playsAired(tl, Math.max(0, now - g.airStart));
    const ev = n ? sim.events[n - 1] : null;
    const st = ev ? ev.post : sim.events[0].pre;
    return { n, total: sim.events.length, sim, state: st, over: n >= sim.events.length };
  }

  // ------------------------------------------------------------ shapers
  function stateOut(st) {
    if (!st) return null;
    return { quarter: st.qtr, clock: IFL.fmtClock(st.clock), clockSeconds: st.clock, down: st.down, toGo: st.togo, possession: null, phase: st.phase, timeouts: { home: st.to[0], away: st.to[1] } };
  }
  function scoreOut(g, now, se) {
    const status = gameStatus(g, now);
    if (status === 'final') {
      let r = g.result;
      if (!r) { const sim = fullSim(se, g).sim; r = { score: sim.score, ot: sim.qtr >= 5 }; } // just finished airing, result not recorded yet
      return { status, home: r.score[0], away: r.score[1], ot: !!r.ot };
    }
    if (status === 'live' && se.current) { const v = liveView(se, g, now); return { status, home: v.state.score[0], away: v.state.score[1], ot: v.state.qtr >= 5 }; }
    return { status, home: null, away: null, ot: false };
  }
  function gameSummary(se, g, now) {
    const sc = scoreOut(g, now, se);
    const stage = IFL.stageOf(g);
    const out = {
      id: g.gid, simVersion:g.simVersion??1, season: se.number, week: g.week, label: g.label || null, stage, playoff: !!g.playoff,
      round: g.playoff ? g.label : null,
      conference: /^P-(OFC|RFC)-/.exec(g.gid)?.[1] || null,
      status: sc.status, startsAt: iso(g.airStart), startsAtMs: g.airStart == null ? null : g.airStart,
      home: Object.assign(teamRef(g.home), { score: sc.home }), away: Object.assign(teamRef(g.away), { score: sc.away }),
      overtime: sc.ot, venue: venueOut(g.venue),
    };
    if (sc.status === 'final') out.winner = sc.home > sc.away ? g.home : sc.away > sc.home ? g.away : null;
    return out;
  }
  function playerRef(p) { return { id: p.id, name: p.name, short: p.short, position: p.pos, number: p.num, team: IFL.TEAMS[p.team] ? IFL.TEAMS[p.team].id : String(p.id).split('-')[0] }; }
  function statLine(s) { const o = {}; for (const k in s) o[k] = s[k]; return o; }
  function playOut(ev, i, homeId, awayId) {
    return {
      n: i + 1, kind: ev.kind, quarter: ev.pre.qtr, clock: IFL.fmtClock(ev.pre.clock), situation: ev.preText || null, text: ev.text,
      possession: ev.pre.poss === 0 ? homeId : awayId, tags: ev.tags || [], banner: ev.banner || null,
      scoringTeam: ev.scoring == null ? null : (ev.scoring === 0 ? homeId : awayId),
      score: { home: ev.post.score[0], away: ev.post.score[1] },
    };
  }
  function quartersOut(sim) { // one entry per period for both teams (an overtime period shows 0 for the team that did not score)
    const n = Math.max(4, sim.qs[0].length, sim.qs[1].length), pad = a => Array.from({ length: n }, (_, i) => a[i] || 0);
    return { home: pad(sim.qs[0]), away: pad(sim.qs[1]) };
  }
  function boxOut(sim, se, g) { // sim = a Game (finished or stepped part-way)
    const side = ti => {
      const players = sim.teams[ti].players.filter(p => sim.ps[p.id]).map(p => Object.assign(playerRef(p), { stats: statLine(sim.ps[p.id]) }));
      return { team: teamRef(sim.teams[ti].id), stats: sim.ts[ti] ? statLine(sim.ts[ti]) : null, players };
    };
    return { home: side(0), away: side(1) };
  }
  function inactiveOut(se, g) {
    const ids = new Set(g.out || []), out = { home: [], away: [] };
    for (const [k, id] of [['home', g.home], ['away', g.away]]) for (const p of (se.rosters[id] || [])) if (ids.has(p.id)) out[k].push(playerRef(p));
    return out;
  }
  function recordRow(r) {
    return { team: teamRef(r.id), division: r.div, wins: r.w, losses: r.l, ties: r.t, pct: round(r.pct, 3), pointsFor: r.pf, pointsAgainst: r.pa, differential: r.pf - r.pa,
      home: r.hw + '-' + r.hl, away: r.aw + '-' + r.al, divisionRecord: r.dw + '-' + r.dl + (r.dt ? '-' + r.dt : ''), streak: r.strk };
  }

  // ------------------------------------------------------------ route handlers
  const routes = [];
  const route = (re, fn) => routes.push([re, fn]);

  route(/^$/, () => ({
    name: 'IFL Gamecast API', version: 1, docs: 'See API.md in the project, or request the links below.',
    endpoints: ['status', 'teams', 'teams/{id}', 'standings', 'games', 'games/live', 'games/{id}', 'games/{id}?play={n}', 'games/{id}/plays', 'games/{id}/timeline', 'games/live/stream', 'games/{id}/stream', 'games/{id}/video', 'videos', 'records', 'players/former', 'players/{id}', 'leaders', 'seasons', 'seasons/{n}'].map(e => '/api/v1/' + e),
    notes: 'Read-only. Add ?season=N to most endpoints to look at an archived season. Times are ISO-8601 UTC plus epoch ms. Nothing is revealed before it has aired.',
  }));

  route(/^status$/, (q, now) => {
    const db = getDb(), S = db.season;
    const live = liveGame(now);
    const upcoming = S ? S.games.filter(g => !g.result && g.airStart != null && g.airStart > now).sort((a, b) => a.airStart - b.airStart)[0] : null;
    const se = S && seasonOf(new URLSearchParams());
    return {
      now: iso(now), nowMs: now, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, engineVersion: IFL.VERSION,
      season: S ? { number: S.number, champion: S.champion, gamesPlayed: S.games.filter(g => g.result).length, gamesTotal: S.games.length, playoffsStarted: !!S.playoffs, done: !!S.champion } : null,
      paused: !!db.settings.paused,
      live: live ? gameSummary(se, live, now) : null,
      next: upcoming ? gameSummary(se, upcoming, now) : null,
      nextSeasonStartsAt: db.nextSeason ? iso(db.nextSeason.firstGame) : null,
      estimatedSeasonEnd: iso(estimateEnd()),
    };
  });

  route(/^teams$/, q => {
    const se = seasonOf(q), recs = {};
    IFL.standings(se.games.filter(g => !g.playoff)).forEach(r => recs[r.id] = r);
    return { season: se.number, teams: se.teams.map(id => {
      const r = recs[id], rt = se.ratings && se.ratings[id];
      return Object.assign(teamRef(id), { division: divisionOf(se, id), record: r ? r.w + '-' + r.l + (r.t ? '-' + r.t : '') : '0-0', rating: rt || null });
    }) };
  });

  route(/^teams\/([A-Za-z]{3})$/, (q, now, m) => {
    const id = m[1].toUpperCase(), se = seasonOf(q);
    if (!se.teams.includes(id)) throw notFound('Team ' + id + ' did not play in season ' + se.number + '.');
    const st = IFL.standings(se.games.filter(g => !g.playoff)).find(r => r.id === id);
    const venues = getDb().venues || { stadiums: {} };
    const roster = (se.rosters[id] || []).map(p => {
      const inj = se.injuries[p.id];
      return Object.assign(playerRef(p), { rating: p.r, age: p.age, yearsPro: p.yrs, injury: inj ? { part: inj.part, gamesLeft: inj.left >= 999 ? null : inj.left, seasonEnding: inj.left >= 999 } : null, stats: se.stats[p.id] ? statLine(se.stats[p.id]) : null });
    });
    const mine = se.games.filter(g => g.home === id || g.away === id).sort((a, b) => (a.airStart == null) - (b.airStart == null) || a.airStart - b.airStart);
    return Object.assign(teamRef(id), {
      season: se.number, division: divisionOf(se, id), rating: se.ratings && se.ratings[id] || null,
      stadium: venues.stadiums && venues.stadiums[id] ? venues.stadiums[id] : null,
      record: st ? recordRow(st) : null, roster,
      schedule: mine.map(g => gameSummary(se, g, now)),
    });
  });

  function standingsFor(q) {
    const se = seasonOf(q), games = se.games.filter(g => !g.playoff);
    const divs = IFL.divisionStandings(games.length ? games : []);
    const overall = IFL.standings(games).map((r, i) => Object.assign({ rank: i + 1 }, recordRow(r)));
    return {
      season: se.number, regularSeasonGamesPlayed: games.filter(g => g.result).length, regularSeasonGames: games.length,
      divisions: divs.map(d => ({ id: d.id, name: d.name, conference: d.conference, teams: d.rows.map((r, i) => Object.assign({ rank: i + 1 }, recordRow(r))) })),
      overall,
      playoffs: se.playoffs ? { seeds: (se.playoffs.info || se.playoffs.seeds.map((id, i) => ({ id, seed: i + 1 }))).map(x => Object.assign({ seed: x.seed, conference: x.conference }, teamRef(x.id), { qualified: x.how || null })) } : null,
      champion: se.champion ? teamRef(se.champion) : null,
    };
  }
  route(/^standings$/, standingsFor);

  route(/^games$/, (q, now) => {
    const se = seasonOf(q);
    const limit = int(q.get('limit'), 50, 1, MAX_LIMIT), offset = int(q.get('offset'), 0, 0, 1e6);
    const wk = q.get('week'), team = (q.get('team') || '').toUpperCase(), status = q.get('status'), po = q.get('playoff');
    if (status && !['scheduled', 'live', 'final'].includes(status)) throw bad('status must be scheduled, live or final.');
    if (team && !se.teams.includes(team)) throw notFound('Team ' + team + ' did not play in season ' + se.number + '.');
    let list = se.games.filter(g =>
      (wk == null || String(g.week).toUpperCase() === wk.toUpperCase()) &&
      (!team || g.home === team || g.away === team) &&
      (po == null || !!g.playoff === (po === 'true' || po === '1')) &&
      (!status || gameStatus(g, now) === status));
    list.sort((a, b) => (a.airStart == null) - (b.airStart == null) || a.airStart - b.airStart || (a.gid < b.gid ? -1 : 1));
    return { season: se.number, total: list.length, offset, limit, games: list.slice(offset, offset + limit).map(g => gameSummary(se, g, now)) };
  });

  route(/^games\/live$/, (q, now) => {
    const g = liveGame(now);
    if (!g) return { live: false, game: null };
    return Object.assign({ live: true }, gameDetail(seasonOf(new URLSearchParams()), g, now, { plays: int(q.get('plays'), 5, 0, MAX_LIMIT) }));
  });

  // ---- saved replay videos (made in the browser, saved on the server by an admin)
  function videoOut(se, g) {
    const v = videos ? videos.info(se.number, g.gid) : null;
    if (!v) return null;
    const url = '/api/v1/games/' + g.gid + '/video' + (se.current ? '' : '?season=' + se.number);
    return { available: true, url, downloadUrl: url + (se.current ? '?' : '&') + 'download=1', bytes: v.bytes, width: v.width, height: v.height, fps: v.fps, seconds: v.seconds, codec: v.codec, savedAt: iso(v.savedAt), contentType: 'video/mp4' };
  }
  function gameDetail(se, g, now, opt) {
    const sum = gameSummary(se, g, now), status = sum.status;
    const out = { game: sum, inactive: inactiveOut(se, g), venue: venueOut(g.venue) };
    const popts = { rosters: se.rosters, out: g.out || [], simVersion:g.simVersion, playoff: !!g.playoff, venue: g.venue || undefined };
    if (status === 'scheduled') {
      out.winProbability = { home: round(IFL.pregameWinProb(g.home, g.away, popts), 3), basis: 'pregame' };
      return out;
    }
    if (status === 'live') {
      const v = liveView(se, g, now), part = partialSim(se, g, v.n), st = v.state;
      out.progress = { playsAired: v.n, playsTotal: null };
      out.situation = Object.assign(stateOut(st), { possession: st.poss === 0 ? g.home : g.away });
      out.quarters = quartersOut(part);
      out.winProbability = { home: round(IFL.winProb(part), 3), basis: 'live' };
      out.box = boxOut(part, se, g);
      if (opt && opt.plays) out.recentPlays = v.sim.events.slice(Math.max(0, v.n - opt.plays), v.n).map((ev, i) => playOut(ev, Math.max(0, v.n - opt.plays) + i, g.home, g.away));
      return out;
    }
    const { sim } = fullSim(se, g);
    out.quarters = quartersOut(sim);
    out.progress = { playsAired: sim.events.length, playsTotal: sim.events.length };
    out.box = boxOut(sim, se, g);
    out.scoring = sim.events.map((ev, i) => ev.scoring == null ? null : playOut(ev, i, g.home, g.away)).filter(Boolean);
    out.video = videoOut(se, g);
    return out;
  }

  function findGame(se, id) {
    const g = se.games.find(x => x.gid.toUpperCase() === id.toUpperCase());
    if (!g) throw notFound('No game "' + id + '" in season ' + se.number + '.');
    return g;
  }

  // ---- replay scrubbing: a game as it stood after a given play, and a per-play timeline to draw a scrubber from.
  // Same no-spoiler rule as everything else: a game on air can only be scrubbed up to its last aired play.
  const playsAvailable = (se, g, now, status) => status === 'scheduled' ? 0 : status === 'final' ? fullSim(se, g).sim.events.length : playsAired(fullSim(se, g).tl, Math.max(0, now - g.airStart));
  function gameAt(se, g, now, want) {
    const status = gameStatus(g, now), avail = playsAvailable(se, g, now, status);
    if (status === 'scheduled') throw new HttpError(409, 'This game has not started yet.');
    const n = Math.min(want, avail), { sim } = fullSim(se, g), part = partialSim(se, g, n);
    const ev = n ? sim.events[n - 1] : null, st = ev ? ev.post : sim.events[0].pre;
    return {
      game: gameSummary(se, g, now), at: { play: n, of: status === 'final' ? avail : null, playsAvailable: avail, clamped: want > avail },
      score: { home: st.score[0], away: st.score[1] },
      situation: Object.assign(stateOut(st), { possession: st.poss === 0 ? g.home : g.away }),
      quarters: quartersOut(part), winProbability: { home: round(IFL.winProb(part), 3) },
      play: ev ? playOut(ev, n - 1, g.home, g.away) : null,
      next: n < avail ? playOut(sim.events[n], n, g.home, g.away) : null,
      box: boxOut(part, se, g),
    };
  }
  const tlCache = new Map();
  function timelineOf(se, g) { // every play once: score, clock and win probability after it, and when it finished airing
    return remember(tlCache, 12, gameKey(se, g), () => {
      const { sim, tl } = fullSim(se, g);
      const step = new IFL.Game(g.home, g.away, Object.assign({ seed: g.seed }, gameOpts(g, se.rosters)));
      return sim.events.map((ev, i) => {
        step.step();
        return { n: i + 1, quarter: ev.pre.qtr, clock: IFL.fmtClock(ev.pre.clock), kind: ev.kind, banner: ev.banner || null,
          possession: ev.pre.poss === 0 ? g.home : g.away, scoringTeam: ev.scoring == null ? null : ev.scoring === 0 ? g.home : g.away,
          score: { home: ev.post.score[0], away: ev.post.score[1] }, winProbability: round(IFL.winProb(step), 3),
          airedAtMs: Math.round(tl[i].start + tl[i].pre + tl[i].act) };
      });
    });
  }
  route(/^games\/([A-Za-z0-9_-]+)\/timeline$/, (q, now, m) => {
    const se = seasonOf(q), g = findGame(se, m[1]), status = gameStatus(g, now), avail = playsAvailable(se, g, now, status);
    const rows = status === 'scheduled' ? [] : timelineOf(se, g).slice(0, avail);
    const quarters = [], scoring = [];
    rows.forEach((r, i) => { if (!i || r.quarter !== rows[i - 1].quarter) quarters.push({ quarter: r.quarter, firstPlay: r.n }); if (r.scoringTeam) scoring.push(r.n); });
    return { game: g.gid, season: se.number, status, plays: avail, total: status === 'final' ? avail : null, quarters, scoringPlays: scoring, timeline: rows };
  });

  route(/^games\/([A-Za-z0-9_-]+)$/, (q, now, m) => {
    const se = seasonOf(q), g = findGame(se, m[1]);
    return q.has('play') ? gameAt(se, g, now, int(q.get('play'), 0, 0, 100000)) : gameDetail(se, g, now);
  });

  route(/^games\/([A-Za-z0-9_-]+)\/plays$/, (q, now, m) => {
    const se = seasonOf(q), g = findGame(se, m[1]), status = gameStatus(g, now);
    const since = int(q.get('since'), 0, 0, 1e6), limit = int(q.get('limit'), MAX_LIMIT, 1, 1000);
    if (status === 'scheduled') return { game: g.gid, season: se.number, status, total: 0, plays: [] };
    let upto;
    const { sim, tl } = fullSim(se, g);
    if (status === 'final') upto = sim.events.length; else upto = playsAired(tl, Math.max(0, now - g.airStart));
    const plays = sim.events.slice(since, Math.min(upto, since + limit)).map((ev, i) => playOut(ev, since + i, g.home, g.away));
    return { game: g.gid, season: se.number, status, total: upto, since, next: since + plays.length, plays };
  });

  // ------------------------------------------------------------ careers
  // Rebuilt from every season's rosters and stats (player ids are never reused), plus the retirements each
  // offseason report records. A player is "active" on a current roster, "retired" if an offseason recorded it,
  // and "former" if they are simply no longer in the league (for example a team that left).
  let careerCache = null;
  function careers() {
    const db = getDb(), key = db.rev + '|' + db.history.length;
    if (careerCache && careerCache.key === key) return careerCache;
    const seasons = db.history.slice().reverse().concat(db.season ? [db.season] : []);
    const idx = new Map();
    for (const s of seasons) {
      const stats = s.stats || {};
      for (const [tid, list] of Object.entries(s.rosters || {})) {
        for (const p of list) {
          if (p.filler) continue;
          let e = idx.get(p.id);
          if (!e) idx.set(p.id, e = { id: p.id, seasons: [], draft: null, retired: null });
          Object.assign(e, { name: p.name, short: p.short, pos: p.pos });
          if (p.draft) e.draft = p.draft;
          e.seasons.push({ season: s.number, team: tid, rating: p.r, age: p.age, number: p.num, stats: stats[p.id] || null, champion: s.champion === tid });
        }
      }
      for (const r of (s.offseason && s.offseason.retired) || []) {
        let e = idx.get(r.id);
        if (!e) idx.set(r.id, e = { id: r.id, name: r.name, short: r.name, pos: r.pos, seasons: [], draft: null });
        e.retired = { afterSeason: s.number - 1, team: r.team, age: r.age, rating: r.r, yearsPro: r.yrs };
      }
    }
    const active = new Set();
    if (db.season) for (const list of Object.values(db.season.rosters || {})) for (const p of list) active.add(p.id);
    for (const e of idx.values()) e.status = active.has(e.id) ? 'active' : e.retired ? 'retired' : 'former';
    careerCache = { key, idx, firstSeason: seasons.length ? seasons[0].number : 1 };
    return careerCache;
  }
  function careerTotals(e) {
    const t = {};
    for (const s of e.seasons) for (const k in s.stats || {}) { const v = s.stats[k]; t[k] = /lng$/.test(k) ? Math.max(t[k] || 0, v) : (t[k] || 0) + v; }
    return t;
  }
  function careerLine(pos, t) { // one readable line of the stats that matter for the position
    const v = k => Math.round((t[k] || 0) * 10) / 10, n = k => v(k).toLocaleString('en-US');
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
  function careerOut(e, cc, detail) {
    const last = e.seasons[e.seasons.length - 1], first = e.seasons[0];
    const peak = e.seasons.reduce((b, s) => (!b || s.rating > b.rating ? s : b), null);
    const teams = []; for (const s of e.seasons) if (!teams.includes(s.team)) teams.push(s.team);
    const lastTeam = e.retired ? e.retired.team : last ? last.team : null;
    const totals = careerTotals(e);
    const out = {
      id: e.id, name: e.name, short: e.short, position: e.pos, status: e.status,
      team: lastTeam ? teamRef(lastTeam) : null, teams: teams.map(teamRef),
      seasons: e.seasons.length, firstSeason: first ? first.season : null, lastSeason: last ? last.season : null,
      retired: e.retired ? { afterSeason: e.retired.afterSeason, age: e.retired.age, finalRating: e.retired.rating, yearsPro: e.retired.yearsPro } : null,
      peakRating: peak ? peak.rating : null, peakSeason: peak ? peak.season : null,
      origin: e.draft ? { type: 'draft', season: e.draft.season, round: e.draft.round, pick: e.draft.pick } : first && first.season === cc.firstSeason ? { type: 'original' } : { type: 'expansion' },
      championships: e.seasons.filter(s => s.champion).map(s => s.season),
      gamesPlayed: totals.gp || 0, summary: careerLine(e.pos, totals), careerStats: totals,
    };
    if (detail) out.bySeason = e.seasons.map(s => ({ season: s.season, team: teamRef(s.team), rating: s.rating, age: s.age, number: s.number, champion: s.champion, stats: s.stats }));
    return out;
  }

  // Retired and former players, newest retirements first. Filter with status, team, position, season (retired after).
  route(/^players\/former$/, q => {
    const cc = careers(), status = q.get('status') || 'all', team = (q.get('team') || '').toUpperCase(), pos = (q.get('position') || '').toUpperCase();
    const sraw = q.get('season'), season = sraw ? int(sraw, 0, 0, 1e6) : null, sort = q.get('sort') || 'recent';
    if (!['all', 'retired', 'former'].includes(status)) throw bad('status must be retired, former or all.');
    if (!['recent', 'name', 'peak', 'seasons'].includes(sort)) throw bad('sort must be recent, name, peak or seasons.');
    const limit = int(q.get('limit'), 100, 1, 2000), offset = int(q.get('offset'), 0, 0, 1e6);
    const gone = [...cc.idx.values()].filter(e => e.status !== 'active');
    const all = gone.map(e => careerOut(e, cc));
    const lastTeamOf = p => (p.team ? p.team.id : '');
    const whenGone = p => (p.retired ? p.retired.afterSeason : p.lastSeason || 0);
    let list = all.filter(p => (status === 'all' || p.status === status) && (!team || lastTeamOf(p) === team || p.teams.some(t => t.id === team)) && (!pos || p.position === pos) && (season == null || whenGone(p) === season));
    const cmp = { recent: (a, b) => whenGone(b) - whenGone(a) || (b.peakRating || 0) - (a.peakRating || 0), name: (a, b) => a.name.localeCompare(b.name), peak: (a, b) => (b.peakRating || 0) - (a.peakRating || 0), seasons: (a, b) => b.seasons - a.seasons || (b.peakRating || 0) - (a.peakRating || 0) }[sort];
    list.sort((a, b) => cmp(a, b) || (a.id < b.id ? -1 : 1));
    const count = (arr, f) => arr.reduce((m, p) => { const k = f(p); if (k != null && k !== '') m[k] = (m[k] || 0) + 1; return m; }, {});
    return {
      total: list.length, offset, limit,
      categories: { status: count(all, p => p.status), byLastSeason: count(all, whenGone), byTeam: count(all, lastTeamOf), byPosition: count(all, p => p.position) },
      players: list.slice(offset, offset + limit),
    };
  });

  route(/^players\/([A-Za-z0-9_-]+)$/, (q, now, m) => {
    const se = seasonOf(q), id = m[1].toUpperCase(), cc = careers();
    const career = [...cc.idx.values()].find(e => e.id.toUpperCase() === id);
    for (const tid of se.teams) {
      const p = (se.rosters[tid] || []).find(x => x.id.toUpperCase() === id);
      if (!p) continue;
      const inj = se.injuries[p.id];
      return Object.assign(playerRef(p), {
        season: se.number, team: teamRef(tid), rating: p.r, age: p.age, yearsPro: p.yrs,
        injury: inj ? { part: inj.part, gamesLeft: inj.left >= 999 ? null : inj.left, seasonEnding: inj.left >= 999, since: inj.gid } : null,
        seasonStats: se.stats[p.id] ? statLine(se.stats[p.id]) : null,
        career: career ? careerOut(career, cc, true) : null,
      });
    }
    // not on that season's roster: without ?season, fall back to the player's career (retired or former players)
    if (career && !q.get('season')) return careerOut(career, cc, true);
    throw notFound('No player "' + m[1] + '" in season ' + se.number + '.');
  });

  route(/^leaders$/, q => {
    const se = seasonOf(q), limit = int(q.get('limit'), 5, 1, 50), want = q.get('category');
    if (want && !CATEGORIES[want]) throw bad('Unknown category. Use one of: ' + Object.keys(CATEGORIES).join(', ') + '.');
    const all = [];
    for (const tid of se.teams) for (const p of se.rosters[tid] || []) if (se.stats[p.id]) all.push([p, se.stats[p.id], tid]);
    const build = key => {
      const [label, fn] = CATEGORIES[key];
      const rows = all.map(([p, s, tid]) => ({ p, s, tid, v: fn(s) })).filter(x => x.v > 0).sort((a, b) => b.v - a.v || (a.p.id < b.p.id ? -1 : 1)).slice(0, limit);
      return { label, leaders: rows.map((x, i) => Object.assign({ rank: i + 1, value: x.v }, playerRef(x.p), { teamInfo: teamRef(x.tid), gamesPlayed: x.s.gp || 0 })) };
    };
    const cats = want ? [want] : Object.keys(CATEGORIES);
    const out = {}; cats.forEach(k => out[k] = build(k));
    return { season: se.number, categories: out };
  });

  // The record book: longest plays, best games and seasons, streaks, careers. See records.js.
  const recordBook = require('./records.js')({ IFL, getDb, careers, careerTotals, teamRef });
  route(/^records$/, q => {
    const raw = q.get('season'), cat = q.get('category'), grp = q.get('group');
    if (raw && raw !== 'all' && !/^\d+$/.test(raw)) throw bad('season must be a number or "all".');
    const groupIds = recordBook.GROUPS.map(g => g.id);
    if (grp && !groupIds.includes(grp)) throw bad('Unknown group. Use one of: ' + groupIds.join(', ') + '.');
    if (cat && !recordBook.CATS[cat]) throw bad('Unknown category. See /api/v1/records for the keys.');
    if (raw && raw !== 'all') { const db = getDb(); if (!db.history.some(h => h.number === +raw) && !(db.season && db.season.number === +raw)) throw notFound('No season ' + raw + '.'); }
    return recordBook.get({ season: raw && raw !== 'all' ? +raw : null, category: cat, group: grp, limit: int(q.get('limit'), 10, 1, 50) });
  });

  route(/^videos$/, q => {
    const db = getDb(), limit = int(q.get('limit'), 100, 1, 500), want = q.get('season');
    const out = [];
    for (const v of videos ? videos.list() : []) {
      if (want && +want !== v.season) continue;
      const S = db.season && db.season.number === v.season ? db.season : db.history.find(h => h.number === v.season);
      const g = S && S.games.find(x => x.gid.toUpperCase() === v.gid);
      const cur = !!(db.season && db.season.number === v.season), url = '/api/v1/games/' + v.gid + '/video' + (cur ? '' : '?season=' + v.season);
      out.push({ season: v.season, game: v.gid, label: g ? (g.label || 'Week ' + g.week) : null, home: g ? teamRef(g.home) : null, away: g ? teamRef(g.away) : null, score: g && g.result ? { home: g.result.score[0], away: g.result.score[1] } : null,
        bytes: v.bytes, width: v.width, height: v.height, fps: v.fps, seconds: v.seconds, codec: v.codec, savedAt: iso(v.savedAt), url, downloadUrl: url + (cur ? '?' : '&') + 'download=1' });
    }
    return { total: out.length, totalBytes: out.reduce((a, v) => a + v.bytes, 0), videos: out.slice(0, limit) };
  });

  route(/^seasons$/, () => {
    const db = getDb(), out = [];
    if (db.season) out.push({ number: db.season.number, current: true, done: !!db.season.champion, champion: db.season.champion ? teamRef(db.season.champion) : null, runnerUp: null, startedAt: iso(db.season.createdAt), endedAt: iso(db.season.endedAt || null) });
    for (const h of db.history) out.push({ number: h.number, current: false, done: !!h.done, champion: h.champion ? teamRef(h.champion) : null, runnerUp: h.runnerUp ? teamRef(h.runnerUp) : null, startedAt: iso(h.startedAt), endedAt: iso(h.endedAt) });
    return { seasons: out.sort((a, b) => b.number - a.number) };
  });

  route(/^seasons\/(\d+)$/, (q, now, m) => {
    const sq = new URLSearchParams({ season: m[1] }), se = seasonOf(sq);
    const bowl = se.games.find(g => g.gid === 'P-F');
    const std = standingsFor(sq);
    return { season: se.number, current: se.current, champion: se.champion ? teamRef(se.champion) : null, teams: se.teams.map(teamRef),
      iflBowl: bowl ? gameSummary(se, bowl, now) : null, standings: std.divisions, playoffs: std.playoffs,
      links: { games: '/api/v1/games?season=' + se.number, standings: '/api/v1/standings?season=' + se.number, leaders: '/api/v1/leaders?season=' + se.number } };
  });

  // ------------------------------------------------------------ transport
  const hits = new Map();
  function limited(ip) {
    if (!(RATE_PER_MIN > 0)) return 0;
    const t = Date.now(), r = hits.get(ip);
    if (!r || t - r.t >= 60000) { hits.set(ip, { t, n: 1 }); return 0; }
    r.n++;
    return r.n > RATE_PER_MIN ? Math.ceil((60000 - (t - r.t)) / 1000) : 0;
  }
  setInterval(() => { const t = Date.now(); for (const [ip, r] of hits) if (t - r.t >= 60000) hits.delete(ip); }, 60000).unref();

  function reply(res, code, body, extra) {
    res.writeHead(code, Object.assign({
      'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type',
    }, extra || {}));
    res.end(JSON.stringify(body, null, 2));
  }

  // ------------------------------------------------------------ live streams (Server-Sent Events)
  // GET /games/live/stream follows whichever game is on air (and idles between games).
  // GET /games/{id}/stream follows one game, waits for it to start, and closes after it ends.
  // Events: state (on connect / new game), play, score, idle, final, end. Ids look like "W1G1:17" (game:play number),
  // so a reconnecting EventSource resumes after the last play it saw. Only plays that have finished airing are sent.
  const MAX_STREAMS_PER_IP = process.env.IFL_API_STREAMS != null ? +process.env.IFL_API_STREAMS : 5; // 0 = off
  const MAX_STREAMS = 1000;
  const clients = new Set();
  let streamTimer = null;
  const sseWrite = (c, event, data, id) => c.res.write((id != null ? 'id: ' + id + '\n' : '') + 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
  function closeStream(c, event, data) {
    if (!clients.delete(c)) return;
    try { if (event) sseWrite(c, event, data); c.res.end(); } catch (e) {}
    if (!clients.size && streamTimer) { clearInterval(streamTimer); streamTimer = null; }
  }
  function parseEventId(raw, defaultGid) { // "W1G1:17" or a bare "17" (meaning that game)
    const m = typeof raw === 'string' && raw.match(/^(?:([A-Za-z0-9_-]+):)?(\d{1,6})$/);
    return m ? { gid: (m[1] || defaultGid || '').toUpperCase(), n: +m[2] } : null;
  }
  const playsNow = (se, g, now, status) => { const { sim, tl } = fullSim(se, g); return status === 'final' ? sim.events.length : playsAired(tl, Math.max(0, now - g.airStart)); };
  function streamState(se, g, now) { // gameDetail without the heavy parts
    const d = gameDetail(se, g, now, {});
    delete d.box; delete d.scoring; delete d.recentPlays; delete d.inactive;
    return d;
  }
  function attach(c, se, g, now) { // start following game g; decide which play to resume after
    const status = gameStatus(g, now), total = status === 'scheduled' ? 0 : playsNow(se, g, now, status);
    const li = c.lastId;
    c.gid = g.gid; c.idle = false;
    if (li && li.gid === g.gid.toUpperCase()) c.sent = Math.min(li.n, total);   // reconnect: replay what was missed
    else if (li || c.switched) c.sent = 0;                                       // a different/new game: from its first play
    else c.sent = total;                                                         // fresh connect: from right now
    c.lastId = null;
    const evs = status === 'scheduled' ? null : fullSim(se, g).sim.events;
    c.score = c.sent && evs ? evs[c.sent - 1].post.score.slice() : [0, 0];
    sseWrite(c, 'state', streamState(se, g, now));
  }
  function pump(c, se, g, now) { // send the plays that have finished airing since last time
    const status = gameStatus(g, now);
    if (status === 'scheduled') return;
    const { sim } = fullSim(se, g), upto = playsNow(se, g, now, status);
    for (; c.sent < upto; c.sent++) {
      const ev = sim.events[c.sent], p = playOut(ev, c.sent, g.home, g.away);
      sseWrite(c, 'play', p, g.gid + ':' + p.n);
      const sc = ev.post.score;
      if (sc[0] !== c.score[0] || sc[1] !== c.score[1]) { c.score = sc.slice(); sseWrite(c, 'score', { play: p.n, home: sc[0], away: sc[1], scoringTeam: p.scoringTeam }); }
    }
    if (status !== 'final') return;
    const fin = { id: g.gid, season: se.number, status: 'final', home: { id: g.home, score: sim.score[0] }, away: { id: g.away, score: sim.score[1] }, overtime: sim.qtr >= 5,
      winner: sim.score[0] > sim.score[1] ? g.home : sim.score[1] > sim.score[0] ? g.away : null, quarters: quartersOut(sim), plays: sim.events.length };
    sseWrite(c, 'final', fin);
    if (c.mode === 'game') return closeStream(c);
    c.gid = null; c.idle = false; c.switched = true; // live mode: wait for the next game
  }
  function stepClient(c, now) {
    const S = getDb().season;
    if (!S || S.number !== c.season) return closeStream(c, 'end', { reason: 'The season changed. Reconnect to follow the new one.' });
    const se = seasonOf(new URLSearchParams());
    if (now - c.ping >= 15000) { c.res.write(': ping\n\n'); c.ping = now; }
    if (c.mode === 'live') {
      if (!c.gid) {
        const lg = liveGame(now);
        if (lg) attach(c, se, lg, now);
        else if (!c.idle) {
          const nx = S.games.filter(x => !x.result && x.airStart != null && x.airStart > now).sort((a, b) => a.airStart - b.airStart)[0];
          sseWrite(c, 'idle', { now: iso(now), next: nx ? gameSummary(se, nx, now) : null }); c.idle = true;
          c.switched = true; // whatever airs next is followed from its first play
        }
      }
      if (!c.gid) return;
    }
    const g = S.games.find(x => x.gid === c.gid);
    if (!g) return closeStream(c, 'end', { reason: 'Game no longer exists.' });
    pump(c, se, g, now);
  }
  function tickStreams() {
    const now = Date.now();
    for (const c of Array.from(clients)) {
      if (c.res.destroyed || c.res.writableEnded) { closeStream(c); continue; }
      try { stepClient(c, now); } catch (e) { console.error('Stream error:', e); closeStream(c, 'end', { reason: 'Server error' }); }
    }
  }
  function openStream(req, res, spec, query) {
    const now = Date.now(), ip = req.socket.remoteAddress || '?';
    const se = seasonOf(new URLSearchParams()); // streams always follow the current season
    const mode = spec.toLowerCase() === 'live' ? 'live' : 'game';
    const g = mode === 'game' ? findGame(se, spec) : null;
    const raw = req.headers['last-event-id'] || query.get('since');
    const lastId = raw ? parseEventId(String(raw), g && g.gid) : null;
    if (raw && !lastId) throw bad('since / Last-Event-ID must look like 17 or W1G1:17.');
    let mine = 0; for (const c of clients) if (c.ip === ip) mine++;
    if (clients.size >= MAX_STREAMS || (MAX_STREAMS_PER_IP > 0 && mine >= MAX_STREAMS_PER_IP)) throw new HttpError(429, 'Too many open streams from this address.');
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*' });
    res.write('retry: 3000\n\n');
    const c = { res, ip, mode, season: se.number, gid: null, sent: 0, score: [0, 0], lastId, idle: false, switched: false, ping: now };
    clients.add(c);
    req.on('close', () => closeStream(c));
    if (!streamTimer) streamTimer = setInterval(tickStreams, 500);
    try {
      if (mode === 'game') attach(c, se, g, now);
      stepClient(c, now); // live mode attaches to the game on air, or sends "idle"
    } catch (e) { // headers are already out, so end the stream instead of replying with an error status
      console.error('Stream error:', e);
      closeStream(c, 'end', { reason: 'Server error' });
    }
  }

  // path is everything after /api/v1/
  function handle(req, res, path, query) {
    if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' }); return res.end(); }
    if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res, 405, { error: 'This API is read-only (GET).' }, { Allow: 'GET, HEAD, OPTIONS' });
    const wait = limited(req.socket.remoteAddress || '?');
    if (wait) return reply(res, 429, { error: 'Too many requests. Try again in ' + wait + 's.' }, { 'Retry-After': String(wait) });
    const clean = path.replace(/^\/+|\/+$/g, '');
    try {
      const sm = req.method === 'GET' && clean.match(/^games\/([A-Za-z0-9_-]+)\/stream$/);
      if (sm) return openStream(req, res, sm[1], query);
      const vm = (req.method === 'GET' || req.method === 'HEAD') && clean.match(/^games\/([A-Za-z0-9_-]+)\/video$/);
      if (vm) {
        const se = seasonOf(query), g = findGame(se, vm[1]), now = Date.now();
        if (gameStatus(g, now) !== 'final') throw new HttpError(409, 'This game has not finished yet, so it has no video.');
        const nm = 'IFL-S' + se.number + '-' + g.gid + '-' + g.away + '-at-' + g.home + '.mp4';
        if (videos && videos.serve(req, res, se.number, g.gid, { download: query.get('download') === '1' || query.get('download') === 'true', filename: nm })) return;
        throw notFound('No video has been saved for this game yet. Open its replay on the site and use Download video (an admin can also save it on the server so it is available here).');
      }
      for (const [re, fn] of routes) {
        const m = clean.match(re);
        if (m) return reply(res, 200, fn(query, Date.now(), m));
      }
      return reply(res, 404, { error: 'Unknown endpoint. GET /api/v1 lists them.' });
    } catch (e) {
      if (e instanceof HttpError) return reply(res, e.code, { error: e.message });
      console.error('API error on /api/v1/' + clean + ':', e);
      return reply(res, 500, { error: 'Server error' });
    }
  }

  return { handle };
};
