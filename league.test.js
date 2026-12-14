'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const IFL = require('./public/engine');
const nextRound = require('./postseason');
const ids = IFL.TEAMS.map(t => t.id);
const conf = id => IFL.getTeam(id).conference;
const winner = g => g.result.score[0] > g.result.score[1] ? g.home : g.away;

test('Expansion coordinates and conference memberships', () => {
  const cities = [
    ['ORD','OFC','West',-15340,-760], ['NDM','OFC','Central',-16309,260],
    ['NSH','RFC','West',-15770,-190], ['SEA','RFC','West',-15290,-3717],
    ['TRO','RFC','Central',-7700,5800], ['OC1','OFC','Central',-7710,5088,'FPF'],
    ['OE1','OFC','East',50200,350,'BOR'], ['OE2','OFC','East',32,5000,'SYN'],
    ['RE2','RFC','East',-5630,3250,'MTL']
  ];
  for (const [id, conference, region, x, z, abbr = id] of cities) {
    const t = IFL.getTeam(id);
    assert.deepEqual([t.conference,t.div,t.x,t.z], [conference,region,x,z]);
    assert.ok(IFL.located(t));
    assert.equal(t.abbr,abbr);
  }
  for (const d of IFL.DIVISIONS) {
    assert.equal(d.teams.length,4);
  }
  assert.equal(IFL.TEAMS.filter(t => t.placeholder).length,0);
  for (const id of ['WES','CAP','BRE']) assert.equal(IFL.located(IFL.getTeam(id)),false);
  for (const [region,clubs] of Object.entries({
    'OFC-West':['ASH','ORD','CAP','BRE'], 'OFC-Central':['ARG','NSO','NDM','OC1'],
    'OFC-East':['GHB','DEN','OE1','OE2'],
    'RFC-West':['MIS','SEA','NSH','WES'], 'RFC-Central':['LAI','BRV','KYL','TRO'],
    'RFC-East':['PAR','MON','NWT','RE2']
  })) assert.deepEqual(new Set(IFL.DIVISIONS.find(d=>d.id===region).teams),new Set(clubs));
  const old = IFL.divisionsFor(IFL.PRE_SPLIT);
  assert.deepEqual(old[0].teams,['MIS','LAI','ASH','NSO']);
  assert.deepEqual(old[1].teams,['PAR','KYL','ARG','BRV']);
});

test('Each team has eight home games, six division games and a six-season crossover rotation', () => {
  const seen = new Set();
  for (let year = 5; year <= 10; year++) {
    const seed = 'S' + year + '-test';
    const weeks = IFL.makeSchedule(ids, seed);
    assert.deepEqual(weeks, IFL.makeSchedule(ids, seed));
    assert.equal(weeks.length, 16);
    for (const week of weeks) {
      assert.equal(week.length, 12);
      assert.equal(new Set(week.flatMap(g => [g.home,g.away])).size, 24);
    }
    const games = weeks.flat();
    assert.equal(new Set(games.map(g => g.gid)).size, 192);
    for (const t of IFL.TEAMS) {
      const slate = games.filter(g => g.home === t.id || g.away === t.id);
      assert.equal(slate.filter(g => g.home === t.id).length, 8);
      const opponents = slate.map(g => g.home === t.id ? g.away : g.home);
      for (const o of IFL.TEAMS.filter(o => o.conference === t.conference && o !== t)) {
        const meetings = opponents.filter(id => id === o.id);
        assert.equal(meetings.length, t.div === o.div ? 2 : 1);
        if (meetings.length === 2) assert.equal(slate.filter(g => g.home === o.id).length,1);
      }
      const cross = opponents.filter(id => conf(id) !== t.conference);
      assert.equal(cross.length,2);
      cross.forEach(id => seen.add(t.id + '-' + id));
    }
  }
  assert.equal(seen.size,24*12);
});

test('Original seasons retain their divisions, game counts and playoff IDs', () => {
  for (const [teams,count] of [[IFL.ORIGINAL_TEAMS,40],[IFL.PRE_SPLIT,84]]) {
    const games = IFL.makeSchedule(teams,'archive').flat();
    assert.equal(games.length,count);
    assert.equal(IFL.divisionStandings(games).length, teams.length/4);
    const seeds = IFL.playoffSeeds(games).map(x => x.id);
    assert.equal(seeds.length,4);
    assert.deepEqual(nextRound({games,playoffs:{seeds}}).map(g => g.gid), ['P-SF1','P-SF2']);
  }
});

test('All 24 franchises have distinct IDs, abbreviations and SVG crests', () => {
  assert.equal(new Set(ids).size,24);
  assert.equal(new Set(IFL.TEAMS.map(t=>t.abbr)).size,24);
  assert.equal(IFL.TEAMS.filter(t => t.placeholder).length,0);
  for (const t of IFL.TEAMS.filter(t => !t.placeholder)) {
    assert.ok(fs.existsSync(path.join(__dirname,'public','logos',t.full+'.svg')));
  }
});

