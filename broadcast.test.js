'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The server runs CommonJS on Node 18. Import this standalone browser module
// as ESM without changing the package type of the simulation or server.
const source = fs.readFileSync(path.join(__dirname, 'public/routes.js'));
const routes = import('data:text/javascript;base64,' + source.toString('base64'));

async function plan(kind, text, modes) {
  const { playPlan } = await routes;
  const points = [{x:40,y:25}, ...modes.map((m,i)=>({x:[36,51,60][i], y:25+i, m}))];
  const ev = {kind,text,pre:{attackRight:true,ballAbs:41,ballY:25},path:points};
  const segs = modes.map((_,i)=>({a:points[i],b:points[i+1],dur:1,t0:i}));
  return playPlan(ev,{segs,total:segs.length},[{featured:7},{featured:2}]);
}

test('A handoff changes carriers while a QB scramble stays with the QB', async () => {
  const run = await plan('run','right tackle',['carry','carry']);
  assert.equal(run.carrierAt(.8),0);
  assert.equal(run.carrierAt(1.1),1);
  const scramble = await plan('run','scrambles up the middle',['carry','carry']);
  assert.equal(scramble.carrierAt(1.1),0);
  assert.equal(run.sample(2.4).filter(a=>a.fall===1).length,2);
});

test('Passing, incompletions and pick sixes assign possession at the catch', async () => {
  const pick = await plan('pass','INTERCEPTED and returned for a TOUCHDOWN',['carry','air','carry']);
  assert.deepEqual([.2,1.3,2.1].map(pick.carrierAt),[0,-1,13]);
  assert.equal(pick.sample(3.4)[13].fall,0);
  const pass = await plan('pass','complete',['carry','air','carry']);
  assert.equal(pass.carrierAt(2.1),7);
  const miss = await plan('pass','incomplete',['carry','air']);
  assert.equal(miss.carrierAt(2),-1);
});

test('A backwards seek restores all 22 poses and the same returner', async () => {
  const kick = await plan('kickoff','returns',['kick','carry']);
  const before = kick.sample(1.5);
  kick.sample(2.3);
  assert.deepEqual(kick.sample(1.5),before);
  assert.equal(before.length,22);
  assert.equal(before.filter(a=>a.active).length,1);
  assert.equal(before[13].active,true);
  for (const actor of before) assert.ok(Number.isFinite(actor.x+actor.z));
});

async function specialPlay(kind,text,banner,modes,postPoss=1) {
  const {stagePath,playPlan,heightAt}=await routes;
  const ev={kind,text,banner,pre:{attackRight:true,ballAbs:43,ballY:26,poss:0},post:{poss:postPoss}};
  ev.path=[{x:43,y:26},...modes.map((m,i)=>({x:[29,33,40][i],y:26+i,m}))];
  const segs=modes.map((m,i)=>({a:ev.path[i],b:ev.path[i+1],dur:1,t0:i}));
  const path=stagePath(ev,{segs,total:segs.length});
  const units=[{featured:7,recovery:-1},{featured:1,recovery:-1}];
  const result=playPlan(ev,path,units);
  for(const s of path.segs) {
    for(const f of [0,.5,1]){
      const actors=result.sample(s.t0+f*s.dur);
      assert.equal(actors.length,22);
      assert.ok(actors.every(a=>Number.isFinite(a.x+a.z+a.kick+a.throwArm)));
      assert.ok(actors.filter(a=>a.active).length<=1);
      assert.ok(Number.isFinite(heightAt(s,f)));
    }
  }
  return {...result,steps:path.segs,at:action=>path.segs.find(s=>s.action===action)};
}

