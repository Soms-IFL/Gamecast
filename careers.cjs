// Parallel independent futures with real schedules, postseason and injury carryover.
// node careers.cjs data/league.json 12 12
const {Worker,isMainThread,workerData,parentPort}=require('node:worker_threads');
const I=require('./public/engine'),nextRound=require('./postseason');
const db=JSON.parse(require('node:fs').readFileSync(process.argv[2]||'data/league.json'));
const years=Number(process.argv[3]||12), trials=Number(process.argv[4]||12);
const workers=Math.min(6,trials,require('node:os').availableParallelism());
function career(trial){
  const {teams}=db.season;
  const rows=[];
  let rosters=db.season.rosters;
  for(let season=5;season<5+years;season++){
    const seed='S'+season+'-future-'+trial, games=I.makeSchedule(teams,seed).flat();
    const injured=new Map();
    function play(g){
      const out=[...injured].filter(([,v])=>[g.home,g.away].includes(v.team)).map(([id])=>id);
      const sim=I.simulateGame(g.home,g.away,g.seed,{rosters,out,season,playoff:g.playoff});
      if(!sim.over)throw Error('unfinished game');
      g.result={score:sim.score};
      for(const id of out)if(--injured.get(id).left===0)injured.delete(id);
      for(const i of sim.injuries)if(i.games>0)injured.set(i.pid,{left:i.games,team:i.team});
    }
    games.forEach(play);
    const table=I.standings(games),seeds=I.playoffSeeds(games).map(x=>x.id);
    for(;;){
      const round=nextRound({number:season,games,playoffs:{seeds}});
      if(!round.length)break;
      for(const g of round){g.seed=seed+g.gid.slice(1);g.playoff=true;play(g);games.push(g)}
    }
    if(games.length!==199)throw Error('incomplete bracket');
    const bowl=games.at(-1),winner=bowl.result.score[0]>bowl.result.score[1]?bowl.home:bowl.away;
    const second=winner===bowl.home?bowl.away:bowl.home;
    const rank=table.map(t=>t.id).reverse();
    const order=rank.filter(t=>!seeds.includes(t)).concat(rank.filter(t=>seeds.includes(t)&&t!==winner&&t!==second),second,winner);
    const ratings=I.teamRatings(rosters);
    const next=I.offseason(rosters,order,'S'+(season+1)+'-future-'+trial,season+1);
    rows.push({season,winner,second,seeds,teams:table.map(({id,w,l,t})=>({id,w,l,t,r:ratings[id].ovr}))});
    rosters=next.rosters;
  }
  return rows;
}
if(isMainThread){
  Promise.all(Array.from({length:workers},(_,i)=>new Promise((resolve,reject)=>{
    const w=new Worker(__filename,{workerData:i,argv:process.argv.slice(2)});
    w.once('message',resolve);w.once('error',reject);
  }))).then(parts=>console.log(JSON.stringify(parts.flat())));
}else{
  const result=[];
  for(let i=workerData;i<trials;i+=workers)result.push(career(i));
  parentPort.postMessage(result);
}