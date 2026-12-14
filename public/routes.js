// Match-space yards, sampled by play time so seeks and replay speeds give the same pose.
const sat = v => Math.max(0, Math.min(1, v));
const ease = t => sat(t) ** 2 * (3 - 2 * sat(t));
const blend = (a,b,f) => a+(b-a)*sat(f);
const clamp = (x,a,b) => Math.min(b,Math.max(a,x));

// The simulator records endpoints for statistics. Expand them only for the broadcast.
// In particular, "air" before a punt is the snap, and "carry" after a block
// records the recovery spot. Neither is a completed pass.
export function stagePath(ev,raw) {
  if(!raw)return null;
  const segs=[];
  let total=0,from=raw.segs[0].a;
  const add=(to,dur,action,h0=1.2,h1=1.2,peak=0)=>{
    segs.push({a:from,b:to,t0:total,dur,action,h0,h1,peak});
    total+=dur;from=to;
  };
  const dir=ev.pre.attackRight?1:-1;
  const punt=ev.kind==='punt',fg=ev.kind==='fg',blocked=/^BLOCKED/.test(ev.banner);
  const two=/TWO-POINT/.test(ev.text);
  const place=fg||ev.kind==='pat'&&!two;
  const special=punt||place||ev.kind==='kickoff';
  const muff=ev.banner==='MUFFED PUNT';
  const fumble=/FUMBLES/.test(ev.text);
  const scoop=fumble&&/and returned/.test(ev.text);
  const deflect=(end,height)=>{
    const contact={x:from.x+dir*(punt?2.45:1.55),y:from.y+.35};
    add(contact,.17,'block',height,1.65,.16);
    const bounce={x:blend(contact.x,end.x,.65),y:end.y-1.6};
    add(bounce,.46,'deflect',1.65,.18,.62);
    add(end,.34,'bounce',.18,.18,.4);
    add(end,.27,'recover',.18,.55);
  };
  const spill=(end,height)=>{
    add({x:end.x-dir*.93,y:end.y+.71},.31,'spill',height,.18,.18);
    add(end,.32,'bounce',.18,.18,.36);
    add(end,.29,'recover',.18,.48);
  };
  const dead=/Touchback|downed by|out of bounds/i.test(ev.text)&&!muff&&special&&raw.segs.at(-1).b.m==='kick';
  const missed=/incomplete|spiked|thrown away/i.test(ev.text)||two&&ev.banner==='2-PT FAILS'&&/pass/.test(ev.text);
  for(const [i,s] of raw.segs.entries()){
    const last=i===raw.segs.length-1;
    const b=s.b;
    if(!i&&(fg||punt)&&b.m==='air'){
      add(b,punt ? .72:.42,'snap',.5,punt?1.35:.65,.25);
      add(punt?{...b,x:b.x+dir*1.2}:b,punt ? .65:.33,punt?'gather':'hold',punt?1.35:.65,punt ? .64:.2);
      continue;
    }
    if(blocked&&last){deflect(b,punt ? .64:.2);continue;}
    if(b.m==='kick'){
      if(!i)add(from,.48,'approach',.2,.2);
      const short=/short/i.test(ev.text);
      const made=/is GOOD|FIELD GOAL/.test(ev.text+' '+ev.banner);
      const goal=made?{...b,y:clamp(b.y,23.95,29.35)}:
        dead&&/out of bounds/i.test(ev.text)?{...b,y:b.y<26.65?-.4:53.7}:b;
      const land=place?(short ? .6:5.8):dead||ev.tags?.includes('ONSIDE') ? .18:1.33;
      add(goal,s.dur,'kick',punt ? .64:.2,land,b.h??10);
      if(muff)spill(goal,1.33);
      if(ev.tags?.includes('ONSIDE'))add(goal,.38,'recover',.18,.55);
    }else if(b.m==='air'){
      add(b,s.dur,'throw',1.84,missed ? .19:1.53,b.h??2);
    }else{
      const action=ev.kind==='kneel'?'kneel':!i&&ev.kind==='run'?'exchange':'carry';
      add(b,s.dur,action);
    }
    if(fumble&&i===raw.segs.length-(scoop?2:1))spill(b,1.2);
  }
  return {segs,total,blocked,special,place,two,dead,missed};
}

