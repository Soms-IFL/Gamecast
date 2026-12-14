/* IFL Gamecast: the league record book.
 *
 * Every finished game is replayed once (games are deterministic from their seed, and a game takes
 * about a millisecond to simulate) while the engine's stat calls are watched, so each play is known
 * exactly: who ran, caught or kicked it, how far, and whether it scored. No play text is parsed.
 *
 * Per-game and per-play results are remembered, so a new game only adds its own plays. Season, team,
 * streak and career records are cheap (they come from the stats the league already stores) and are
 * worked out when asked.
 */
'use strict';

const KEEP = 50; // entries kept per category and season

// group -> categories. dir 'high' = bigger is better, 'low' = smaller is. unit is for display.
const GROUPS = [
  { id: 'plays', label: 'Single play', note: 'The longest and biggest plays in league history. Each links to the game.', cats: [
    ['longest_td',            'Longest touchdown',            'yards', 'high'],
    ['longest_rush_td',       'Longest rushing touchdown',    'yards', 'high'],
    ['longest_pass_td',       'Longest touchdown pass',       'yards', 'high'],
    ['longest_kr_td',         'Longest kickoff return TD',    'yards', 'high'],
    ['longest_pr_td',         'Longest punt return TD',       'yards', 'high'],
    ['longest_int_td',        'Longest interception return TD', 'yards', 'high'],
    ['longest_fr_td',         'Longest fumble return TD',     'yards', 'high'],
    ['longest_run',           'Longest run',                  'yards', 'high'],
    ['longest_pass',          'Longest pass completion',      'yards', 'high'],
    ['longest_fg',            'Longest field goal',           'yards', 'high'],
    ['longest_punt',          'Longest punt',                 'yards', 'high'],
    ['longest_kr',            'Longest kickoff return',       'yards', 'high'],
    ['longest_pr',            'Longest punt return',          'yards', 'high'],
    ['longest_int_ret',       'Longest interception return',  'yards', 'high'],
  ] },
  { id: 'playerGame', label: 'Single game: players', note: 'The best individual performances in one game.', cats: [
    ['g_py',     'Passing yards',          'yards', 'high'],
    ['g_pc',     'Pass completions',       '', 'high'],
    ['g_ptd',    'Touchdown passes',       '', 'high'],
    ['g_pint',   'Interceptions thrown',   '', 'high'],
    ['g_sk',     'Times sacked',           '', 'high'],
    ['g_ry',     'Rushing yards',          'yards', 'high'],
    ['g_ra',     'Rushing attempts',       '', 'high'],
    ['g_rtd',    'Rushing touchdowns',     '', 'high'],
    ['g_recy',   'Receiving yards',        'yards', 'high'],
    ['g_rec',    'Receptions',             '', 'high'],
    ['g_rectd',  'Receiving touchdowns',   '', 'high'],
    ['g_tdtotal', 'Total touchdowns',      '', 'high'],
    ['g_sacks',  'Sacks',                  '', 'high'],
    ['g_tk',     'Tackles',                '', 'high'],
    ['g_ints',   'Interceptions',          '', 'high'],
    ['g_ff',     'Forced fumbles',         '', 'high'],
    ['g_fgm',    'Field goals made',       '', 'high'],
  ] },
  { id: 'teamGame', label: 'Single game: teams', note: 'The biggest team performances and the wildest games.', cats: [
    ['t_pts',       'Most points',                  'points', 'high'],
    ['t_margin',    'Largest margin of victory',    'points', 'high'],
    ['t_comeback',  'Biggest comeback win',         'points', 'high'],
    ['t_combined',  'Highest-scoring game',         'points', 'high'],
    ['t_lowcomb',   'Lowest-scoring game',          'points', 'low'],
    ['t_lossmost',  'Most points in a loss',        'points', 'high'],
    ['t_qpts',      'Most points in a quarter',     'points', 'high'],
    ['t_yds',       'Most total yards',             'yards', 'high'],
    ['t_py',        'Most passing yards',           'yards', 'high'],
    ['t_ry',        'Most rushing yards',           'yards', 'high'],
    ['t_fd',        'Most first downs',             '', 'high'],
    ['t_sacks',     'Most sacks',                   '', 'high'],
    ['t_take',      'Most takeaways',               '', 'high'],
    ['t_to',        'Most turnovers',               '', 'high'],
    ['t_pen',       'Most penalties',               '', 'high'],
    ['t_peny',      'Most penalty yards',           'yards', 'high'],
    ['t_top',       'Longest time of possession',   'time', 'high'],
    ['t_fewyds',    'Fewest yards allowed',         'yards', 'low'],
  ] },
  { id: 'drives', label: 'Drives', note: 'The longest drives ever put together.', cats: [
    ['d_yds',    'Longest drive by yards',   'yards', 'high'],
    ['d_plays',  'Longest drive by plays',   'plays', 'high'],
    ['d_top',    'Longest drive by time',    'time', 'high'],
  ] },
  { id: 'playerSeason', label: 'Single season: players', note: 'Counting stats over one season, playoffs included.', cats: [
    ['s_py',     'Passing yards',        'yards', 'high'],
    ['s_ptd',    'Touchdown passes',     '', 'high'],
    ['s_pc',     'Pass completions',     '', 'high'],
    ['s_ry',     'Rushing yards',        'yards', 'high'],
    ['s_rtd',    'Rushing touchdowns',   '', 'high'],
    ['s_recy',   'Receiving yards',      'yards', 'high'],
    ['s_rec',    'Receptions',           '', 'high'],
    ['s_rectd',  'Receiving touchdowns', '', 'high'],
    ['s_tdtotal', 'Total touchdowns',    '', 'high'],
    ['s_sacks',  'Sacks',                '', 'high'],
    ['s_tk',     'Tackles',              '', 'high'],
    ['s_ints',   'Interceptions',        '', 'high'],
    ['s_fgm',    'Field goals made',     '', 'high'],
  ] },
  { id: 'teamSeason', label: 'Single season: teams', note: 'Regular seasons that have finished.', cats: [
    ['ts_wins',  'Most wins',               'wins', 'high'],
    ['ts_pf',    'Most points scored',      'points', 'high'],
    ['ts_pa',    'Fewest points allowed',   'points', 'low'],
    ['ts_diff',  'Best point differential', 'points', 'high'],
  ] },
  { id: 'streaks', label: 'Teams over time', allTime: true, note: 'Streaks and titles across every season (playoff games count).', cats: [
    ['st_win',   'Longest winning streak', 'games', 'high'],
    ['st_loss',  'Longest losing streak',  'games', 'high'],
    ['st_titles', 'IFL Bowl championships', '', 'high'],
    ['st_finals', 'IFL Bowl appearances',  '', 'high'],
  ] },
  { id: 'career', label: 'Career', allTime: true, note: 'Totals over a whole career, active and retired players together.', cats: [
    ['c_py',     'Passing yards',        'yards', 'high'],
    ['c_ptd',    'Touchdown passes',     '', 'high'],
    ['c_ry',     'Rushing yards',        'yards', 'high'],
    ['c_rtd',    'Rushing touchdowns',   '', 'high'],
    ['c_recy',   'Receiving yards',      'yards', 'high'],
    ['c_rec',    'Receptions',           '', 'high'],
    ['c_rectd',  'Receiving touchdowns', '', 'high'],
    ['c_tdtotal', 'Total touchdowns',    '', 'high'],
    ['c_sacks',  'Sacks',                '', 'high'],
    ['c_tk',     'Tackles',              '', 'high'],
    ['c_ints',   'Interceptions',        '', 'high'],
    ['c_fgm',    'Field goals made',     '', 'high'],
    ['c_gp',     'Games played',         '', 'high'],
    ['c_rings',  'Championships won',    '', 'high'],
  ] },
];
const CATS = {};
for (const g of GROUPS) for (const [key, label, unit, dir] of g.cats) CATS[key] = { key, label, unit, dir, group: g.id };

