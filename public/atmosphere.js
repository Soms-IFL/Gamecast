// A single neutral bowl. The scoreboard and sideline uniforms follow the game.
export function atmosphere(T,scene,paint,box,panel) {
  const board=paint(1024,256,()=>{});
  const flashPoints=[];
  const tmp=new T.Object3D(),color=new T.Color();
  let seed=1485;
  const rand=()=> (seed=seed*16807%2147483647)/2147483647;
  const glow=paint(128,128,c=>{
    const g=c.createRadialGradient(64,64,0,64,64,64);
    g.addColorStop(0,'#e1faff');g.addColorStop(.24,'#95cafa99');g.addColorStop(1,'#699fe400');
    c.fillStyle=g;c.fillRect(0,0,128,128);
  });
  const lampMat=new T.SpriteMaterial({map:glow,transparent:true,opacity:.6,depthWrite:false,blending:T.AdditiveBlending});
  function furnish(group,width) {
    if(width<100){
      box(0,17,-12,32,8.7,1,0x071325,group);
      box(0,12.76,-12,32,.14,1.3,0x79dfff,group);
      panel(group,0,17,-11.44,31,7.75,board);
    }
    for(let j=-1;j<=1;j++){
      const flare=new T.Sprite(lampMat);
      flare.scale.set(34,9,1);flare.position.set(j*width*.36,32.4,-11.8);group.add(flare);
    }
    // Portal openings along the lower concourse.
    for(const j of (width>100?[-.37,0,.37]:[0])){
      box(j*width,3.8,-2.83,6.3,4.7,5.7,0x263953,group);
      box(j*width,3.6,.06,5.6,4,.2,0x081224,group);
      box(j*width,5.5,.18,4.6,.11,.08,0xbceafe,group);
      for(const side of [-1,1])box(j*width+2.55*side,3.54,.18,.1,3.86,.1,0x25baff,group);
      const sign=paint(256,48,c=>{
        c.fillStyle='#162638';c.fillRect(0,0,256,48);c.textAlign='center';
        c.fillStyle='#ffffff';c.font='italic 900 32px Arial';c.fillText('IFL   /   '+(j===0?'FIELD':j>0?'EAST':'WEST'),128,36);
      });
      panel(group,j*width,5.98,.2,5.4,.85,sign);
    }
    for(let i=0;i<130;i++){
      const z=rand()*28;
      const v=new T.Vector3((rand()-.5)*width,2.1+z*.73+(z>15?1.8:0),-z+.53);
      group.localToWorld(v);flashPoints.push(v);
    }
  }
  const flashes=new T.Points(new T.BufferGeometry(),
    new T.PointsMaterial({map:glow,transparent:true,size:1.55,depthWrite:false,blending:T.AdditiveBlending}));
  flashes.frustumCulled=false;scene.add(flashes);
  // Static reserves, officials and crew. One draw call for both benches.
  const extras=new T.InstancedMesh(new T.BoxGeometry(),new T.MeshLambertMaterial(),1600);
  extras.castShadow=true;extras.count=0;scene.add(extras);
  function put(x,y,z,w,h,d,c,tilt=0,yaw=0){
    tmp.rotation.set(tilt,yaw,0);
    tmp.position.set(x,y,z);tmp.scale.set(w,h,d);tmp.updateMatrix();
    extras.setMatrixAt(extras.count,tmp.matrix);
    extras.setColorAt(extras.count++,color.set(c));
  }
  function sideline(teams) {
    extras.count=0;seed=915;
    for(let side=0;side<2;side++){
      const dir=side?1:-1,z0=26.65+dir*29.8;
      // Break up the bench into small groups around drinks carts.
      for(const x of [15,35,65,85]){
        const z=z0+dir*3;
        put(x,.58,z,2.9,.97,.94,0x16304c);
        put(x,1.08,z,3,.12,1,0xe1ecf3);
        for(const a of [-1,1]){
          put(x+a, .18,z,.35,.36,1.04,0x0c1625);
          put(x+a*.72,1.5,z,.74,.82,.74,0xef5814);
          put(x+a*.72,1.93,z,.8,.14,.8,0xffffff);
          put(x+a*.72,1.27,z-dir*.4,.14,.14,.14,0xffffff);
        }
      }
      for(let j=0;j<45;j++){
        const x=19+Math.floor(j/5)*7+j%5*1.14+rand()*.28;
        const coach=j%7===0,sitting=!coach&&j%4===0&&Math.abs(x-Math.round(x/10)*10)<3;
        const z=sitting?26.65+dir*31.95:z0+dir*(coach?-.94:rand()*1.28-.45);
        const kit=coach?0x142137:side?0xf9fcff:teams[side].colors[0];
        const legs=coach?0xb0a38b:side?teams[side].colors[0]:0xe2e8ef;
        const skin=rand()<.5?0x87523b:0xc48660;
        const y=sitting?-.21:rand()*.09;
        const look=(rand()-.5)*.83;
        for(const a of [-1,1]){
          const foot=z-dir*(sitting?.4:a*.09);
          put(x+.17*a,.34,foot,.21,.56,.25,legs);
          put(x+.17*a,.71+y*.45,(z+foot)/2,.25,.49,.28,legs,dir*(sitting?1.39:a*.24));
          put(x+.38*a,1.21+y,z,.21,.4,.24,kit);
          const angle=coach?1.42:rand()*1.15;
          put(x+.38*a,1.04+y-.16*Math.cos(angle),z-dir*.16*Math.sin(angle),.16,.37,.17,skin,dir*angle);
          put(x+.17*a,.09,foot-dir*.06,.24,.17,.37,0x162432);
        }
        put(x,1.14+y,z,.61,.72,.42,kit);
        put(x,1.4+y,z,.86,.27,.39,kit);
        put(x,1.68+y,z,.37,.33,.38,skin,0,look);
        put(x,1.84+y,z,.45,coach?.11:.32,.49,coach?0xf9fafc:teams[side].colors[0],0,look);
        put(x,1.76+y,z-dir*.21,.38,.07,.17,coach?0xffffff:0x101e34,0,look);
      }
    }
    extras.instanceMatrix.needsUpdate=extras.instanceColor.needsUpdate=true;
    extras.computeBoundingSphere();
  }
  let fixture='',scoreKey='',bucket=-1;
  function tick(teams,ev,time,phase) {
    const key=teams.map(t=>t.id).join('-');
    if(fixture!==key){fixture=key;sideline(teams);}
    const snap=phase>=1?ev.post:ev.pre;
    const label=phase>=1&&ev.banner?ev.banner:'IFL   /   GAMECAST';
    const id=[key,snap.qtr,...snap.score,label].join(' ');
    if(scoreKey!==id){
      const ctx=board.image.getContext('2d');
      ctx.fillStyle='#061326';ctx.fillRect(0,0,1024,256);ctx.textAlign='center';
      for(const i of [0,1]){
        const mid=190+i*644;
        ctx.fillStyle=teams[i].colors[0];ctx.fillRect(mid-190,0,380,256);
        ctx.fillStyle='#0711227a';ctx.fillRect(mid-190,0,380,256);
        ctx.fillStyle='white';ctx.font='italic 900 64px Arial';ctx.fillText(teams[i].abbr,mid,70);
        ctx.font='900 160px Arial';ctx.fillText(snap.score[i],mid,222);
      }
      ctx.fillStyle='#72ddff';ctx.font='bold 34px Arial';ctx.fillText(label,512,73,230);
      ctx.fillStyle='#fff';ctx.font='900 74px Arial';ctx.fillText(snap.qtr>4?'OT':'Q'+snap.qtr,512,181);
      board.needsUpdate=true;scoreKey=id;
    }
    const step=Math.floor(time/115);
    if(step!==bucket){
      bucket=step;
      if(!flashes.geometry.attributes.position)flashes.geometry.setFromPoints(flashPoints);
      flashes.geometry.setDrawRange(Math.abs(step*23)%450,ev.banner&&phase>=1?42:9);
    }
  }
  return {furnish,tick,light(night){
    lampMat.opacity=night ? .99:.48;
    flashes.material.opacity=night?1:.55;
  }};
}
