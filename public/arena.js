import { buildBowl } from './bowl.js';
import * as T from './vendor/three.module.min.js';
import { atmosphere } from './atmosphere.js';
import { pointAt, stagePath, heightAt } from './routes.js';
import { makeSquads } from './squads.js';

const clamp = (x,a=0,b=1) => Math.min(b,Math.max(a,x));
function paint(w,h,fn) {
  const c=document.createElement('canvas');
  c.width=w; c.height=h;
  fn(c.getContext('2d'),w,h);
  const texture=new T.CanvasTexture(c);
  texture.colorSpace=T.SRGBColorSpace;
  texture.anisotropy=4;
  return texture;
}
function turf(c,w,h) {
  c.scale(w/120,h/53.3);
  c.translate(10,0);
  for(let i=0;i<100;i+=5) {
    c.fillStyle=i%10?'#30834e':'#337b49';
    c.fillRect(i,0,5.02,53.3);
  }
  c.fillStyle='#132e49';
  c.fillRect(-10,0,10,53.3); c.fillRect(100,0,10,53.3);
  for(const x of [-10,100]){
    c.save();c.beginPath();c.rect(x,0,10,53.3);c.clip();
    c.strokeStyle='#234561';c.lineWidth=.48;
    for(let i=-12;i<55;i+=1.3){c.beginPath();c.moveTo(x,i);c.lineTo(x+10,i+10);c.stroke();}
    c.fillStyle='#22b1e6';c.fillRect(x<0?x+.32:x+9.34,0,.32,53.3);
    c.restore();
  }
  c.fillStyle='#f9ffff';
  c.textAlign='center'; c.textBaseline='middle';
  for(let i=0;i<=100;i++) {
    if(i%5===0) c.fillRect(i-.076,0,.152,53.3);
    else for(const z of [.6,23,29.75,52.1]) c.fillRect(i-.05,z,.1,.66);
    if(i%10 || !i || i===100) continue;
    for(const side of [1,-1]) {
      c.save(); c.translate(i,side===1?45:8.3); c.rotate(side===1?0:Math.PI);
      c.font='900 2.8px Arial'; c.fillText(Math.min(i,100-i),0,0);
      if(i!==50) {
        const d=Math.sign(i-50)*side;
        c.beginPath();c.moveTo(d*2,-.4);c.lineTo(d*2.7,0);c.lineTo(d*2,.4);c.fill();
      }
      c.restore();
    }
  }
  for(const d of [1,-1]) {
    c.save(); c.fillStyle='#ffffff'; c.translate(50+55*d,26.65); c.rotate(d*Math.PI/2);
    c.font='italic 900 7.6px Arial'; c.fillText('I  F  L',0,0);
    for(const sign of [-1,1])for(let i=0;i<3;i++){
      c.fillStyle=i===0?'#64d6ff':'#396b91';
      c.beginPath();c.moveTo(sign*(14+i*2.15),-2.8);c.lineTo(sign*(16+i*2.15),0);
      c.lineTo(sign*(14+i*2.15),2.8);c.lineTo(sign*(15.2+i*2.15),2.8);
      c.lineTo(sign*(17.2+i*2.15),0);c.lineTo(sign*(15.2+i*2.15),-2.8);c.fill();
    } c.restore();
  }
  c.strokeStyle='white';c.lineWidth=.6;c.strokeRect(-10,0,120,53.3);
  // Fine, seeded grass grain.
  c.resetTransform();
  const data=c.getImageData(0,0,w,h);
  for(let i=0;i<data.data.length;i+=4) {
    const px=i/4%w,py=Math.floor(i/(w*4));
    const rim=Math.max(0,Math.abs(py/h-.5)*2-.52);
    const n=((((i*16807^i*13)>>>0)%997)/997-.5)*15-rim*31;
    for(let k=0;k<3;k++) data.data[i+k]+=n;
  }
  c.putImageData(data,0,0);
}
function stadium(scene, invalidate) {
  const boxGeo=new T.BoxGeometry();
  function box(x,y,z,w,h,d,color,parent=scene) {
    const o=new T.Mesh(boxGeo,new T.MeshBasicMaterial({color}));
    o.position.set(x,y,z); o.scale.set(w,h,d); parent.add(o);return o;
  }
  function panel(parent,x,y,z,w,h,map,tilt=0) {
    const o=new T.Mesh(new T.PlaneGeometry(w,h),new T.MeshBasicMaterial({map,side:T.DoubleSide}));
    o.position.set(x,y,z);o.rotation.x=tilt;parent.add(o);return o;
  }
  const venue=atmosphere(T,scene,paint,box,panel);
  box(50,-.17,26.65,206,.2,144,0x1e3442);
  // A continuous white run-off strip and coaches' lanes frame the turf.
  box(50,-.046,26.65,122,.048,55.2,0xe5edeb);
  for(const d of [-1,1]){
    box(50,-.019,26.65+d*28.5,65,.013,1.14,0x1e4156);
    box(50,-.021,26.65+d*28.95,65,.023,.1,0xdae2eb);
  }
  box(50,-.08,26.65,126,.1,61,0x246442);
  const grass=panel(scene,50,0,26.65,120,53.3,paint(3072,1364,turf),-Math.PI/2);
  const badge=new Image();
  badge.onload=()=>{
    const map=paint(480,520,(c,w,h)=>c.drawImage(badge,0,0,w,h));
    const crest=panel(scene,50,.018,26.65,9,10,map,-Math.PI/2);
    crest.material.transparent=true;invalidate();
  };
  badge.src="IFL.svg";
  const markers=Array.from({length:6},(_,n)=>paint(128,80,c=>{
    c.fillStyle='#ff7e18';c.fillRect(0,0,128,80);
    c.fillStyle='#0a1525';c.textAlign='center';c.font='900 70px Arial';
    c.fillText(n?n*10:'G',64,66);
  }));
  const bowl=buildBowl(T,scene,paint,venue);
  for(const d of [-1,1]) {
    const x=50+d*60;
    box(x+d,1.6,26.65,.21,3.2,.21,0xffd132);
    box(x+d*.5,3.25,26.65,1.2,.18,6.35,0xffd132);
    box(x+d,1,26.65,.5,2,.5,0x152744);
    for(const side of [-1,1]){
      box(x,9,26.65+side*3.1,.15,11.6,.15,0xffd132);
      box(50+50*d,.25,26.65+side*26.7,.2,.5,.2,0xff6617);
    }
    for(let j=0;j<=100;j+=10){
      const z=26.65+d*27.77;
      box(j,.32,z,1.08,.64,.41,0xe96518);
      const flag=panel(scene,j,.32,z-d*.218,1.08,.64,markers[Math.min(j,100-j)/10]);
      if(d>0)flag.rotation.y=Math.PI;
      if(j<20||j>80)continue;
      box(j,.48,26.65+d*32,7,.2,.75,0xcedbe4);
      box(j,.24,26.65+d*32,5,.48,.42,0x4c5c6e);
      box(j,1,26.65+d*32.4,7,.55,.09,0x899eb2);
    }
  }
  const shade=new T.Mesh(new T.PlaneGeometry(134,70),new T.ShadowMaterial({opacity:.34,depthWrite:false}));
  shade.rotation.x=-Math.PI/2; shade.receiveShadow=true;shade.position.set(50,.04,26.65);
  shade.renderOrder=1;scene.add(shade);
  const lines=[0x38afff,0xffd02c].map(color=>box(0,.038,26.65,.13,.025,53,color));
  return {lines,light(night){
    bowl.light(night);
    grass.material.color.set(night?0xc0e7ed:0xffffff);
    venue.light(night);
  },tick(teams,ev,time,phase){
    bowl.tick(ev,time,phase);
    venue.tick(teams,ev,time,phase);
  }};
}