const tdTotal = s => (s.rtd || 0) + (s.rectd || 0) + (s.krtd || 0) + (s.prtd || 0) + (s.deftd || 0);
// category -> value from a stat line (single game, season or career share these keys)
const STAT = {
  py: s => s.py, pc: s => s.pc, ptd: s => s.ptd, pint: s => s.pint, sk: s => s.sk, ry: s => s.ry, ra: s => s.ra, rtd: s => s.rtd,
  recy: s => s.recy, rec: s => s.rec, rectd: s => s.rectd, tdtotal: tdTotal, sacks: s => s.sacks, tk: s => s.tk, ints: s => s.ints, ff: s => s.ff, fgm: s => s.fgm,
};

module.exports = function createRecords(ctx) {
  const { IFL, getDb, careers, careerTotals, teamRef } = ctx;

  // ------------------------------------------------------------------ boards: season -> category -> sorted entries
  let state = null; // { sig, done: Set, boards: Map(season -> Map(cat -> entries[])) }

  function offer(season, cat, entry) {
    const dir = CATS[cat].dir === 'low' ? 1 : -1;
    let b = state.boards.get(season); if (!b) state.boards.set(season, b = new Map());
    let a = b.get(cat); if (!a) b.set(cat, a = []);
    const v = entry.value;
    if (a.length >= KEEP && (v - a[a.length - 1].value) * dir >= 0) return; // not good enough (ties keep the earlier one)
    let i = a.length;
    while (i > 0 && (v - a[i - 1].value) * dir < 0) i--; // after any equal value: the first to set a mark keeps the earlier spot
    a.splice(i, 0, entry);
    if (a.length > KEEP) a.pop();
  }

  const seasonList = db => db.history.slice().reverse().concat(db.season ? [db.season] : []);
  const gameKey = (s, g) => [s.number, g.gid, g.seed, g.simVersion??1, (g.out || []).join(','), g.venue ? g.venue.host + g.venue.town : ''].join('|');

  // ------------------------------------------------------------------ one game
  function analyse(s, g) {
    const game = new IFL.Game(g.home, g.away, { seed: g.seed, simVersion:g.simVersion, playoff: !!g.playoff, rosters: s.rosters, out: g.out || [], venue: g.venue || undefined });
    const log = [], st = game.st, mx = game.stMax;
    game.st = function (p, k, v) { log.push([p, k, v, 0]); return st.call(this, p, k, v); };
    game.stMax = function (p, k, v) { log.push([p, k, v, 1]); return mx.call(this, p, k, v); };
    const tid = [game.teams[0].id, game.teams[1].id], side = new Map();
    for (const i of [0, 1]) for (const p of game.teams[i].players) side.set(p.id, i);
    const who = p => ({ id: p.id, name: p.name, short: p.short, pos: p.pos });
    const base = { season: s.number, game: g.gid };
    const sideOf = p => (side.has(p.id) ? side.get(p.id) : 0);
    const D = k => log.filter(l => l[1] === k && !l[3]);
    const first = k => D(k)[0] || null;
    const clock = ev => IFL.fmtClock(ev.pre.clock);
    let n = 0, guard = 0;
    const lead = [0, 0]; // the most each side ever trailed by, for comebacks

    const play = (cat, val, p, ev, idx, extra) => { // idx = the team (0/1) the player played for
      if (!(val > 0)) return;
      offer(s.number, cat, Object.assign({ value: val, player: who(p), team: tid[idx], opp: tid[1 - idx], play: n, quarter: ev.pre.qtr, clock: clock(ev), text: ev.text }, base, extra || {}));
    };
    const td = (type, val, p, ev, idx, cat, extra) => {
      play('longest_td', val, p, ev, idx, Object.assign({ type }, extra));
      play(cat, val, p, ev, idx, extra);
    };

    while (!game.over && guard++ < 3000) {
      log.length = 0;
      const ev = game.step(); if (!ev) break;
      n++;
      const sc = ev.post.score, tdPlay = (ev.tags || []).includes('TD') && ev.scoring != null;
      lead[0] = Math.max(lead[0], sc[1] - sc[0]); lead[1] = Math.max(lead[1], sc[0] - sc[1]);
      const off = ev.pre.poss;

      if (ev.kind === 'run') {
        const r = first('ry');
        if (r) {
          const p = r[0], yds = r[2];
          play('longest_run', yds, p, ev, sideOf(p));
          if (tdPlay && ev.scoring === off && first('rtd')) td('Rushing touchdown', yds, p, ev, sideOf(p), 'longest_rush_td');
        }
      }
      if (ev.kind === 'pass') {
        const q = first('py'), r = first('recy');
        if (q && r) {
          const yds = r[2], extra = { passer: who(q[0]) };
          play('longest_pass', yds, r[0], ev, sideOf(r[0]), extra);
          if (tdPlay && ev.scoring === off && first('ptd')) td('Touchdown pass', yds, r[0], ev, sideOf(r[0]), 'longest_pass_td', extra);
        }
      }
      if (ev.kind === 'kickoff') {
        const r = first('kry');
        if (r) {
          play('longest_kr', r[2], r[0], ev, sideOf(r[0]));
          if (first('krtd')) td('Kickoff return touchdown', r[2], r[0], ev, sideOf(r[0]), 'longest_kr_td');
        }
      }
      if (ev.kind === 'punt') {
        const pu = first('pny'), r = first('pry');
        if (pu) play('longest_punt', pu[2], pu[0], ev, sideOf(pu[0]));
        if (r) {
          play('longest_pr', r[2], r[0], ev, sideOf(r[0]));
          if (first('prtd')) td('Punt return touchdown', r[2], r[0], ev, sideOf(r[0]), 'longest_pr_td');
        }
      }
      if (ev.kind === 'fg') {
        const m = log.find(l => l[1] === 'fglng' && l[3]);
        if (m) play('longest_fg', m[2], m[0], ev, sideOf(m[0]));
      }
      // returns after a turnover (the engine credits interception yards, not fumble return yards)
      const ir = first('intyds');
      if (ir && ir[2] > 0) {
        play('longest_int_ret', ir[2], ir[0], ev, sideOf(ir[0]));
        if (first('deftd')) td('Interception return touchdown', ir[2], ir[0], ev, sideOf(ir[0]), 'longest_int_td');
      }
      if (tdPlay && ev.scoring !== off && (ev.kind === 'run' || ev.kind === 'pass') && !first('deftd')) { // fumble returned for a score
        const m = /returned (\d+) yards for a TOUCHDOWN/.exec(ev.text || ''), fr = first('fr');
        if (m && fr) td('Fumble return touchdown', +m[1], fr[0], ev, sideOf(fr[0]), 'longest_fr_td');
      }
    }

    // ---- the finished game
    const score = game.score, ts = game.ts, qs = game.qs;
    const gb = { season: s.number, game: g.gid, home: g.home, away: g.away, score: score.slice(), ot: game.qtr >= 5 };
    for (const i of [0, 1]) for (const p of game.teams[i].players) {
      const ps = game.ps[p.id]; if (!ps) continue;
      for (const cat of Object.keys(CATS)) {
        if (!cat.startsWith('g_')) continue;
        const f = STAT[cat.slice(2)]; if (!f) continue;
        const v = f(ps) || 0;
        if (v > 0) offer(s.number, cat, Object.assign({ value: v, player: who(p), team: tid[i], opp: tid[1 - i], stats: Object.assign({}, ps) }, gb));
      }
    }
    for (const i of [0, 1]) {
      const o = 1 - i, mine = ts[i], theirs = ts[o];
      const row = (cat, v, extra) => { if (v != null && (v > 0 || CATS[cat].dir === 'low')) offer(s.number, cat, Object.assign({ value: v, team: tid[i], opp: tid[o] }, gb, extra || {})); };
      row('t_pts', score[i]); row('t_yds', mine.yds); row('t_py', mine.py); row('t_ry', mine.ry); row('t_fd', mine.fd);
      row('t_sacks', theirs.sk); row('t_take', theirs.to); row('t_to', mine.to); row('t_pen', mine.pen); row('t_peny', mine.peny); row('t_top', mine.top);
      row('t_fewyds', theirs.yds);
      let bq = 0, bi = -1; for (let q = 0; q < qs[i].length; q++) if ((qs[i][q] || 0) > bq) { bq = qs[i][q]; bi = q; }
      if (bq > 0) row('t_qpts', bq, { quarter: bi + 1 });
      if (score[i] > score[o]) {
        row('t_margin', score[i] - score[o]);
        if (lead[i] > 0) row('t_comeback', lead[i]);
      } else if (score[i] < score[o]) row('t_lossmost', score[i]);
    }
    offer(s.number, 't_combined', Object.assign({ value: score[0] + score[1], team: null, opp: null }, gb));
    offer(s.number, 't_lowcomb', Object.assign({ value: score[0] + score[1], team: null, opp: null }, gb));
    for (const d of game.drives) {
      if (d.team == null || !d.plays) continue;
      const ex = { team: tid[d.team], opp: tid[1 - d.team], quarter: d.qtr, clock: IFL.fmtClock(d.clock), result: d.result, from: d.startSpot, plays: d.plays, yards: d.yds, seconds: d.top };
      if (d.yds > 0) offer(s.number, 'd_yds', Object.assign({ value: d.yds }, gb, ex));
      offer(s.number, 'd_plays', Object.assign({ value: d.plays }, gb, ex));
      if (d.top > 0) offer(s.number, 'd_top', Object.assign({ value: d.top }, gb, ex));
    }
  }

  // ------------------------------------------------------------------ keep the board in step with the league
  function sync() {
    const db = getDb(), sig = db.rev + '|' + db.history.length;
    if (state && state.sig === sig) return;
    const seasons = seasonList(db), want = new Map();
    for (const s of seasons) for (const g of s.games) if (g.result) want.set(gameKey(s, g), [s, g]);
    if (state) for (const k of state.done) if (!want.has(k)) { state = null; break; } // the league was reset or rebuilt
    if (!state) state = { sig: '', done: new Set(), boards: new Map() };
    for (const [k, [s, g]] of want) {
      if (state.done.has(k)) continue;
      try { analyse(s, g); } catch (e) { /* a game that cannot be replayed adds nothing */ }
      state.done.add(k);
    }
    state.sig = sig;
  }

  // ------------------------------------------------------------------ cheap records, from what is stored
  function playerSeasonEntries(db) {
    const out = {};
    for (const s of seasonList(db)) {
      for (const tid of Object.keys(s.rosters || {})) for (const p of s.rosters[tid]) {
        const ps = (s.stats || {})[p.id]; if (!ps || p.filler) continue;
        for (const cat of Object.keys(CATS)) {
          if (!cat.startsWith('s_')) continue;
          const f = STAT[cat.slice(2)]; if (!f) continue;
          const v = f(ps) || 0; if (v <= 0) continue;
          (out[cat] || (out[cat] = [])).push({ value: v, season: s.number, player: { id: p.id, name: p.name, short: p.short, pos: p.pos }, team: tid, gp: ps.gp || 0, inProgress: s === db.season && !s.champion });
        }
      }
    }
    return out;
  }
  const regularDone = s => s.games.filter(g => !g.playoff).every(g => g.result) && s.games.some(g => !g.playoff);
  function teamSeasonEntries(db) {
    const out = {};
    for (const s of seasonList(db)) {
      if (!regularDone(s)) continue;
      const t = {};
      for (const g of s.games) {
        if (g.playoff || !g.result) continue;
        for (const [id, f, a] of [[g.home, g.result.score[0], g.result.score[1]], [g.away, g.result.score[1], g.result.score[0]]]) {
          const r = t[id] || (t[id] = { w: 0, l: 0, t: 0, pf: 0, pa: 0 });
          r.pf += f; r.pa += a; if (f > a) r.w++; else if (f < a) r.l++; else r.t++;
        }
      }
      for (const [id, r] of Object.entries(t)) {
        const rec = r.w + '-' + r.l + (r.t ? '-' + r.t : '');
        const base = { season: s.number, team: id, record: rec, wins: r.w, losses: r.l, ties: r.t, pointsFor: r.pf, pointsAgainst: r.pa };
        for (const [cat, v] of [['ts_wins', r.w], ['ts_pf', r.pf], ['ts_pa', r.pa], ['ts_diff', r.pf - r.pa]]) (out[cat] || (out[cat] = [])).push(Object.assign({ value: v }, base));
      }
    }
    return out;
  }
  function streakEntries(db) {
    const seasons = seasonList(db), by = {}, finals = {}, titles = {};
    const lbl = (s, g) => 'S' + s.number + ' ' + (g.label || 'Week ' + g.week);
    for (const s of seasons) {
      // week by week, then the playoffs in the order they were played (air times are not reliable: instant sims have none)
      const wk = g => (g.week === 'P' || g.playoff ? 1e6 : +g.week || 0);
      const games = s.games.map((g, i) => [g, i]).filter(([g]) => g.result).sort((a, b) => wk(a[0]) - wk(b[0]) || a[1] - b[1]);
      for (const [g] of games) {
        for (const [id, f, a] of [[g.home, g.result.score[0], g.result.score[1]], [g.away, g.result.score[1], g.result.score[0]]]) {
          const r = by[id] || (by[id] = { win: { cur: 0, best: 0, from: null, bestFrom: null, bestTo: null, ongoing: false }, loss: { cur: 0, best: 0, from: null, bestFrom: null, bestTo: null, ongoing: false } });
          const here = lbl(s, g);
          for (const [k, hit] of [['win', f > a], ['loss', f < a]]) {
            const x = r[k];
            if (hit) { if (!x.cur) x.from = here; x.cur++; if (x.cur > x.best) { x.best = x.cur; x.bestFrom = x.from; x.bestTo = here; } x.ongoing = x.cur === x.best; }
            else { x.cur = 0; x.ongoing = false; }
          }
        }
      }
      if (s.champion) { (titles[s.champion] || (titles[s.champion] = [])).push(s.number); (finals[s.champion] || (finals[s.champion] = [])).push(s.number); }
      let ru = s.runnerUp;
      if (!ru && s.champion) { const f = s.games.find(g => g.gid === 'P-F' && g.result); if (f) ru = f.home === s.champion ? f.away : f.home; }
      if (ru) (finals[ru] || (finals[ru] = [])).push(s.number);
    }
    const out = { st_win: [], st_loss: [], st_titles: [], st_finals: [] };
    for (const [id, r] of Object.entries(by)) {
      if (r.win.best > 0) out.st_win.push({ value: r.win.best, team: id, from: r.win.bestFrom, to: r.win.bestTo, ongoing: r.win.cur === r.win.best && r.win.cur > 0 });
      if (r.loss.best > 0) out.st_loss.push({ value: r.loss.best, team: id, from: r.loss.bestFrom, to: r.loss.bestTo, ongoing: r.loss.cur === r.loss.best && r.loss.cur > 0 });
    }
    for (const [id, a] of Object.entries(titles)) out.st_titles.push({ value: a.length, team: id, seasons: a });
    for (const [id, a] of Object.entries(finals)) out.st_finals.push({ value: a.length, team: id, seasons: a });
    return out;
  }
  function careerEntries() {
    const cc = careers(), out = {};
    for (const e of cc.idx.values()) {
      if (!e.seasons.length) continue;
      const t = careerTotals(e), last = e.seasons[e.seasons.length - 1];
      const holder = { id: e.id, name: e.name, short: e.short, pos: e.pos };
      const info = { status: e.status, team: e.retired ? e.retired.team : last.team, firstSeason: e.seasons[0].season, lastSeason: last.season, seasons: e.seasons.length };
      const add = (cat, v) => { if (v > 0) (out[cat] || (out[cat] = [])).push(Object.assign({ value: v, player: holder }, info)); };
      for (const cat of Object.keys(CATS)) { if (!cat.startsWith('c_')) continue; const f = STAT[cat.slice(2)]; if (f) add(cat, f(t) || 0); }
      add('c_gp', t.gp || 0);
      add('c_rings', e.seasons.filter(s => s.champion).length);
    }
    return out;
  }

  // ------------------------------------------------------------------ shaping the answer
  const rank = (list, dir) => list.map((e, i) => {
    let r = i; while (r > 0 && list[r - 1].value === e.value) r--;
    const tied = (i > 0 && list[i - 1].value === e.value) || (i < list.length - 1 && list[i + 1].value === e.value);
    return { rank: r + 1, tied, e };
  });
  function sortOut(list, dir) { // stable: ties keep the earlier season first
    const k = dir === 'low' ? 1 : -1;
    return list.map((e, i) => [e, i]).sort((a, b) => (a[0].value - b[0].value) * k || (a[0].season || 0) - (b[0].season || 0) || a[1] - b[1]).map(x => x[0]);
  }
  const miniTeam = id => { if (!id) return null; try { const t = teamRef(id); return { id: t.id, abbr: t.abbr, name: t.name, colors: t.colors, logo: t.logo }; } catch (e) { return { id, abbr: id, name: id }; } };
  const gameLookup = db => { const m = new Map(); for (const s of seasonList(db)) for (const g of s.games) m.set(s.number + '|' + g.gid, [s, g]); return m; };

  function shape(cat, e, gl, db) {
    const c = CATS[cat], o = { value: e.value };
    if (e.player) o.player = { id: e.player.id, name: e.player.name, position: e.player.pos };
    if (e.passer) o.passer = { id: e.passer.id, name: e.passer.name };
    const tm = e.team != null ? e.team : null;
    if (tm && (cat.startsWith('st_') || e.player || cat.startsWith('t') || cat.startsWith('d_') || cat.startsWith('longest'))) o.team = miniTeam(tm);
    if (e.opp) o.opponent = miniTeam(e.opp);
    if (cat.startsWith('c_')) { o.status = e.status; o.team = miniTeam(e.team); o.firstSeason = e.firstSeason; o.lastSeason = e.lastSeason; o.seasons = e.seasons; }
    if (cat.startsWith('s_') || cat.startsWith('ts_')) { o.season = e.season; if (e.gp != null) o.gamesPlayed = e.gp; if (e.inProgress) o.inProgress = true; o.team = miniTeam(e.team); }
    if (cat.startsWith('ts_')) { o.record = e.record; o.pointsFor = e.pointsFor; o.pointsAgainst = e.pointsAgainst; }
    if (cat.startsWith('st_')) { o.team = miniTeam(e.team); if (e.from) { o.from = e.from; o.to = e.to; o.ongoing = !!e.ongoing; } if (e.seasons) o.seasons = e.seasons; }
    if (e.game) {
      const hit = gl.get(e.season + '|' + e.game), cur = db.season && db.season.number === e.season;
      const label = hit ? (hit[1].label || 'Week ' + hit[1].week) : null;
      o.game = { id: e.game, season: e.season, label, home: miniTeam(e.home || (hit && hit[1].home)), away: miniTeam(e.away || (hit && hit[1].away)), score: e.score ? { home: e.score[0], away: e.score[1] } : hit && hit[1].result ? { home: hit[1].result.score[0], away: hit[1].result.score[1] } : null, overtime: !!e.ot,
        url: '/api/v1/games/' + e.game + (cur ? '' : '?season=' + e.season) };
      if (e.play) o.game.playUrl = '/api/v1/games/' + e.game + '?play=' + e.play + (cur ? '' : '&season=' + e.season);
      if (e.play) o.play = { n: e.play, quarter: e.quarter, clock: e.clock, type: e.type || null, text: e.text };
    }
    if (cat.startsWith('d_')) o.drive = { quarter: e.quarter, clock: e.clock, result: e.result, from: e.from, plays: e.plays, yards: e.yards, seconds: e.seconds };
    if (cat === 't_qpts') o.quarter = e.quarter;
    if (cat.startsWith('g_') && e.stats) o.statLine = e.stats;
    return o;
  }

  const stateFor = () => { sync(); return state; };

  function get(opts) {
    const db = getDb(), st = stateFor();
    const seasons = seasonList(db).filter(s => s.games.some(g => g.result)).map(s => s.number);
    const only = opts.season == null ? null : +opts.season;
    const limit = Math.max(1, Math.min(KEEP, opts.limit || 10)), want = opts.category || null, wantGroup = opts.group || null;
    const gl = gameLookup(db);
    const cheap = { player: playerSeasonEntries(db), team: teamSeasonEntries(db), streak: streakEntries(db), career: careerEntries() };
    const fromBoards = cat => {
      let all = [];
      for (const [num, b] of st.boards) { if (only != null && num !== only) continue; if (b.has(cat)) all = all.concat(b.get(cat)); }
      return sortOut(all, CATS[cat].dir);
    };
    const entries = cat => {
      const p = cat.split('_')[0];
      let list;
      if (p === 's') list = cheap.player[cat] || [];
      else if (p === 'ts') list = cheap.team[cat] || [];
      else if (p === 'st') list = cheap.streak[cat] || [];
      else if (p === 'c') list = cheap.career[cat] || [];
      else return fromBoards(cat);
      if (only != null) list = list.filter(e => e.season === only);
      return sortOut(list, CATS[cat].dir);
    };
    const groups = [];
    for (const g of GROUPS) {
      if (wantGroup && g.id !== wantGroup) continue;
      if (g.allTime && only != null) continue;
      const cats = [];
      for (const [key, label, unit, dir] of g.cats) {
        if (want && key !== want) continue;
        const list = entries(key).slice(0, limit);
        const e = rank(list).map(({ rank, tied, e }) => Object.assign({ rank, tied }, shape(key, e, gl, db)));
        cats.push({ key, label, unit, direction: dir, entries: e });
      }
      if (cats.length) groups.push({ id: g.id, label: g.label, note: g.note, allTimeOnly: !!g.allTime, categories: cats });
    }
    return { scope: only == null ? 'all-time' : 'season ' + only, season: only, seasons, gamesAnalysed: st.done.size, limit, groups };
  }

  return { get, sync, GROUPS, CATS };
};