test('Season 4 rolls over, plays 199 games and archives the conference champions', {timeout:120000}, async t => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'ifl-test-'));
  const password = require('node:crypto').randomUUID();
  const port = 32000 + Math.floor(Math.random()*10000);
  const url = 'http://127.0.0.1:'+port;
  fs.writeFileSync(path.join(dir,'league.json'), JSON.stringify({
    version:3, rev:1, settings:{paused:true, autoNext:false}, seasonNo:3, history:[],
    venues:{stadiums:{}, homeAt:{}}
  }));
  const child = require('node:child_process').spawn(process.execPath,['server.js'],{
    cwd:__dirname, env:{...process.env, HOST:'127.0.0.1', PORT:String(port), IFL_DATA_DIR:dir, IFL_ADMIN_PASSWORD:password},
    stdio:['ignore','pipe','inherit'],windowsHide:true
  });
  const exit = require('node:events').once(child,'exit');
  t.after(async () => {
    child.kill();
    await exit;
    fs.rmSync(dir,{recursive:true,force:true});
  });
  await Promise.race([exit.then(() => {throw Error('Test server stopped');}), new Promise(resolve => {
    child.stdout.on('data', data => { if (data.toString().includes('League is live')) resolve(); });
  })]);
  async function api(endpoint, admin=false) {
    const r = await fetch(url+'/api/'+endpoint, admin ? {method:'POST', headers:{'x-admin-key':password},body:'{}'} : {});
    const data = await r.json();
    assert.ok(r.ok,JSON.stringify(data.error));
    return data;
  }
  const sim = () => api('admin/simAll',true);
  await t.test('Paused Season 5 migration preserves the draft and refuses played games', () => {
    const target = fs.mkdtempSync(path.join(dir,'migration-'));
    const file = path.join(target,'league.json');
    const source = JSON.parse(fs.readFileSync(path.join(dir,'league.json')));
    source.seasonNo = source.season.number = 5;
    const run = () => require('node:child_process').execFileSync(process.execPath,['server.js','--expand-season5'],{
      cwd:__dirname, env:{...process.env, IFL_DATA_DIR:target, IFL_ADMIN_PASSWORD:password}, stdio:'pipe', windowsHide:true
    });
    const check = () => require('node:child_process').execFileSync(process.execPath,['server.js','--check-upgrade'],{
      cwd:__dirname, env:{...process.env,IFL_DATA_DIR:target},encoding:'utf8',stdio:'pipe',windowsHide:true
    });
    assert.throws(check);
    assert.deepEqual(fs.readdirSync(target),[]);
    fs.writeFileSync(file,'{');
    assert.throws(check);
    assert.equal(fs.readFileSync(file,'utf8'),'{');
    const clean = JSON.stringify(source);
    source.season.games[0].result = {score:[7,0]};
    const played = JSON.stringify(source);
    fs.writeFileSync(file,played);
    assert.throws(check);
    assert.throws(run,/Expected a paused/);
    assert.equal(fs.readFileSync(file,'utf8'),played);
    fs.writeFileSync(file,clean);
    assert.match(check(),/Ready for/);
    assert.deepEqual(fs.readdirSync(target),['league.json']);
    run();
    const backup = fs.readdirSync(target).find(f=>f.startsWith('pre-split-'));
    assert.equal(fs.readFileSync(path.join(target,backup),'utf8'),clean);
    assert.match(check(),/No conversion needed/);
    const migrated = JSON.parse(fs.readFileSync(file));
    assert.equal(migrated.settings.paused,true);
    assert.equal(migrated.season.games.length,192);
    for (const id of IFL.PRE_SPLIT) assert.deepEqual(migrated.season.rosters[id],source.season.rosters[id]);
    assert.throws(run,/Expected a paused/);
  });
  await sim();
  const old = (await api('state')).season;
  assert.equal(old.games.length,87);
  assert.ok(old.games.every(g=>g.simVersion===1));
  assert.ok(old.champion);
  await api('admin/newSeason',true);
  const fresh = await api('state');
  assert.equal(fresh.season.number,5);
  assert.equal(fresh.season.games.length,192);
  assert.equal(fresh.season.offseason.expansion.length,12);
  assert.ok(fresh.season.games.every(g => g.airStart == null && !g.venue));
  assert.equal((await api('history/4')).champion, old.champion);
  await sim();
  const done = (await api('state')).season;
  assert.equal(done.games.length,199);
  assert.ok(done.games.every(g=>g.simVersion===1));
  for(const g of [done.games[0],done.games.at(-1)]){
    const replay=IFL.simulateGame(g.home,g.away,g.seed,{rosters:done.rosters,
      simVersion:g.simVersion,playoff:g.playoff,out:g.out,venue:g.venue});
    assert.deepEqual(replay.score,g.result.score);
    assert.deepEqual(replay.qs,g.result.qs);
  }
  assert.ok(done.games.every(g => g.result));
  const summary = await api('v1/games/'+done.games[0].gid);
  assert.equal(summary.game.simVersion,1);
  const standings = await api('v1/standings');
  assert.equal(standings.divisions.length,6);
  for (const c of IFL.conferences) {
    const seeds = done.playoffs.info.filter(x => x.conference === c);
    assert.deepEqual(seeds.map(x => x.seed),[1,2,3,4]);
    assert.equal(seeds[3].how,'Wild card');
    const [a,b,cc] = done.games.filter(g => g.gid.startsWith('P-'+c));
    assert.deepEqual([a.home,a.away,b.home,b.away],[0,3,1,2].map(i => seeds[i].id));
    assert.deepEqual(new Set([cc.home,cc.away]), new Set([winner(a),winner(b)]));
    assert.ok([done.games.at(-1).home,done.games.at(-1).away].includes(winner(cc)));
  }
  assert.equal(done.champion,winner(done.games.at(-1)));
  await api('admin/newSeason',true);
  const archive = await api('history/5');
  assert.equal(archive.games.length,199);
  assert.ok(archive.games.every(g=>g.simVersion===1));
  assert.equal(archive.champion,done.champion);
});