export function heightAt(seg,u) {
  if(!seg)return .23;
  return blend(seg.h0,seg.h1,u)+4*u*(1-u)*seg.peak;
}

export function pointAt(path,t) {
  const seg=path.segs.find(s=>t<=s.t0+s.dur) || path.segs.at(-1);
  const u=sat((t-seg.t0)/seg.dur);
  return {x:blend(seg.a.x,seg.b.x,u),z:blend(seg.a.y,seg.b.y,u),seg,u};
}

const alignment=[
  [[-1,0],[-5,1.8],[-.5,-3],[-.5,-1.5],[-.5,0],[-.5,1.5],[-.5,3],[-.5,-19],[-.5,19],[-1.8,-10],[-.8,5]],
  [[13,5],[5,1],[.8,-3],[.8,-1],[.8,1],[.8,3],[4,-5],[4,-19],[4,19],[11,-10],[5,8]]
];

export function playPlan(ev,path,units) {
  const snap=ev.pre, dir=snap.attackRight?1:-1;
  const start=ev.path?.[0]||{x:snap.ballAbs,y:snap.ballY},end=ev.path?.at(-1)||start;
  const total=path?.total||0;
  const punt=ev.kind==='punt',kickoff=ev.kind==='kickoff',special=punt||kickoff;
  const two=/TWO-POINT/.test(ev.text);
  const scoring=ev.kind==='fg'||ev.kind==='pat'&&!two;
  const pass=ev.kind==='pass'||two&&/pass/.test(ev.text);
  const pick=/INTERCEPTED/.test(ev.text),blocked=/^BLOCKED/.test(ev.banner);
  const flight=path?.segs.find(s=>s.action==='kick'||s.action==='block'||!s.action&&s.b.m==='kick')
    ||(!special&&!scoring?path?.segs.find(s=>s.b.m==='air'):null);
  const gather=path?.segs.find(s=>s.action==='gather');
  const recovery=path?.segs.find(s=>s.action==='recover');
  const spill=path?.segs.find(s=>s.action==='spill');
  const target=flight?.b||end, arrival=flight?flight.t0+flight.dur:0;
  const returned=(special&&!blocked)||pick;
  const incomplete=path?.missed||/incomplete|spiked|thrown away/i.test(ev.text);
  const td=/TOUCHDOWN|PICK SIX|RETURN TD/.test(ev.text+' '+ev.banner);
  const tackle=!!path&&!td&&!scoring&&!blocked&&!recovery&&!(incomplete&&pass)&&!/ran ob|out of bounds|touchback|fair catch|kneel|downed|spiked/i.test(ev.text);
  const handoff=(ev.kind==='run'||two&&!pass)&&!/scrambl/i.test(ev.text)?path?.segs[0].dur:0;
  const contest=ev.matchup;
  const rusher=contest?11+contest.personnel[1].indexOf(contest.rusher):-1;
  const receiver=units[0].featured>0?units[0].featured:7;
  const cover=11+(units[1].featured>=0?units[1].featured:1);
  const catcher=returned?cover:receiver;
  const tackler=returned?(units[0].featured>0?units[0].featured:8):cover;
  const goalDir=returned?-dir:dir;
  const defendingRecovery=ev.post?.poss!==snap.poss;
  const recoverySide=defendingRecovery?1:0;
  const rec=units[recoverySide].recovery;
  const recoverer=recoverySide*11+(rec>=0?rec:defendingRecovery?(blocked?cover-11:6):special?8:1);
  const carrierAt=t=>{
    if(!path)return -1;
    if(recovery&&t>=recovery.t0+recovery.dur*.76)return recoverer;
    if(blocked||scoring||special&&t<arrival)
      return gather&&t>=gather.t0&&t<gather.t0+gather.dur*.71?0:-1;
    if(spill&&t>=spill.t0)return -1;
    if(flight&&t>=arrival)return incomplete||special&&(path.dead||arrival===total&&!/fair catch/.test(ev.text)||ev.tags?.includes('ONSIDE'))?-1:catcher;
    if(flight&&t>=flight.t0)return -1;
    return handoff&&t>=handoff?1:0;
  };
  const roles=Array.from({length:22},(_,n)=>{
    const side=n>=11?1:0,i=n%11;
    const [depth,lane]=alignment[side][i];
    let x=snap.ballAbs+dir*depth,z=clamp(start.y+lane,1,52);
    if(contest?.target){
      if(n===receiver)z=clamp(start.y+dir*contest.origin,1,52);
      if(n===cover)z=clamp(start.y+dir*contest.cover,1,52);
    }
    if(kickoff){
      x=start.x+dir*(side?15+(i%3)*8:-1.6); z=i===0?26.65:2+(i-1)*5.45;
    }
    if(blocked&&n===cover){x=start.x+dir*.75;z=start.y-4;}
    if(n===catcher&&special&&!blocked){x=target.x+dir*1.6;z=clamp(target.y+1,1,52);}
    // A receiver starts on the correct side of the formation, within reach of the catch.
    if(pass&&flight&&(n===receiver||pick&&n===catcher)){
      z=clamp(target.y+clamp(z-target.y,-arrival*4,arrival*4),1,52);
      if(side)x=target.x+dir*Math.min(4,arrival*2);
    }
    return {i,side,x,z,lane,line:!kickoff&&i>=2&&i<=(side?5:6)};
  });
  // Match each down lineman with a blocker. An edge rusher can shed his
  // block to finish the play. All positions are functions of play time.
  const runner=tackle?carrierAt(total):-1;
  const rush=ev.kind==='sack';
  const pairs=[];
  if(!kickoff && path) {
    for(let i=2;i<=5;i++){
      const n=11+i;
      if((n===cover&&(blocked||pick))||n===runner||(n===recoverer&&recovery))continue;
      pairs.push([i,n]);
    }
  }
  const lastRun=tackle?pointAt(path,Math.max(0,total-.4)):null;
  const angle=tackle&&Math.hypot(end.x-lastRun.x,end.y-lastRun.z)>.3
    ?Math.atan2(end.x-lastRun.x,end.y-lastRun.z):goalDir*Math.PI/2;
  const forwardX=Math.sin(angle),forwardZ=Math.cos(angle);
  const approach=roles[tackler];
  const flank=Math.sign((approach.x-end.x)*forwardZ-(approach.z-end.y)*forwardX)||1;
  const contactSide=rush?-flank:flank;
  const clockIn=flight?Math.max(arrival,total-.36):Math.max(total*.56,total-.36);

  function engageLine(actors,t,after) {
    for(const [a,b] of pairs){
      const o=actors[a],d=actors[b],edge=a===2||a===5;
      const lane=(a-3.5)*1.78;
      const engage=ease(t/(edge ? .36:.28));
      const release=tackle&&b===tackler?ease((t-total*.16)/Math.max(.15,total*.31)):
        ease((t-2.1-.12*a)/.86);
      const pressure=engage*(1-release)*(1-ease(after/.48));
      if(release>=1||d.active||o.active)continue;
      // Linked feet yield together under pressure. The outer blockers form
      // the pocket while the interior pair open a running lane.
      const protect=pass||rush||punt||scoring;
      const rushDepth=contest&&b===rusher?contest.pressure*2.7:0;
      const advance=protect?-(edge?2.45:.86)-rushDepth:1.47+(contest?.space||0)*.14;
      const step=Math.sin(t*7+a*2);
      const push=advance*ease(t/(protect?1.95:1.55))+.105*step;
      const opening=protect?0:Math.sign(lane)*.54*ease(t/.72);
      const cx=snap.ballAbs+dir*push;
      const cz=start.y+lane+opening+Math.sin(a+t*3)*.14;
      const yaw=dir*Math.PI/2+dir*(lane*.085+.115*Math.sin(t*3+a));
      const radius=.69-.056*step;
      const lock=engage*(1-release);
      for(const [who,other,sign] of [[o,b,-1],[d,a,1]]){
        who.x=blend(who.x,cx+sign*Math.sin(yaw)*radius,lock);
        who.z=blend(who.z,cz+sign*Math.cos(yaw)*radius,lock);
        who.face=yaw+(sign===1?Math.PI:0);
        who.partner=other;
        who.push=pressure;
        who.block=blend(who.block,.62+.09*sign*step,pressure)*(1-release)*(1-ease(after/.48));
        who.shuffle=step*pressure*sign;
      }
    }
  }

  function finishContact(actors,t,after) {
    if(runner<0||tackler===runner)return;
    const r=actors[runner],d=actors[tackler];
    const elapsed=t+after-total;
    const reach=ease((t+after-clockIn)/Math.max(.10,total-clockIn+.03));
    const grip=ease((elapsed+.135)/.19);
    const drive=ease((elapsed+.04)/.28);
    // Track the near hip, then rotate onto the same line of travel. Stagger
    // shoulders and hips so the two bodies do not fall through one another.
    const wrapAngle=angle-contactSide*(rush ? .67:1.26);
    const off=contactSide*(.89-.17*grip+.11*drive-(rush ? .10*grip:0));
    const along=rush?-.41-.08*drive:.45-drive*.64;
    const drift=.37*drive*(rush ? .65:1);
    const turn=-contactSide*(rush ? .52:.32)*drive;
    if(r.active){
      r.x+=forwardX*drift-forwardZ*contactSide*.14*drive;
      r.z+=forwardZ*drift+forwardX*contactSide*.14*drive;
      r.turn=grip;r.face=angle+turn;
      r.absorb=grip;r.roll=-contactSide;
      r.fall=ease((elapsed+.014)/.394);
      r.hands*=1-grip;
    }
    const anchorX=r.active?r.x:end.x,anchorZ=r.active?r.z:end.y;
    d.x=blend(d.x,anchorX+forwardX*along+forwardZ*off,reach);
    d.z=blend(d.z,anchorZ+forwardZ*along-forwardX*off,reach);
    d.turn=reach;
    d.face=blend(wrapAngle,angle+turn,drive);
    if(reach>0){
      d.partner=runner;d.wrap=reach;d.roll=contactSide;
      d.block=0;d.hands=0;d.push=0;
    }
    d.fall=ease((elapsed+.072)/.465);
    d.crouch=(.59*reach+.18*grip)*(1-d.fall);
    d.locked=reach>.35;
  }
  function sample(t) {
    const p=total?sat(t/total):0;
    const after=Math.max(0,t-total);t=Math.min(t,total);
    const ball=path?pointAt(path,t):{x:start.x,z:start.y};
    const carrier=carrierAt(t);
    const actors=roles.map(({x,z,i,side,lane,line},n)=>{
      const ax=x,az=z;
      let block=0,hands=0,kick=0;
      if(line){
        // Paired line play. Keep the pocket anchored as routes develop.
        const push=ease(t/.48),edge=i===2||i===5;
        const pocket=pass||rush||punt||scoring?-(edge?2.45:.85):1.55;
        block=1-ease((p-.8)*5)*.55;
        x=blend(ax,snap.ballAbs+dir*((side ? .57:-.57)+pocket*ease(t/2)),push);
        z=blend(az,start.y+(i-3.5)*1.75+Math.sin(t*4+i)*.19,push);
        if(!side&&i===6)z=start.y+3+push*1.25;
      } else if(!side) {
        const distance=Math.min(8.35*t,Math.max(4,dir*(end.x-ax)+6));
        x+=dir*distance;
        z+=Math.sin(i*12)*ease((distance-3)/10)*5;
        if(!i){
          x=flight?.a.x??start.x;z=flight?.a.y??start.y;
          if(handoff){x=ev.path[1].x;z=ev.path[1].y-2*ease((t-handoff)/.6);}
          if(pass&&flight) hands=sat(1-Math.abs(t-flight.t0)*3.2);

        }
        if(n===1&&handoff&&t<handoff){
          x=blend(ax,ev.path[1].x-dir*.31,t/handoff);z=blend(az,ev.path[1].y,t/handoff);
        }
      } else {
        const dist=Math.hypot(end.x-ax,end.y-az);
        const f=sat((t-.12)*8.1/Math.max(1,dist));
        x=blend(ax,end.x+goalDir*(1.4+i%4),f);
        z=blend(az,end.y+lane*.32,f);
        if(pass&&i>=7){
          const track=ease(t/1.1)*(1-ease((p-.42)*2.5));
          x=blend(x,ax+dir*t*5.7,track);
        }
      }
      // Receivers become chasers after an interception. Coverage players escort the return.
      if(pick&&t>arrival&&n!==catcher){
        const chase=ease((t-arrival)/.86);
        const dt=t-arrival;
        const coverX=target.x-dir*Math.max(0,dt*7.6-2-i*.31);
        const coverZ=blend(target.y,end.y,dt/Math.max(.01,total-arrival));
        if(!side&&i>=7){
          x=blend(x,coverX,chase);z=blend(z,coverZ+(i-8.5)*2.3,chase);
        }
      }
      if(flight&&!blocked&&!scoring&&(n===catcher||pass&&n===receiver)){
        const u=sat(t/arrival);
        x=blend(ax,target.x,u);
        z=blend(az,target.y,u*u);
        if(pick&&n===receiver){x+=dir*(ease((t-arrival+.08)/.55)*2-Math.max(0,t-arrival-.38)*7.9);z+=1.3*u+blend(0,end.y-target.y,(t-arrival)/Math.max(.01,total-arrival));}
        hands=sat(1-Math.abs(t-arrival)*3.8);
      }
      if(special&&!blocked&&n!==catcher&&side&&arrival){
        // Keep the receiving unit ahead of its returner while the kick is airborne.
        const f=ease(t/arrival),r=ease((t-arrival)/Math.max(.5,total-arrival));
        x=blend(blend(ax,target.x-dir*(9+Math.abs(lane)*.54+i%3*3),f),x,r);
        z=blend(blend(az,target.y+lane,f*.58),z,r);
      }
      if(contest?.blitz&&n===rusher&&n!==cover&&flight){
        const rushTime=ease(t/Math.max(.3,flight.t0));
        const release=ease((t-flight.t0)/.85);
        x=blend(blend(ax,flight.a.x+dir*(4-3*contest.pressure),rushTime),x,release);
        z=blend(blend(az,flight.a.y+1,rushTime),z,release);
      }
      if(n===tackler&&tackle){
        const f=sat(t/total), arc=Math.sin(Math.PI*f);
        const sideStep=rush?2.45:1.15;
        x=blend(ax,end.x+forwardX*.38+forwardZ*contactSide,f);
        z=blend(az,end.y+forwardZ*.38-forwardX*contactSide,f)+arc*(Math.sign(az-end.y)||1)*sideStep;
        block=0;
      }
      let throwArm=0,crouch=0,signal=0,release=0;
      // Arrive at the break with the separation the QB actually read.
      if(contest?.target&&pass&&flight&&!pick&&n===cover){
        const u=sat(t/arrival), fade=ease((t-arrival)/.55);
        const gap=Math.max(.5,contest.space)*(1-ease((t-clockIn)/.36)*Number(tackle));
        x=blend(blend(ax,target.x+dir*gap,u),x,fade);
        z=blend(blend(az,target.y,u*u),z,fade);
      }
      if(!n&&pass&&flight){
        const dt=t-flight.t0;
        throwArm=ease((dt+.42)/.33)-2*ease((dt+.09)/.18)+ease((dt-.09)/.35);
        release=ease((dt+.14)/.14)*(1-ease((dt-.02)/.32));
        hands=0;
      }
      if(!n&&flight&&(scoring||special)){
        const dt=t-flight.t0;
        const steps=punt?1.2:1.75;
        x=flight.a.x-dir*(.61+steps*(1-ease((dt+.59)/.6)));
        z=flight.a.y-.14;
        kick=-.51*ease((dt+.37)/.18)+1.51*ease((dt+.19)/.23)-ease((dt-.04)/.32);
        hands=punt?sat(1-Math.abs(t-(gather?.t0||0))*2.45)*.55:0;
        if(punt)x+=dir*.45*ease((dt-.12)/.5);
      }
      if(n===1&&scoring&&flight){
        x=flight.a.x;z=flight.a.y+.79;
        crouch=1;hands=.12;
      }
      if(n===catcher&&special&&!blocked&&path?.dead){
        x=target.x-dir*2;z=clamp(target.y+3,1,52);hands=0;
      }
      if(n===catcher&&special&&/fair catch/.test(ev.text))
        signal=ease((t-arrival+1.25)/.28)*(1-ease((t-arrival+.43)/.25));
      if(n===cover&&blocked&&flight){
        // The edge rusher gets to the foot only after the snap.
        const f=sat(t/arrival),r=ease((t-arrival-.15)/.64);
        x=blend(blend(ax,target.x+dir*.62,f),end.x+dir*.5,r);
        z=blend(blend(az,target.y,f)-Math.sin(Math.PI*f)*2.1,end.y+.12,r);
        hands=sat(1-Math.abs(t-arrival)*3.1)*.72;block=0;
      }
      if(n===recoverer&&recovery&&!(blocked&&n===cover)&&n!==catcher&&!(handoff&&n===1)){
        const f=ease(t/(recovery.t0+.11));
        x=blend(ax,recovery.b.x-dir*.52,f);
        z=blend(az,recovery.b.y-.18,f);
        block=0;
      }
      if(recovery&&n===recoverer)crouch=ease((t-recovery.t0+.28)/.4)*(1-ease((t-recovery.t0-.27)/.3));
      if(n===carrier&&(!gather||t>=arrival)){
        const d=(returned&&t>=arrival||recovery&&t>recovery.t0&&defendingRecovery)?-dir:dir;
        x=ball.x-d*.31;z=ball.z;
        if(td)hands=ease(after/.32);
        if(ev.kind==='kneel')crouch=ease(p);
      }
      // At the catch point, displace bystanders before either participant.
      // Keep the normal contact solve for tight coverage and immediate tackles.
      const atBreak=Math.abs(t-arrival)<.12;
      const mark=contest?.target && n===cover && !pick && contest.space>=1.06
        && (!tackle||clockIn>arrival+.12);
      return {x:clamp(x,-12,112),z:clamp(z,-.3,53.6),block,hands,kick,throwArm,crouch,signal,release,
        fall:0,turn:0,roll:0,wrap:0,absorb:0,push:0,shuffle:0,partner:-1,active:n===carrier,
        brace:blocked&&n===cover&&Math.abs(t-arrival)<.29,
        facing:(side?-1:1)*dir,locked:n===carrier||atBreak&&(n===catcher||!!mark)};
    });
    engageLine(actors,t,after);
    finishContact(actors,t,after);
    // Momentum carries nearby players a short distance past the whistle.
    // Blockers disengage and plant a recovery foot while the pile settles.
    const coast=1-(1-sat(after/.52))**2;
    for(const [n,a] of actors.entries()){
      if(a.locked||a.wrap||a.absorb||a.crouch||!path)continue;
      if(a.partner>=0){
        a.x-=coast*.28*Math.sin(a.face);
        a.z-=coast*.28*Math.cos(a.face);
      }else if(roles[n].line){
        a.block*=.65*(1-coast);
      }else if(tackle&&n!==0){
        const dist=Math.hypot(end.x-a.x,end.y-a.z);
        const step=clamp(dist-2.7,-.45,.64)*coast/Math.max(.4,dist);
        a.x+=(end.x-a.x)*step;
        a.z+=(end.y-a.z)*step;
      }
    }
    // Resolve shoulder overlap, preserving ball and tackle locations.
    for(let k=0;k<2;k++) for(let a=0;a<22;a++) for(let b=0;b<a;b++){
      const left=actors[a],right=actors[b],dx=left.x-right.x,dz=left.z-right.z;
      const r2=dx*dx+dz*dz;
      if(r2>=1.12||left.locked&&right.locked)continue;
      const r=Math.sqrt(r2)||.001,delta=(1.06-r)/(left.locked||right.locked?1:2);
      const ox=delta*dx/r,oz=delta*(r2?dz/r:1);
      if(!left.locked){left.x+=ox;left.z+=oz;}
      if(!right.locked){right.x-=ox;right.z-=oz;}
    }
    // Keep an arm target only while the opposing player is within reach.
    for(const a of actors) if(a.push>0) {
      const mate=actors[a.partner];
      const reach=1-ease((Math.hypot(mate.x-a.x,mate.z-a.z)-1.44)/.28);
      a.push*=reach;
      a.block*=.32+.68*reach;
    }
    return actors;
  }
  return {sample,carrierAt,total,tackle,td,arrival,flight,returned,recovery,runner,tackler};
}