test('Blocked kicks leave the ball free between impact and recovery',async()=>{
  for(const kind of ['punt','fg']){
    const p=await specialPlay(kind,'Kick BLOCKED',kind==='punt'?'BLOCKED PUNT':'BLOCKED',['air','carry']);
    assert.equal(p.carrierAt(.22),-1);
    if(kind==='punt')assert.equal(p.carrierAt(p.at('gather').t0+.1),0);
    for(const action of ['block','deflect','bounce','recover']){
      const seg=p.at(action);
      assert.equal(p.carrierAt(seg.t0+seg.dur*.5),-1);
    }
    assert.ok(p.sample(p.at('block').t0)[0].kick>.8);
    assert.ok(p.carrierAt(p.total)>=11);
  }
});

test('Fair catches, dead punts, muffs and returns have distinct ownership',async()=>{
  const fair=await specialPlay('punt','fair catch by returner',null,['air','kick']);
  assert.equal(fair.carrierAt(fair.total),12);
  assert.equal(fair.tackle,false);
  for(const text of ['out of bounds','Touchback','downed by kicking team']){
    const dead=await specialPlay('punt',text,null,['air','kick']);
    assert.equal(dead.carrierAt(dead.total),-1);
  }
  const muff=await specialPlay('punt','MUFFED by returner','MUFFED PUNT',['air','kick'],0);
  assert.equal(muff.carrierAt(muff.arrival+.2),-1);
  assert.ok(muff.carrierAt(muff.total)>=0&&muff.carrierAt(muff.total)<11);
  const ret=await specialPlay('punt','returns it',null,['air','kick','carry']);
  assert.equal(ret.carrierAt(ret.arrival+.25),12);
});

test('Fumbles, sacks and two-point attempts use their own actions',async()=>{
  const f=await specialPlay('run','FUMBLES','FUMBLE',['carry','carry']);
  assert.equal(f.carrierAt(f.at('bounce').t0),-1);
  assert.ok(f.carrierAt(f.total)>=11);
  const sack=await specialPlay('sack','sacked',null,['carry','carry'],0);
  assert.equal(sack.carrierAt(sack.total),0);
  assert.equal(sack.tackle,true);
  const run=await specialPlay('pat','TWO-POINT rush','2-PT FAILS',['carry','carry'],0);
  assert.equal(run.carrierAt(run.total),1);
  const pass=await specialPlay('pat','TWO-POINT pass','2-PT GOOD',['carry','air'],0);
  assert.equal(pass.carrierAt(pass.total),7);
  const miss=await specialPlay('pat','TWO-POINT pass','2-PT FAILS',['carry','air'],0);
  assert.equal(miss.carrierAt(miss.total),-1);
});

test('Blockers engage in opposing pairs and release when the defender pursues', async()=>{
  const pocket=await plan('pass','pass incomplete',['carry','air']);
  const actors=pocket.sample(.62);
  for(const n of [2,3,4,5]){
    const a=actors[n], b=actors[a.partner];
    assert.equal(b.partner,n);
    assert.ok(a.push>.5&&b.push>.5);
    assert.ok(Math.cos(a.face-b.face)<-.99);
    assert.ok(Math.hypot(a.x-b.x,a.z-b.z)>1);
  }
  const sack=await plan('sack','sacked',['carry','carry']);
  const contact=sack.sample(sack.total);
  assert.equal(contact[sack.tackler].partner,0);
  assert.equal(contact[sack.tackler].push,0);
  assert.ok(contact[sack.tackler].wrap>.8);
});

test('Tackle contact precedes the staggered fall and keeps the two hips separated',async()=>{
  for(const play of [
    await plan('run','left end',['carry','carry']),
    await plan('pass','pass complete',['carry','air','carry']),
    await plan('sack','sacked',['carry','carry']),
    await plan('punt','returned',['air','kick','carry'])
  ]){
    const t=play.total;
    const start=play.sample(t),wrap=start[play.tackler];
    assert.ok(wrap.wrap>.8);
    assert.equal(wrap.partner,play.runner);
    assert.ok(wrap.fall>start[play.runner].fall);
    const middle=play.sample(t+.19);
    for(const delta of [0,.08,.19,.3,.43]){
      const poses=play.sample(t+delta),a=poses[play.runner],b=poses[play.tackler];
      const gap=Math.hypot(a.x-b.x,a.z-b.z);
      assert.ok(gap>.6&&gap<1.4);
      assert.equal(a.roll,-b.roll);
      assert.ok(a.active);
    }
    assert.deepEqual(play.sample(t+.19),middle);
  }
});

