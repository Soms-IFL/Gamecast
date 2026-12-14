import { playPlan } from './routes.js';
import * as T from './vendor/three.module.min.js';

const clamp=(x,a=0,b=1)=>Math.max(a,Math.min(x,b));
// A chamfered unit block keeps the squared silhouette and catches stadium light.
function padGeometry(){
  const geo=new T.BoxGeometry(1,1,1,3,3,3);
  const pos=geo.attributes.position, normal=geo.attributes.normal;
  const v=new T.Vector3(),core=new T.Vector3();
  for(let i=0;i<pos.count;i++){
    v.fromBufferAttribute(pos,i);
    for(const key of ['x','y','z']) if(Math.abs(v[key])<.45)v[key]=Math.sign(v[key])*.39;
    core.copy(v).clampScalar(-.39,.39);
    v.sub(core).normalize();
    normal.setXYZ(i,v.x,v.y,v.z);
    v.multiplyScalar(.11).add(core);
    pos.setXYZ(i,v.x,v.y,v.z);
  }
  return geo;
}
const offense=['QB','RB','OL','OL','OL','OL','OL','WR','WR','WR','TE'];
const defense=['S','LB','DL','DL','DL','DL','LB','CB','CB','S','LB'];
// Map the named participants onto a depth-chart formation once per play.
function lineup(team,def,ev) {
  if(ev.matchup){
    // Use the simulator's pre-snap IDs, even if a player left injured on this play.
    const m=ev.matchup,ids=m.personnel[+def];
    const players=ids.map(id=>team.players.find(p=>p.id===id)||
      Object.values(team.depth).flat().find(p=>p.id===id));
    const recoveryText=ev.text.split(/recovered by /i)[1]||'';
    return {players,featured:ids.indexOf(def?m.defender:m.attacker),
      recovery:players.findIndex(p=>p&&recoveryText.includes(p.short))};
  }
  const roles=[...(def?defense:offense)];
  if(!def && !/TWO-POINT/.test(ev.text) && ['fg','kickoff','pat','punt'].includes(ev.kind))roles[0]=ev.kind==='punt'?'P':'K';
  const used=new Set();
  const names=team.players.filter(p=>ev.text.includes(p.short)).sort((a,b)=>ev.text.indexOf(a.short)-ev.text.indexOf(b.short));
  const players=roles.map(role=>{
    const p=[...names.filter(n=>n.pos===role),...(team.depth[role]||[]),...team.players].find(n=>!used.has(n.id)&&!team.out.has(n.id));
    if(p)used.add(p.id);return p;
  });
  const featured=names.find(n=>def||!['QB','K','P'].includes(n.pos));
  if(featured&&!used.has(featured.id))players[def?0:7]=featured;
  const recoveryText=ev.text.split(/recovered by /i)[1]||'';
  const recovered=names.find(n=>recoveryText.includes(n.short));
  if(recovered&&!players.includes(recovered))players[def?6:8]=recovered;
  return {players,featured:featured?players.indexOf(featured):-1,recovery:players.indexOf(recovered)};
}

