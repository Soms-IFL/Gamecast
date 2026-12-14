// Concentric, rounded decks share a common section grid. Lengths are in field yards.
export function buildBowl(T,scene,paint,venue) {
  const tau=Math.PI*2;
  const X=53,Z=16,R=20.6;
  const sections=32, samples=sections*12;
  let seed=315;
  function random(){ seed=(seed*16807)%2147483647;return seed/2147483647; }
  // Start at the middle of the far sideline, moving clockwise. Each quadrant
  // has four straight sections, three corner sections and one end section.
  function point(f,d=0,y=0){
    const quadrant=Math.floor(f/8)%4;
    const k=quadrant%2?8-f%8:f%8;
    const a=Math.max(0,Math.min(1,(k-4)/3))*Math.PI/2;
    const sx=quadrant<2?1:-1,sz=quadrant===0||quadrant===3?-1:1;
    const nx=Math.sin(a)*sx,nz=Math.cos(a)*sz;
    return new T.Vector3(50+sx*X*Math.min(1,k/4)+nx*(R+d),y,
      26.65+sz*Z*Math.min(1,8-k)+nz*(R+d));
  }
  function geometry(vertices,uv,index){
    const geo=new T.BufferGeometry();
    geo.setAttribute('position',new T.Float32BufferAttribute(vertices,3));
    geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
    geo.setIndex(index);
    return geo;
  }
  const surfaces=[];
  function surround(profile,finish,repeat=1){
    const pos=[],uv=[],indices=[];
    const m=profile.length;
    for(let i=0;i<=samples;i++){
      for(let j=0;j<m;j++){
        const [d,y]=profile[j],v=point(i/12,d,y);
        pos.push(v.x,v.y,v.z);
        uv.push(i/samples*repeat,j/(m-1));
        const n=i*m+j;
        if(i<samples&&j<m-1)indices.push(n,n+1,n+m,n+m,n+1,n+m+1);
      }
    }
    const mat=new T.MeshBasicMaterial({side:T.DoubleSide});
    if(finish.isTexture){mat.map=finish;finish.wrapS=T.RepeatWrapping;}
    else mat.color.set(finish);
    scene.add(new T.Mesh(geometry(pos,uv,indices),mat));
    surfaces.push([mat,mat.color.clone()]);
    return mat;
  }
  const steel=new T.InstancedMesh(new T.BoxGeometry(),new T.MeshBasicMaterial(),4800);
  const piece=new T.Object3D(),color=new T.Color();
  steel.count=0;
  const axis=new T.Vector3(0,0,1);
  function beam(a,b,w,h,c) {
    piece.position.lerpVectors(a,b,.5);
    piece.scale.set(w,h,a.distanceTo(b));
    piece.quaternion.setFromUnitVectors(axis,b.clone().sub(a).normalize());
    piece.updateMatrix();
    steel.setMatrixAt(steel.count,piece.matrix);
    steel.setColorAt(steel.count++,color.set(c));
  }
  const ribbon=paint(2048,96,(c,w,h)=>{
    c.fillStyle='#06152e';c.fillRect(0,0,w,h);
    for(let i=0;i<w;i+=512){
      c.fillStyle='#23aff5';
      for(let k=0;k<4;k++){
        const x=i+k*24;
        c.beginPath();c.moveTo(x,74);c.lineTo(x+31,21);c.lineTo(x+45,21);c.lineTo(x+14,74);c.fill();
      }
      c.fillStyle='#f0fbff';c.font='italic 900 61px Arial';c.fillText('IFL',i+144,70);
      c.fillStyle='#77d9ff';c.font='bold 34px Arial';c.fillText('GAMECAST',i+264,61);
    }
    c.fillStyle='#58ceff';c.fillRect(0,0,w,4);c.fillRect(0,h-4,w,4);
  });
  const lounge=paint(768,144,(c,w,h)=>{
    const g=c.createLinearGradient(0,0,0,h);
    g.addColorStop(0,'#193247');g.addColorStop(.4,'#598199');g.addColorStop(1,'#0d1d32');
    c.fillStyle=g;c.fillRect(0,0,w,h);
    for(let i=0;i<w;i+=96){
      if(random()>.42){c.fillStyle='#ffcb8377';c.fillRect(i+2,25,92,100);}
      c.fillStyle='#fff0c1';c.fillRect(i+9,25,77,5);
      c.fillStyle='#0a1726';
      for(let j=0;j<4;j++){
        const x=i+random()*84,y=75+random()*27;
        c.fillRect(x,y,16,50);c.beginPath();c.arc(x+8,y-5,6,0,tau);c.fill();
      }
      c.fillRect(i,0,5,h);
    }
    c.fillRect(0,0,w,14);c.fillRect(0,119,w,25);
  });
  const lamps=paint(512,80,(c,w,h)=>{
    c.fillStyle='#334a69';c.fillRect(0,0,w,h);
    for(let i=0;i<w;i+=16)for(let y=4;y<76;y+=18){
      c.fillStyle=random()>.18?'#f8ffff':'#add9ff';c.fillRect(i,y,14,15);
    }
  });
  const stairs=paint(512,256,(c,w,h)=>{
    c.fillStyle='#122338';c.fillRect(0,0,w,h);
    c.fillStyle='#738295';c.fillRect(0,0,44,h);c.fillRect(w-44,0,44,h);
    for(let i=0;i<h;i+=16){
      c.fillStyle='#06132788';c.fillRect(0,i,w,6);
      c.fillStyle='#e6b847';c.fillRect(35,i,8,2);c.fillRect(w-43,i,8,2);
    }
  });
  surround([[0,-.2],[0,1.83]],0x112237);
  surround([[-.05,.14],[-.05,1.55]],ribbon,9);
  surround([[0,1.8],[.8,1.8]],0x71879f);
  surround([[14.7,11.86],[14.7,15.92]],0x0b1628);
  surround([[14.6,12.05],[14.6,13.8]],ribbon,13);
  surround([[14.6,13.92],[14.6,14.05]],0x7deaff);
  surround([[14.7,14],[16.4,14.26]],0x344961);
  surround([[16.4,14.22],[16.4,17.33]],lounge,32);
  surround([[15.7,17.3],[15.7,18.3]],0x253d56);
  surround([[15.64,17.61],[15.64,17.77]],0xffe6ac);
  surround([[32,30.4],[32,32.4]],0x203446);
  surround([[31.92,30.7],[31.92,32.2]],ribbon,16);
  // Cantilevered canopy with structural ribs and a lit inner edge.
  surround([[33,32.2],[33,36.3],[12,33.9],[12,33.35]],0x25374a);
  surround([[32.8,35.9],[12.15,33.31]],0x52667c);
  surround([[12,33.34],[12,33.6]],0x97e5ff);
  surround([[12.1,32],[12.1,33.1]],lamps,48);
  for(let i=0;i<sections*3;i++){
    const f=i/3;
    beam(point(f,32,31.9),point(f,32,36),.37,.37,0x405771);
    beam(point(f,32,32),point(f,12,33.28),.3,.28,0x0d1c30);
    beam(point(f,32,35.66),point(f,12,33.28),.28,.28,0x94a4b9);
    for(let j=0;j<5;j++){
      const lo=32-4*j;
      beam(point(f,lo,32+.25*j),point(f,lo-4,35.6-.46*(j+1)),.16,.16,0xabbccc);
    }
  }
  // A cutout atlas and one mesh for the whole crowd. Each row has its own
  // elevation and sightline; the top vertices move independently of the feet.
  const atlas=paint(1024,256,c=>{
    const kits=['#114d85','#358de5','#f8fafc','#2393ab','#ad4359','#d1dce7','#ebb253','#193967'];
    for(let i=0;i<32;i++){
      const x=i%16*64+32,y=i<16?0:128;
      c.save();c.translate(x,y);
      const shirt=kits[i%8],skin=['#f7bf8e','#8d543c','#c17c55','#70442e'][Math.floor(random()*4)];
      c.fillStyle='#0a1527';c.fillRect(-21,88,42,38);
      c.fillStyle=shirt;c.beginPath();c.roundRect(-22,43,44,55,9);c.fill();
      c.fillStyle='#0004';c.fillRect(-21,77,43,19);
      c.strokeStyle=skin;c.lineCap='round';c.lineWidth=7;
      for(const s of [-1,1]){
        c.beginPath();c.moveTo(20*s,54);c.lineTo(27*s,i<16?74:38);c.lineTo(25*s,i<16?86:9);c.stroke();
      }
      c.fillStyle=skin;c.beginPath();c.arc(0,32,12.5,0,tau);c.fill();
      c.fillStyle=i%3?'#1a1b28':shirt;c.beginPath();c.arc(0,29,13,Math.PI,tau);c.fill();
      c.fillStyle='#ffffffaa';c.fillRect(-8,53,16,6);
      c.restore();
    }
  });
  const fans=[],uv=[],indices=[],tint=[],motion=[];
  for(const [d0,y0,height,depth] of [[.62,1.82,.633,.88],[15.96,18.3,.77,1.01]]){
    const steps=[];
    for(let j=0;j<16;j++){
      const d=d0+depth*j,y=y0+height*j;
      steps.push([d,y],[d+depth,y]);
      for(let section=0;section<sections;section++){
        const length=point(section,d).distanceTo(point(section+1,d));
        const count=Math.floor(length*.83/.635);
        for(let k=0;k<count;k++){
          const f=section+.087+.826*(k+.5+(random()-.5)*.24)/count;
          const base=point(f,d+.42,y),across=point(f+.002,d).sub(point(f,d)).normalize().multiplyScalar(.34);
          const variant=Math.floor(random()*16),u=variant/16;
          const high=1.28+random()*.43;
          const brightness=(.67+random()*.33)*(d0>10 ? .81:1);
          const phase=random()*tau;
          const n=fans.length/3;
          for(const [sign,top] of [[-1,0],[1,0],[-1,1],[1,1]]){
            fans.push(base.x+across.x*sign,y+high*top,base.z+across.z*sign);
            tint.push(brightness,brightness,brightness);
            uv.push(u+(sign<0 ? .001:.0615),.502+top*.496);
            motion.push(phase,top);
          }
          indices.push(n,n+1,n+2,n+1,n+3,n+2);
        }
        if(!j){
          for(let row=0;row<16;row+=4){
            const r=point(section,d+row*depth,y+row*height);
            beam(r,r.clone().add(new T.Vector3(0,.92,0)),.066,.066,0xb5c3cd);
          }
          beam(point(section,d,y+.92),point(section,d+15*depth,y+15*height+.92),.072,.072,0xe0e4eb);
        }
      }
    }
    surround(steps,stairs,32);
  }
  scene.add(steel);
  const crowdGeo=geometry(fans,uv,indices);
  crowdGeo.setAttribute('color',new T.Float32BufferAttribute(tint,3));
  crowdGeo.setAttribute('motion',new T.Float32BufferAttribute(motion,2));
  const fabric=new T.MeshBasicMaterial({map:atlas,alphaTest:.45,side:T.DoubleSide,vertexColors:true});
  const clock={value:0},cheer={value:0};
  fabric.onBeforeCompile=shader=>{
    shader.uniforms.seconds=clock;shader.uniforms.cheer=cheer;
    shader.vertexShader='attribute vec2 motion; uniform float seconds,cheer;\n'+shader.vertexShader
      .replace('#include <begin_vertex>',`#include <begin_vertex>
        float wave=sin(seconds*2.7+motion.x+position.x*.03);
        float up=step(0.82-cheer*.83,sin(motion.x*35.0+seconds*.85));
        transformed.y+=motion.y*(wave*.048+up*(.13+cheer*.24)+cheer*.18*abs(sin(seconds*6.+motion.x)));
        transformed.x+=motion.y*wave*.058;
        vMapUv.y-=up*.5;`);
  };
  scene.add(new T.Mesh(crowdGeo,fabric));
  // Existing score displays and camera flashes sit on the straight sections.
  for(const [x,z,r,w] of [[50,-10,0,106],[50,63.3,Math.PI,106],[-23.6,26.65,Math.PI/2,32],[123.6,26.65,-Math.PI/2,32]]){
    const g=new T.Group();scene.add(g);g.position.set(x,0,z);g.rotation.y=r;
    venue.furnish(g,w);
  }
  const motionOK=!window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return {
    light(night){
      fabric.color.set(night?0x96aada:0xffffff);
      for(const [mat,base] of surfaces){
        mat.color.copy(base);
        if(night&&mat.map!==ribbon&&mat.map!==lamps&&mat.map!==lounge)
          mat.color.multiplyScalar(.47);
      }
    },
    tick(ev,time,phase){
      if(!motionOK)return;
      clock.value=time/1000;
      const big=/TOUCHDOWN|RETURN TD|FIELD GOAL|PICK SIX|BLOCKED/.test(ev.banner);
      cheer.value=phase>=1?(big?1:.18):0;
      ribbon.offset.x=-time*.000013;
      for(const [mat] of surfaces)if(mat.map===ribbon)
        mat.color.set(big&&phase>=1?0xffcb76:0xffffff).multiplyScalar(big&&phase>=1?1.7:1);
    }
  };
}
