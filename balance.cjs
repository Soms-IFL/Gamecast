// Read-only league audit. node balance.cjs 1 80 .preview/league.json
const {Worker,isMainThread,workerData,parentPort}=require('node:worker_threads');
const fs=require('node:fs');
const I=require('./public/engine');
const simVersion=Number(process.argv[2]||1), repeats=Number(process.argv[3]||80);
const {teams,rosters}=JSON.parse(fs.readFileSync(process.argv[4]||'.preview/league.json')).season;
const ratings=I.teamRatings(rosters);
const pairs=teams.flatMap((a,i)=>teams.slice(i+1).map(b=>[a,b]));
const workers=Math.min(6,require('node:os').availableParallelism());
function series([a,b],n,start=0){
  let wins=0,ties=0,margin=0,homeWins=0,points=0;
  for(let i=start;i<start+n;i++){
    const [home,away]=i%2?[a,b]:[b,a];
    const g=I.simulateGame(home,away,'balance-'+a+'-'+b+'-'+i,{simVersion,rosters});
    if(!g.over||!Number.isFinite(g.score[0]+g.score[1]))throw Error('Invalid game');
    const diff=g.score[0]-g.score[1],lead=i%2?diff:-diff;
    homeWins+=Number(diff>0); wins+=Number(lead>0); ties+=Number(!diff);
    margin+=lead; points+=g.score[0]+g.score[1];
  }
  return {a,b,n,wins,ties,homeWins,margin,points};
}
if(!isMainThread){
  const results=pairs.filter((_,i)=>i%workers===workerData).map(pair=>series(pair,repeats));
  if(!workerData)results.push(series(['KYL','ARG'],1000,10000));
  parentPort.postMessage(results);
}else{
  if(!Number.isInteger(repeats)||repeats<2||repeats%2)throw Error('Use an even number of games per pairing');
  Promise.all(Array.from({length:workers},(_,i)=>new Promise((resolve,reject)=>{
    const w=new Worker(__filename,{workerData:i,argv:process.argv.slice(2)});
    w.once('message',resolve);w.once('error',reject);
  }))).then(parts=>{
    const rows=parts.flat(),rivalry=parts[0].at(-1);
    const games=rows.filter(r=>r!==rivalry).sort((a,b)=>a.a.localeCompare(b.a)||a.b.localeCompare(b.b));
    console.log(JSON.stringify({simVersion,ratings,games,rivalry}));
  });
}