export function makeSquads(scene,invalidate) {
  // Common articulated rig. Batch all the moving body parts by shape.
  const part=new T.Object3D(),root=new T.Object3D(),matrix=new T.Matrix4(),color=new T.Color();
  function batch(geometry,material=new T.MeshLambertMaterial()){
    const mesh=new T.InstancedMesh(geometry,material,640);
    mesh.frustumCulled=false;scene.add(mesh);return mesh;
  }
  const block=batch(padGeometry()),round=batch(new T.SphereGeometry(.5,16,10),new T.MeshPhongMaterial({shininess:54}));
  block.castShadow=round.castShadow=true;
  const shadow=batch(new T.CircleGeometry(.5,16),new T.MeshBasicMaterial({transparent:true,opacity:.19,depthWrite:false}));
  function put(mesh,tint,x,y,z,w,h,d,pitch=0){
    part.position.set(x,y,z);part.scale.set(w,h,d);part.rotation.set(pitch,0,0);part.updateMatrix();
    matrix.multiplyMatrices(root.matrix,part.matrix);
    mesh.setMatrixAt(mesh.count,matrix);
    mesh.setColorAt(mesh.count++,color.set(tint));
  }
  // Two-link arm solve in the player's chest frame. Both hands follow the
  // moving pads (or waist), with the elbows bending down and out.
  const up=new T.Vector3(0,1,0),bone=new T.Vector3(),inv=new T.Matrix4();
  const shoulder=new T.Vector3(),elbowPos=new T.Vector3(),hand=new T.Vector3();
  const axis=new T.Vector3(),bend=new T.Vector3(),target=new T.Vector3();
  function link(tint,a,b,w,d) {
    bone.subVectors(b,a);
    const length=bone.length();
    part.position.addVectors(a,b).multiplyScalar(.5);
    part.scale.set(w,length+.045,d);
    part.quaternion.setFromUnitVectors(up,bone.normalize());
    part.updateMatrix();
    matrix.multiplyMatrices(root.matrix,part.matrix);
    block.setMatrixAt(block.count,matrix);
    block.setColorAt(block.count++,color.set(tint));
  }
  function contactArm(a,mate,side,arm,wrist,jersey,skin,accent,trim) {
    const wrap=a.wrap>0;
    const strength=wrap?a.wrap:a.push;
    const dx=mate.x-a.x,dz=mate.z-a.z;
    const distance=Math.max(.01,Math.hypot(dx,dz));
    const across=wrap ? .36:.267;
    const depth=wrap?-.06:.38;
    const y=wrap?1.02-.1*mate.absorb-.54*mate.fall:1.26-.14*mate.block+.045*side;
    target.set(mate.x+(side*across*dz-depth*dx)/distance,y,
      mate.z+(-side*across*dx-depth*dz)/distance).applyMatrix4(inv);
    shoulder.set(side*.36,1.42,0);
    hand.set(side*.374,1.42-.35*Math.cos(arm)-.32*Math.cos(wrist),
      -.35*Math.sin(arm)-.32*Math.sin(wrist)).lerp(target,strength);
    axis.subVectors(hand,shoulder);
    const span=Math.max(.12,Math.min(.695,axis.length()));
    axis.normalize();
    hand.copy(shoulder).addScaledVector(axis,span);
    bend.set(side*.73,-1,-.28);
    bend.addScaledVector(axis,-bend.dot(axis)).normalize();
    elbowPos.copy(shoulder).addScaledVector(axis,span*.5)
      .addScaledVector(bend,Math.sqrt(.35**2-(span*.5)**2));
    link(jersey,shoulder,elbowPos,.226,.255);
    put(round,accent,elbowPos.x,elbowPos.y,elbowPos.z,.225,.18,.22);
    link(skin,elbowPos,hand,.166,.178);
    put(round,trim,hand.x,hand.y,hand.z,.2,.23,.22);
  }
  const uniforms=Array.from({length:22},()=>{
    const canvas=document.createElement('canvas');canvas.width=canvas.height=128;
    const map=new T.CanvasTexture(canvas);map.colorSpace=T.SRGBColorSpace;
    const shirt=new T.Mesh(new T.PlaneGeometry(.53,.48),new T.MeshBasicMaterial({map,side:T.DoubleSide,transparent:true,alphaTest:.1}));
    scene.add(shirt);
    const patch=shirt.clone();patch.material=shirt.material.clone();scene.add(patch);
    return {shirt,patch,map,canvas};
  });
  const crests=new Map();
  const grip=new T.Vector3();
  // Two decal batches shared by all helmet shells, one per uniform.
  const helmets=[0,1].map(()=>{
    const canvas=document.createElement('canvas');canvas.width=canvas.height=96;
    const map=new T.CanvasTexture(canvas);map.colorSpace=T.SRGBColorSpace;
    const mesh=new T.InstancedMesh(new T.PlaneGeometry(.245,.245),new T.MeshBasicMaterial({map,alphaTest:.22}),22);
    mesh.frustumCulled=false;scene.add(mesh);
    return {canvas,map,mesh};
  });
  function uniform(u,team,logo,player,away){
    const key=team.id+'-'+player?.num+'-'+away+'-'+logo;
    if(u.key===key)return;
    u.key=key;
    if(logo&&!crests.has(logo)) {
      const image=new Image();crests.set(logo,image);
      image.onload=()=>{ for(const item of uniforms)item.key=null;invalidate(); };
      image.src=logo;
    }
    const ctx=u.canvas.getContext('2d');
    ctx.clearRect(0,0,128,128);
    ctx.textAlign='center';ctx.font='900 92px Arial';
    ctx.fillStyle=away?'#11223e':'#ffffff';ctx.strokeStyle=away?'white':'#122139';ctx.lineWidth=6;
    ctx.strokeText(player?.num??'',64,119);ctx.fillText(player?.num??'',64,119);
    const image=crests.get(logo);
    if(image?.naturalWidth)ctx.drawImage(image,43,0,42,42);
    u.map.needsUpdate=true;
  }
  const pelvis=new T.Matrix4(),offset=new T.Matrix4().makeTranslation(0,-.84,0);
  const chest=new T.Matrix4(),neck=new T.Matrix4();
  function model(index,team,away,logo,player,x,z,yaw,cycle,move,pose,mate,clock,ready,glance,pivot) {
    const u=uniforms[index];
    uniform(u,team,logo,player,away);
    const helmet=helmets[+away],badge=crests.get(logo);
    if(helmet.logo!==logo||helmet.ready!==!!badge?.naturalWidth){
      helmet.logo=logo;helmet.ready=!!badge?.naturalWidth;
      const ctx=helmet.canvas.getContext('2d');ctx.clearRect(0,0,96,96);
      if(helmet.ready)ctx.drawImage(badge,0,0,96,96);
      helmet.map.needsUpdate=true;
    }
    const [main,trim]=team.colors;
    const jersey=away?0xf8fafc:main,pants=away?main:0xe9eff5;
    const accent=away?trim:team.colors[1];
    const skin=[0x9e5e3d,0x603a2d,0xd1936a,0x754533][(player?.num||0)%4];
    root.position.set(x,.055,z);root.rotation.set(0,yaw,0);
    root.scale.set(1,1,1);root.updateMatrix();
    put(shadow,0x07121b,.12,0,-.12,1.02,1.1,1,-Math.PI/2);
    const bulky=/^(OL|DL)$/.test(player?.pos);
    const {block:pressure,hands,fall,kick:kicking,active,crouch,throwArm,signal,release}=pose;
    const blocking=pressure*(1-fall);
    const {absorb,wrap,roll,shuffle,push}=pose;
    move*=(1-fall)*(1-.68*push)*(1-.83*absorb);
    const idle=(1-move)*(1-push)*(1-fall)*(1-absorb);
    const breath=Math.sin(clock*(3.25+.29*Math.sin(index))+index*2.7)*idle;
    const shift=Math.sin(clock*1.95+index*4.3)*idle;
    const load=ready*(bulky?.39:player?.pos==='QB'?.08:.2)*(1-fall);
    const cut=pivot*move*(1-push);
    const counter=.092*Math.cos(cycle+.26)*move;
    const lean=(load+.024*breath+.41*blocking+.19*move+.62*crouch-.18*kicking-.22*throwArm
      +.22*absorb+.16*wrap+.05*shuffle)*(1-fall);
    const twist=.084*shift+.14*glance+counter*2.5+.45*cut+throwArm*.64+.105*shuffle+.22*roll*(absorb+wrap);
    const hips=.851-.39*load+.012*breath-.146*blocking-.33*crouch-.052*move*Math.cos(2*cycle-2.25)-.12*absorb;
    const swaying=.038*shift-.61*cut+Math.cos(cycle)*.054*move+.1*roll*(absorb+wrap);
    // The leg frame rotates about the hips. The upper body can lean and twist
    // without tilting the feet or sliding both soles forwards.
    root.scale.set(bulky?1.18:1,1,1);
    const pitch=(wrap?1.39:1.47)*fall;
    const bank=roll*fall*(wrap ? .48:.76);
    root.position.y=hips+((wrap ? .395:.35)-hips)*fall;
    root.rotation.set(pitch,yaw-counter,bank,'YXZ');
    root.updateMatrix();
    pelvis.copy(root.matrix);
    put(block,pants,0,.005,0,.56,.235,.39);
    put(block,0x152332,0,.11,0,.57,.07,.41);
    for(const side of [-1,1]){
      const phase=(cycle/(2*Math.PI)+(side===1?0:.5))%1;
      const planted=.51-.15*move;
      const stance=phase<planted;
      const stride=stance?phase/planted:(phase-planted)/(1-planted);
      const sweep=stance?1-2*stride:-Math.cos(Math.PI*stride);
      const lift=stance?0:Math.sin(Math.PI*stride)**1.5;
      // Match the sole sweep to distance travelled during stance.
      const strideLength=(1.03+1.52*move**(1/.7))*(1+.045*Math.sin(index*7));
      const step=.5*strideLength*planted*clamp(move*3.5)*sweep+side*(.06+.29*load+.18*blocking+.11*shuffle+.13*wrap)
        +.095*shuffle;
      const kick=side===1?kicking:0;
      const ankleZ=(step*(1-Math.abs(kick))+.78*Math.sin(1.6*kick))*(1-fall)
        -fall*(.11+.10*side*roll);
      const ankleY=(.095-hips+.33*move*lift+.73*(1-Math.cos(kick*1.58)))*(1-fall)
        -fall*(.69+.112*side*roll);
      const reach=Math.min(.883,Math.hypot(ankleY,ankleZ));
      const aim=Math.atan2(ankleZ,-ankleY);
      const flex=Math.acos(reach/.884);
      const thigh=aim+flex, shin=aim-flex;
      const ky=-.442*Math.cos(thigh),kz=.442*Math.sin(thigh);
      const fy=ky-.442*Math.cos(shin),fz=kz+.442*Math.sin(shin);
      const sx=side*(.153+.19*load+.077*blocking+.052*wrap);
      put(block,pants,sx,ky/2,kz/2,.247,.48,.28,-thigh);
      put(block,jersey,sx,(ky+fy)/2,(kz+fz)/2,.18,.45,.2,-shin);
      put(block,accent,sx,fy+.11*Math.cos(shin),fz-.11*Math.sin(shin),.19,.065,.212,-shin);
      put(block,0x101c2a,sx,fy,fz+.072,.213,.147,.35,lift*move*(.55+.45*Math.cos(Math.PI*stride))-kick*.5);
    }
    part.position.set(0,0,0);part.rotation.set(lean,twist,swaying,'YXZ');
    part.scale.set(1,bulky?1.06:1,1);part.updateMatrix();
    root.matrix.multiplyMatrices(pelvis,part.matrix);
    root.matrix.multiply(offset);
    root.quaternion.multiply(part.quaternion);
    if(mate)inv.copy(root.matrix).invert();
    if(active)grip.set(.35-.09*absorb,1.21,.38-.17*absorb).applyMatrix4(root.matrix);
    put(block,jersey,0,1.19,0,.61,.64,.41);
    put(round,jersey,0,1.41,0,.94,.36,.51);
    // Stabilize the gaze independently of the pad roll. Visor, cage and
    // both decals follow the same pivot at the base of the helmet.
    chest.copy(root.matrix);
    part.position.set(0,1.57,0);
    part.scale.setScalar(1);
    part.rotation.set(-lean*.66+.018*breath,glance+.36*pivot-.58*twist,-.67*swaying,'YXZ');
    part.updateMatrix();
    root.matrix.multiply(part.matrix).multiply(neck.makeTranslation(0,-1.57,0));
    put(round,main,0,1.79,0,.55,.57,.59);
    put(round,accent,0,1.79,0,.085,.591,.605);
    put(round,0x1c2b43,0,1.59,0,.43,.12,.43);
    put(block,0x142439,0,1.78,.245,.43,.14,.12);
    put(block,skin,0,1.64,.204,.31,.14,.12);
    for(const side of [-1,1]){
      put(block,0xbec9d4,0,1.62+side*.042,.316,.44,.026,.032);
      put(block,0xbec9d4,side*.206,1.69,.294,.025,.24,.05);
      part.position.set(side*.278,1.79,0);part.rotation.set(0,side*Math.PI/2,0);
      part.scale.setScalar(1);part.updateMatrix();
      helmet.mesh.setMatrixAt(helmet.mesh.count++,matrix.multiplyMatrices(root.matrix,part.matrix));
    }
    root.matrix.copy(chest);
    for(const side of [-1,1]){
      const label=side===1?u.shirt:u.patch;
      label.position.set(0,1.24,.249*side).applyMatrix4(root.matrix);
      label.quaternion.copy(root.quaternion);if(side<0)label.rotateY(Math.PI);
      // Opposite arm and leg swing. The throwing hand cocks back, then
      // extends over the shoulder. The other hand balances the release.
      const drive=side*Math.cos(cycle+.21)*move;
      const throwSide=side===1?throwArm:0;
      const held=active&&side===1&&hands<.1&&Math.abs(throwArm)<.05;
      const reach=Math.max(hands,side===-1?signal:0);
      const wind=side===1?Math.max(0,throwSide):0;
      const cast=side===1?release:0;
      const swing=held?-.59:-.12+.08*shift*side-.44*load+drive*.94-blocking*.93-reach*1.99-crouch*.52+Math.min(0,throwSide)*1.1;
      const natural=(swing*(1-wind)+1.62*wind)*(1-cast)-cast*2.15;
      const arm=natural*(1-absorb)+(held?-.61:-1.31)*absorb;
      const elbow=held?1.53:.57+.14*breath+.68*move-.26*drive-.47*blocking+.99*Math.max(0,throwSide)-reach*.56;
      const ax=side*(.374-.13*reach);
      put(round,jersey,side*.36,1.4,0,.32,.34,.37);
      const wrist=((arm-elbow)*(1-wind)+3.36*wind)*(1-cast)-cast*2.48;
      if(mate&&(wrap>0||push>0)){
        contactArm(pose,mate,side,arm,wrist,jersey,skin,accent,trim);
        continue;
      }
      const ey=1.42-.35*Math.cos(arm),ez=-.35*Math.sin(arm);
      put(block,jersey,side*.365,(1.42+ey)/2,ez/2,.228,.38,.26,arm);
      put(block,accent,side*.354,ey,ez,.235,.085,.261,arm);
      put(block,skin,ax,ey-.15*Math.cos(wrist),ez-.15*Math.sin(wrist),.159,.33,.173,wrist);
      put(round,trim,ax,ey-.32*Math.cos(wrist),ez-.32*Math.sin(wrist),.2,.23,.22);
      if(active&&side===1&&(wind>.05||cast>.05||hands>.05&&absorb<.05))
        grip.set(ax,ey-.36*Math.cos(wrist),ez-.36*Math.sin(wrist)).applyMatrix4(root.matrix);
    }
  }

  const arc=r=>Math.atan2(Math.sin(r),Math.cos(r));
  // Integrate from the snap, so cuts and strides replay identically at every
  // playback speed. Retain the last heading when planting or backing off.
  function strides(plan,path){
    const steps=Math.ceil((plan.total+.6)*20);
    const frames=Array.from({length:steps+1},(_,k)=>plan.sample(k/20));
    const tracks=frames[0].map((first,n)=>{
      let yaw=first.facing*Math.PI/2,cycle=n;
      return frames.map((frame,k)=>{
        const a=frame[n],prev=frames[Math.max(0,k-1)][n];
        const lo=Math.max(0,k-2),hi=Math.min(steps,k+2);
        const b=frames[lo][n],c=frames[hi][n];
        const dx=c.x-b.x,dz=c.z-b.z;
        const speed=Math.hypot(dx,dz)*20/(hi-lo);
        const set=!n&&(path?.special||plan.flight&&k/20<=plan.flight.t0)||a.crouch>.1;
        const forward=a.facing*Math.PI/2;
        const course=set||a.brace||a.block>.3?forward:
          speed>.58&&k/20<plan.total?Math.atan2(dx,dz):yaw;
        const goal=course+arc((a.face??course)-course)*Math.max(a.turn,a.push);
        const pivot=k?clamp(arc(goal-yaw)*.5,-.4,.4):0;
        yaw+=pivot;
        const ds=Math.hypot(a.x-prev.x,a.z-prev.z);
        const length=(1.03+.19*Math.min(speed,9))*(1+.045*Math.sin(n*7));
        cycle+=Math.min(.91,2*Math.PI*ds/length);
        return {cycle,yaw,speed,pivot};
      });
    });
    return (n,t)=>{
      const f=clamp(t*20,0,steps),j=Math.min(steps-1,Math.floor(f));
      const a=tracks[n][j],b=tracks[n][j+1],u=f-j;
      const lerp=key=>a[key]+(b[key]-a[key])*u;
      return {yaw:lerp('yaw'),cycle:lerp('cycle'),speed:lerp('speed'),pivot:lerp('pivot')};
    };
  }
  let previous, units, plan, cycle;
  function update(teams,logos,ev,path,t,x,z,phase,dir,loose,post=0,clock=t+post) {
    const off=ev.pre.poss;
    if(previous!==ev){
      units=[lineup(teams[off],false,ev),lineup(teams[1-off],true,ev)];
      plan=playPlan(ev,path,units);
      cycle=strides(plan,path);
      previous=ev;
    }
    const now=t+post;
    const actors=plan.sample(now);
    for(const mesh of [block,round,shadow])mesh.count=0;
    for(const h of helmets)h.mesh.count=0;
    for(let n=0;n<22;n++){
      const side=n>=11?1:0,i=n%11,teamIndex=side?1-off:off;
      const team=teams[teamIndex],player=units[side].players[i];
      const a=actors[n],gait=cycle(n,now);
      const move=clamp((gait.speed/8)**.7)*clamp(now*7);
      const ready=(path?1-clamp(now*4):0)*(1-a.crouch);
      const look=Math.atan2(x-a.x,z-a.z);
      const glance=Math.sin(look-gait.yaw)*(1-a.push)*(1-a.fall)
        *(a.active?.04:.76-.43*move)*clamp(Math.hypot(x-a.x,z-a.z)/2);
      model(n,team,teamIndex===1,logos[team.id],player,a.x,a.z,
        gait.yaw,gait.cycle,move,a,actors[a.partner],clock,ready,glance,gait.pivot);
    }
    for(const mesh of [block,round,shadow]){
      mesh.instanceMatrix.needsUpdate=true;mesh.instanceColor.needsUpdate=true;
    }
    for(const h of helmets)h.mesh.instanceMatrix.needsUpdate=true;
    const owner=plan.carrierAt(t);
    const player=owner<0?null:units[owner>=11?1:0].players[owner%11];
    // A team-only recovery should not credit an invented individual.
    const teamOnly=owner>=0&&plan.recovery&&t>=plan.recovery.t0&&units[owner>=11?1:0].recovery<0;
    return {player:teamOnly?null:player,grip:owner>=0?grip:null,
      contact:plan.runner>=0,fall:actors[owner]?.fall||0};
  }
  return {update};
}