export function createArena(canvas) {
  const renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:false});
  renderer.setPixelRatio(Math.min(1.6,window.devicePixelRatio));
  const scene=new T.Scene(), camera=new T.PerspectiveCamera(42,2.25,.12,320);
  scene.background=new T.Color(0x7fa8cc);
  scene.fog=new T.FogExp2(0x89b2da,.0048);
  const fill=new T.HemisphereLight(0xfffaff,0x899899,1.85);
  const rim=new T.DirectionalLight(0x9acfff,0);
  rim.position.set(45,34,-52);scene.add(fill,rim);
  const sun=new T.DirectionalLight(0xfff6df,2.15);
  sun.position.set(10,65,56);sun.target.position.set(50,0,26.65);scene.add(sun,sun.target);
  renderer.shadowMap.enabled=true;
  renderer.shadowMap.type=T.PCFShadowMap;
  sun.castShadow=true;
  sun.shadow.mapSize.set(2048,2048);
  Object.assign(sun.shadow.camera,{left:-70,right:70,top:70,bottom:-70,near:.5,far:165});
  sun.shadow.camera.updateProjectionMatrix();sun.shadow.bias=-.0002;
  let dirty=true, lastTime, lastAngle, lastGame, lastIndex, path;
  const invalidate=()=>{dirty=true;};
  const {lines,tick,light}=stadium(scene,invalidate);
  const squads=makeSquads(scene,invalidate);
  const ball=new T.Mesh(new T.SphereGeometry(1,20,12),new T.MeshStandardMaterial({color:0x9b421e,roughness:.72}));
  ball.scale.set(.32,.185,.185);scene.add(ball);
  for(const x of [-.61,.61]){
    const stripe=new T.Mesh(new T.TorusGeometry(.79,.058,6,24),new T.MeshBasicMaterial({color:0xfff9dc}));
    stripe.rotation.y=Math.PI/2;stripe.position.x=x;ball.add(stripe);
  }
  const dot=new T.Mesh(new T.CircleGeometry(.33,24),new T.MeshBasicMaterial({color:0x0b191d,transparent:true,opacity:.6}));
  dot.rotation.x=-Math.PI/2;scene.add(dot);
  const pointer=new T.Sprite(new T.SpriteMaterial({
    map:paint(128,96,c=>{
      c.beginPath();c.moveTo(12,13);c.lineTo(116,13);c.lineTo(64,84);c.closePath();
      c.strokeStyle='#071624';c.lineWidth=12;c.stroke();c.fillStyle='#ffdc59';c.fill();
    }),depthTest:false,depthWrite:false
  }));
  pointer.renderOrder=10; scene.add(pointer);
  const marker=new T.Mesh(new T.RingGeometry(.69,.78,48),new T.MeshBasicMaterial({color:0xffdd66}));
  marker.rotation.x=-Math.PI/2;scene.add(marker);
  const idTag=document.getElementById('actor3d');
  let width=0,height=0;
  let frames=0,stamp=0;
  // Ease GPU pressure on phones or software WebGL. Count only uninterrupted playback.
  function adaptResolution(){
    const now=performance.now();
    if(++frames===1)stamp=now;
    if(frames<24)return;
    const avg=(now-stamp)/(frames-1);
    frames=0;
    const ratio=renderer.getPixelRatio();
    const next=avg>48?Math.max(.8,ratio-.25):avg<20?Math.min(ratio+.1,1.6,devicePixelRatio):ratio;
    if(next!==ratio)renderer.setPixelRatio(next);
  }
  let lastNight;
  function draw(player,teams,time,angle,logos,segments,night) {
    if(lastNight!==night){
      light(night);
      scene.background.set(night?0x05132a:0x7fa8cc);
      scene.fog.color.set(night?0x142949:0x89b2da);
      scene.fog.density=night ? .006:.0048;
      fill.intensity=night?1.13:1.85;
      rim.intensity=night?2.45:.35;
      sun.color.set(night?0xe2f3ff:0xfff6df);
      lastNight=night;dirty=true;
    }
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(!w||!h)return;
    if(w!==width||h!==height){
      width=w;height=h;renderer.setSize(w,h,false);camera.aspect=w/h;
      camera.updateProjectionMatrix();dirty=true;
    }
    if(!dirty && lastGame===player && lastAngle===angle && lastTime===time)return;
    if(player===lastGame&&time>lastTime&&time-lastTime<500)adaptResolution();
    else frames=0;
    let i=clamp(player.idx,0,player.N-1);
    while(i>0 && player.tl[i].start>time)i--;
    while(i+1<player.N && player.tl[i+1].start<=time)i++;
    const ev=player.full.events[i],slot=player.tl[i],snap=ev.pre;
    const cut=player!==lastGame||i!==lastIndex||angle!==lastAngle||time<lastTime||time-lastTime>350;
    if(cut) path=ev.path?.length>1?stagePath(ev,segments(ev.path)):null;

    lastGame=player;lastTime=time;lastAngle=angle;lastIndex=i;dirty=false;
    const phase=(time-slot.start-slot.pre)/Math.max(1,slot.act),p=clamp(phase);
    const dir=snap.attackRight?1:-1;
    const t=p*(path?.total||0);
    const {seg,u,x,z}=path?pointAt(path,t):{x:snap.ballAbs,z:snap.ballY,u:0};
    const kick=path?.place&&!path.blocked;
    const y=heightAt(seg,u),lift=Math.max(0,y-1.22);
    const yaw=seg?Math.atan2(seg.b.y-seg.a.y,seg.b.x-seg.a.x):0;
    const air=seg&&seg.peak>0;
    const loose=path?.missed;
    ball.position.set(x,y,z);
    ball.rotation.set(t*9,-yaw,air?Math.atan2(seg.peak*4*(1-2*u)+seg.h1-seg.h0,Math.hypot(seg.b.x-seg.a.x,seg.b.y-seg.a.y)):0,'YZX');
    dot.position.set(x,.07,z);
    lines.forEach((line,j)=>{line.visible=snap.phase==='play';line.position.x=j?snap.fdAbs:snap.ballAbs;});
    const post=Math.max(0,(time-slot.start-slot.pre-slot.act)/1000);
    const actor=squads.update(teams,logos,ev,path,t,x,z,phase,dir,loose,post,time/1000);
    if(actor.grip){
      ball.position.copy(actor.grip);
      ball.rotation.x=.15;
      ball.rotation.z=.26;
    }
    tick(teams,ev,time,phase);
    // Sample ahead and behind the ball, rather than lagging one frame at a time.
    // The same instant has exactly the same framing on a seek or a slow-motion replay.
    const mode=angle||(kick?2:1);
    const wide=time<0||!path;
    const pos=new T.Vector3(),focus=new T.Vector3(x,1+lift*.84,z);
    if(wide) {
      const a=clamp(-time/6600);
      pos.set(50+Math.sin(a*1.46)*59,16+10*a,59-14*a);
      focus.set(50,5,26.65);
    } else {
      const ahead=pointAt(path,t+.32),behind=pointAt(path,t-.32);
      const cx=x*.52+(ahead.x+behind.x)*.24;
      const cz=z*.52+(ahead.z+behind.z)*.24;
      const distance=Math.hypot(ahead.x-behind.x,ahead.z-behind.z);
      const travel=clamp((distance-4)/13);
      const reversal=!path.blocked&&(ev.kind==='kickoff'||ev.kind==='punt'||/INTERCEPTED/.test(ev.text));
      const passEnd=path.segs.find(s=>s.b.m==='kick')||path.segs.find(s=>s.b.m==='air');
      const since=passEnd?t-passEnd.t0-passEnd.dur:0;
      const returning=reversal&&since>=0;
      const d=returning?-dir:dir;
      const dead=clamp(post/.58);
      focus.x+=clamp((ahead.x-x)*.29,-2.25,2.25);
      focus.z+=clamp((ahead.z-z)*.2,-1.3,1.3);
      if(mode===4){
        // Keep the perch across midfield from the snap. Pull the aim
        // toward the ball if a return crosses back under the camera.
        const end=snap.ballAbs<50?1:-1;
        pos.set(50+end*53+(cx-50)*.24,19,58);
        const wideAim=clamp((Math.hypot(pos.x-cx,pos.z-cz)-21)/44);
        focus.set(cx+(50-cx)*wideAim*.3,1+wideAim*4+lift*.71,cz+(26.65-cz)*wideAim*.32);
      } else if(mode===3){
        pos.set(clamp(cx,12,88),45,clamp(cz,19,33)+17);
      } else if(mode===2){
        // Sweep across the runner's shoulder after a turnover instead of flipping 180°.
        const turn=reversal?clamp(since/.82)*Math.PI:0;
        const radius=9+lift*.63+travel*4;
        pos.set(cx-dir*Math.cos(turn)*radius,4.7+lift*.91+travel*2,cz+2.6+Math.sin(turn)*radius);
        focus.x+=dir*Math.cos(turn)*1.25;
      } else {
        const reach=clamp((52-cz)*.17,0,6);
        const zoom=angle?0:clamp((p-.49)*2.1)*clamp((path.total-1)*.52);
        const truck=angle?0:clamp((t-.05)/.72);
        pos.set(cx-dir*(7+reach*.4+3*(1-truck)),8+reach*.44+lift*.83+travel*4,cz+13+reach+lift*.39+travel*4);
        focus.x+=dir*(1.55-zoom);
        if(!angle){
          // Settle into a low sideline tracking shot during long runs.
          const follow=zoom*(1-clamp(lift*.4))*(.96-dead*.2);
          pos.lerp(new T.Vector3(cx-d*5.2,3.8,cz+8.8),follow);
          if(post>0)pos.lerp(new T.Vector3(cx-d*6,5.1,cz+8),dead*.59);
        }
      }
    }
    if(actor.contact&&!angle){
      // Stay above traffic between the tackles. Ease toward the open side
      // before impact, then follow the players down rather than the old ball height.
      const close=clamp((p-.58)/.42);
      const blend=close*close*(3-2*close)*(1-clamp(lift*.55));
      const finish=ev.path.at(-1);
      const inside=Math.abs(finish.x-snap.ballAbs)<8 && Math.abs(finish.y-snap.ballY)<8;
      const side=ev.kind==='sack'?-dir:dir;
      const near=new T.Vector3(x+side*(inside?2.8:-2.3),inside?5.9:3.85,z+7.35);
      pos.lerp(near,blend);
      focus.lerp(new T.Vector3(x,.99-.56*actor.fall,z),blend);
    }
    if(path?.blocked&&!angle){
      // Frame the punter and the oncoming rusher together through the block.
      const spot=path.segs.find(s=>s.action==='block');
      const blend=clamp(t/.78);
      pos.lerp(new T.Vector3(spot.a.x-dir*4.8,4.35,spot.a.y+10),blend);
      focus.lerp(new T.Vector3(spot.b.x,1.1,spot.b.y),blend*.58);
    }
    pos.z=Math.min(pos.z,60.5);pos.x=clamp(pos.x,-19,119);
    camera.position.copy(pos);
    camera.lookAt(focus);
    const action={snap:'Long snap',gather:'Punt',hold:'Hold',block:'Kick',deflect:'Blocked',spill:'Loose ball',bounce:'Loose ball',recover:'Recovery'};
    const label=action[seg?.action];
    const info=wide||post>.18?'':actor.player?'#'+actor.player.num+'  '+actor.player.short:label||'';
    if(idTag.textContent!==info)idTag.textContent=info;
    pointer.visible=marker.visible=!wide&&actor.fall<.25;
    marker.position.set(x,.066,z);
    const size=camera.position.distanceTo(ball.position)*.037;
    pointer.position.set(x,Math.max(y+.5,2.38)+size*.43,z);
    pointer.scale.set(size,.75*size,1);
    renderer.render(scene,camera);
  }
  return {draw};
}