test('No wrap on a score, incomplete pass, or sideline exit',async()=>{
  for(const [text,kind] of [['TOUCHDOWN','run'],['ran ob','run'],['incomplete','pass']]){
    const play=await plan(kind,text,['carry',kind==='run'?'carry':'air']);
    assert.ok(play.sample(play.total+.38).every(a=>!a.wrap&&!a.fall));
  }
});

test('Gamecast 2.0 uses the chosen receiver and coverage gap at the break', async () => {
  const {playPlan}=await routes;
  const points=[{x:40,y:25},{x:34,y:25,m:'carry'},{x:55,y:35,m:'air'}];
  const segs=points.slice(1).map((b,i)=>({a:points[i],b,t0:i,dur:1}));
  const ev={kind:'pass',text:'pass incomplete',pre:{attackRight:true,ballAbs:41,ballY:25},path:points,
    matchup:{target:'WR2',origin:19,cover:19,space:3,pressure:.5,rusher:'DE',personnel:[[],['S','LB','DE']]}};
  const units=[{featured:8},{featured:8}];
  const play=playPlan(ev,{segs,total:2},units);
  const end=play.sample(2);
  assert.equal(end[8].x,55);
  assert.equal(end[19].x-end[8].x,3);
  assert.equal(play.carrierAt(2),-1);
  assert.deepEqual(play.sample(2),end);
});

// Render to a text recorder so scoreboard ordering is testable on Node without a GPU.
function presentationText(stage, score, ot=false, gid='') {
  const IFL=require('./public/engine');
  const code=fs.readFileSync(path.join(__dirname,'public/presentation.js'),'utf8');
  const {paint}=require('node:vm').runInNewContext(code+';Presentation',{
    IFL,matchMedia:()=>({matches:false})
  });
  const lines=[];
  const context=new Proxy({
    fillText:value=>lines.push(value),
    createLinearGradient:()=>({addColorStop(){}})
  },{get:(obj,key)=>obj[key]??(()=>{})});
  paint(context,{stage,score,ot,gid,season:'Season 3',teams:['KYL','ARG'].map(id=>IFL.getTeam(id))},.6,{});
  return lines;
}
test('Opening graphic lists the visitor first and keeps the final score hidden',()=>{
  const text=presentationText('reg',null);
  assert.ok(text.includes('VS'));
  assert.ok(text.indexOf('SILVERS')<text.indexOf('POLAR BEARS'));
  assert.ok(!text.includes('VICTORY'));
});
test('Bowl graphic follows either winner and preserves the replay season and OT label',()=>{
  for(const [scores,name] of [[[27,30],'ARGIROUPOLIS SILVERS'],[[30,27],'KYLETON POLAR BEARS']]){
    const text=presentationText('bowl',scores,true,'P-F');
    assert.ok(text.includes('CHAMPIONS'));
    assert.ok(text.includes(name));
    assert.ok(text.includes('30 – 27'));
    assert.ok(text.includes('FINAL  /  OT'));
    assert.ok(text.some(line=>line.includes('SEASON 3')&&line.includes('IFL BOWL')));
  }
});
test('A tie has no winner and the conference final sends its winner to the Bowl',()=>{
  const tie=presentationText('reg',[24,24]);
  assert.ok(tie.some(line=>line.includes('TIE')));
  assert.ok(!tie.includes('VICTORY'));
  const win=presentationText('semi',[21,17],false,'P-RFC-CC');
  assert.ok(win.includes('VICTORY'));
  assert.ok(win.includes('ADVANCES TO IFL BOWL'));
  assert.ok(!win.includes('CHAMPIONS'));
});
