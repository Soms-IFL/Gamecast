const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const IFL = require('./public/engine');

// Collected before introducing v2. Pin events, individual stat lines and drives.
const baseline = {
  '2':'53797b3646943a1107f6b6eebe54513033d09d439a7d7c80c6136765f4128d35',
  classic:'9c11d99eab34ab02cea4d48ff823599e592393479d8b5f8e047f9a4e4ad1742e',
  'old-final':'8ac405544eabda1ca5dcb6fcd51a3ed8b619b55a4f2d138265e0787c540bff2b'
};
test('All seasons and unversioned games retain original play sequences',()=>{
  for(const season of [undefined,1,2,3,4,5,6,12]){
    for(const [seed,digest] of Object.entries(baseline)){
      const g=IFL.simulateGame('KYL','ARG',seed,{season,playoff:seed==='old-final'});
      assert.equal(g.simVersion,1);
      const content=JSON.stringify([g.events,g.ps,g.drives]);
      assert.equal(createHash('sha256').update(content).digest('hex'),digest);
    }
  }
  assert.equal(new IFL.Game('KYL','ARG',{season:5,simVersion:1}).simVersion,1);
  assert.throws(()=>new IFL.Game('KYL','ARG',{simVersion:99}),/Unsupported/);
});

test('Kyleton and the Silvers replay the same balanced snaps one at a time',()=>{
  const rosters=IFL.initialRosters();
  const original=JSON.stringify(rosters);
  const out=[IFL.getTeam('KYL').depth.CB[0].id];
  const full=IFL.simulateGame('KYL','ARG','2',{season:5,simVersion:3,rosters,out});
  const replay=new IFL.Game('KYL','ARG',{seed:'2',simVersion:3,rosters,out});
  assert.equal(full.simVersion,3);
  assert.equal(IFL.seasonSimulation(6),1);
  assert.ok(full.over);
  for(const event of full.events)assert.deepEqual(replay.step(),event);
  assert.deepEqual(replay.ps,full.ps);
  assert.equal(JSON.stringify(rosters),original);
  const matchups=full.events.filter(e=>e.matchup).map(e=>e.matchup);
  assert.ok(matchups.some(m=>m.lane));
  assert.ok(matchups.some(m=>m.target));
  assert.ok(matchups.some(m=>m.fatigue>25));
  assert.ok(matchups.some(m=>m.blitz));
  for(const m of matchups){
    assert.equal(new Set(m.personnel.flat()).size,22);
    assert.ok(!m.personnel.flat().includes(out[0]));
    assert.ok(m.personnel[0].includes(m.attacker));
    assert.ok(m.personnel[1].includes(m.defender));
    assert.ok(Number.isFinite(m.space));
  }
});
test('Stamina, rest, substitutions and in-game injuries influence the active unit',()=>{
  const g=new IFL.Game('KYL','ARG',{season:5,simVersion:3,seed:'2'});
  const rb=g.teams[0].depth.RB[0];
  const skills=IFL.playerSkills(rb);
  assert.deepEqual(IFL.playerSkills({...rb}),skills);
  assert.equal(g.units()[0][1].id,rb.id);
  g.load.set(rb.id,100);
  assert.ok(g.skill(rb,'agility')<skills.agility);
  assert.notEqual(g.units()[0][1].id,rb.id);
  g.load.set(rb.id,0);
  assert.equal(g.units()[0][1].id,rb.id);
  const injured=new Set();
  for(const ev of g.simulate().events){
    for(const id of ev.matchup?.personnel.flat()||[])assert.ok(!injured.has(id));
    if(ev.injury)injured.add(ev.injury.pid);
  }
});

test('Only unplayed games revert to the original engine',()=>{
  const now=1000;
  for(const simVersion of [undefined,1,2,3]){
    for(const airStart of [null,now+1]){
      assert.equal(IFL.fixtureSimulation({simVersion,airStart},now),1);
    }
    for(const airStart of [now-1,now]){
      assert.equal(IFL.fixtureSimulation({simVersion,airStart},now),simVersion??1);
    }
    assert.equal(IFL.fixtureSimulation({simVersion,result:{score:[10,7]}},now),simVersion??1);
  }
});

test('Both Gamecast 2.0 versions still replay completed games',()=>{
  for(const simVersion of [2,3]){
    const full=IFL.simulateGame('KYL','ARG','2',{season:5,simVersion});
    assert.equal(full.simVersion,simVersion);
    const replay=new IFL.Game('KYL','ARG',{seed:'2',simVersion});
    for(const event of full.events)assert.deepEqual(replay.step(),event);
    assert.deepEqual(full.score,replay.score);
  }
});

test('The split keeps the original development and retirement rules',()=>{
  const prev=IFL.initialRosters(), order=Object.keys(prev);
  const old=IFL.offseason(prev,order,'rebuild',4);
  const split=IFL.offseason(prev,order,'rebuild',5);
  for(const id of order){
    const returning=s=>s.rosters[id].filter(p=>!p.rookie);
    assert.deepEqual(returning(split),returning(old));
  }
  assert.deepEqual(split.report.retired,old.report.retired);
  assert.equal(split.report.progress,undefined);
});
