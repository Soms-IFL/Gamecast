'use strict';
// A single normalized timeline for live graphics and frame-by-frame MP4 exports.
const Presentation = (() => {
  const width=1600, height=710, gold='#ffda87', white='#f9fbff';
  const unit=x=>Math.max(0,Math.min(x,1));
  const ease=x=>1-Math.pow(1-unit(x),4);
  const source='media/champions.mp4';
  const trophy='media/champions.jpg';
  function paint(c, {teams,score,stage,gid,caption,season,ot,venue}, p, images, film) {
    const opening=!score, tied=!opening && score[0]===score[1];
    const bowl=stage==='bowl', champion=bowl && !opening && !tied;
    const winner=opening || score[1]>=score[0]?1:0;
    const left=teams[winner],right=teams[1-winner];
    const intro=ease(p/.16), reveal=ease((p-(champion ? .205 : .046))/(champion ? .165 : .18));
    const final=ot?'FINAL  /  OT':'FINAL';
    const label=bowl ? [season,'IFL Bowl'].filter(Boolean).join('   /   ') :
      stage==='semi' ? IFL.roundName(gid) : caption || 'IFL Gamecast';
    const font='"Barlow Condensed",Impact,"Arial Narrow",sans-serif';
    function rect(x,y,w,h,color) {c.fillStyle=color;c.fillRect(x,y,w,h);}
    function grad(x,y,x1,y1,...stops) {
      const g=c.createLinearGradient(x,y,x1,y1);
      stops.forEach((v,i)=>g.addColorStop(i/(stops.length-1),v));
      return g;
    }
    function text(s,x,y,size,color=white,max=1480,tracking=0,display=false) {
      c.save();
      c.textBaseline='middle';c.textAlign='center';c.fillStyle=color;
      c.font=display?'italic 800 '+size+'px '+font:'800 '+size+'px Inter,Arial,sans-serif';
      if ('letterSpacing' in c) c.letterSpacing=tracking+'px';
      c.fillText(String(s).toUpperCase(),x,y,max);
      c.restore();
    }
    function logo(t,x,y,size,shadow=true) {
      const img=images[t.id];
      if (!img?.naturalWidth) { text(t.abbr,x,y,size*.45,white,size,0,true);return; }
      c.save();
      if(shadow){ c.shadowColor='#0009';c.shadowOffsetY=8;c.shadowBlur=15; }
      const k=size/Math.max(img.naturalWidth,img.naturalHeight);
      c.drawImage(img,x-img.naturalWidth*k/2,y-img.naturalHeight*k/2,img.naturalWidth*k,img.naturalHeight*k);
      c.restore();
    }
    function rings(x,y,r,color,dir) {
      c.save();c.translate(x,y);
      for(let j=0;j<4;j++) {
        c.rotate(dir*(.4+p*.76)*(j+1));
        c.strokeStyle=j===1?color:'#ffffff44';c.lineWidth=j===1?5:1.6;
        c.setLineDash(j===3?[2,12]:j===1?[160,60,8,7,8,290]:[]);
        c.beginPath();c.arc(0,0,r+j*11,0,Math.PI*2);c.stroke();
      }
      c.restore();
    }
    function panel(t,x,size,dir) {
      c.save();c.beginPath();c.rect(x-size/2,0,size,height);c.clip();
      const [base,trim]=t.colors;
      rect(x-size/2,0,size,height,grad(x,0,x,height,base,'#071424'));
      c.globalAlpha=.13;
      logo(t,x-dir*size*.48,354,940,false);
      c.globalAlpha=1;
      for(let i=0;i<38;i++) {
        const px=x-size/2+i*size/37;
        rect(px,0,1.3,710,'#ffffff0d');
        rect(px,678,2,i%4?8:17,'#ffffff65');
      }
      c.save();c.translate(x,0);c.transform(1,0,-.34,1,0,0);
      for(let i=0;i<3;i++)rect(dir*(150+42*i)+125,0,22+i*6,710,'#ffffff0a');
      c.restore();
      rect(x-size/2,0,size,10,trim);rect(x-size/2,700,size,10,trim);
      c.restore();
    }
    function ribbon(x,y,s,color) {
      const length=Math.min(490,Math.max(300,22*s.length+80));
      rect(x-length/2,y-29,length,58,'#060e1eee');
      rect(x-length/2,y-29,5,58,color);rect(x+length/2-5,y-29,5,58,color);
      text(s,x,y+1,29,color,length-32,3);
    }
    function result(x,y) {
      const col=champion?gold:white;
      rect(x-328,y-50,656,100,'#040c19e8');
      rect(x-328,y-50,656,2,col);
      logo(left,x-272,y,71,false);logo(right,x+272,y,71,false);
      text(left.abbr,x-177,y,35,white,117,1);
      text(right.abbr,x+177,y,35,white,117,1);
      text(score[winner]+' – '+score[1-winner],x,y-8,63,col,215,0,true);
      text(final,x,y+33,20,col,174,3);
    }
    c.save();
    c.beginPath();c.rect(0,0,width,height);c.clip();
    rect(0,0,width,height,'#061123');
    if(opening || tied) {
      for(const [t,i] of [[left,-1],[right,1]]) {
        const x=800+400*i;
        c.save();c.translate(i*810*(1-intro),0);
        panel(t,x,800,i);
        rings(x,300,176,t.colors[1],i);
        logo(t,x+i*160*(1-reveal),295,326*reveal);
        c.globalAlpha=reveal;
        text(t.city,x,516+(1-reveal)*70,34,white,635,6);
        text(t.name,x,589+(1-reveal)*84,99,white,670,1,true);
        c.restore();
      }
      rect(798,0,4,710,grad(0,0,0,710,'#ffffff00','#fff','#ffffff00'));
      c.save();c.translate(800,302);c.scale(reveal,reveal);c.rotate(Math.PI/4);
      rect(-77,-77,154,154,bowl?gold:white);rect(-71,-71,142,142,'#07101e');
      c.rotate(-Math.PI/4);text(opening?'VS':score[0]+'–'+score[1],0,-3,opening?84:52,bowl?gold:white,145,0,true);c.restore();
      ribbon(800,52,opening?label:final+'   /   TIE',bowl?gold:white);
      if(venue && opening)text(venue,800,661,24,'#c7dbef',775,3);
    } else {
      const x=1086;
      if(champion){
        const frame=film?.readyState>=2?film:images.trophy;
        if(frame && (frame.videoWidth||frame.naturalWidth)) c.drawImage(frame,0,0,width,height);
        c.save();c.globalAlpha=reveal;
        rect(0,0,width,height,grad(450,0,1080,0,'#03091300','#080c17cc','#040918f2'));
        rect(0,0,width,7,gold);rect(0,703,width,7,gold);
        c.restore();
      }else{
        panel(left,800,1600,-1);
        rings(418,355,253,left.colors[1],1);
        logo(left,418-440*(1-reveal),350,492*reveal);
      }
      c.save();c.globalAlpha=reveal;c.translate(0,(1-reveal)*136);
      if(champion){
        logo(left,x,143,214);
        text(label,x,286,33,gold,770,6);
      }else{
        ribbon(x,119,stage==='semi'?'Advances to '+IFL.destination(gid):label,white);
      }
      text(champion?'Champions':'Victory',x,champion?365:254,champion?132:166,
        grad(0,champion?314:183,0,champion?421:324,'#fff9e2',gold,'#d9973e'),930,1,true);
      text(left.full,x,champion?477:406,champion?60:75,white,865,1,true);
      result(x,champion?594:550);
      c.restore();
      for(let j=0;j<92;j++){
        const a=j*47, y=((j*19)%370+Math.max(0,p-.22)*1120)-370;
        const px=(j*733)%1600+40*Math.sin(a+p*9);
        if(y<0 || y>710 || (px>634 && px<1540))continue;
        c.save();c.translate(px,y);c.rotate(a+13*p);
        rect(0,0,5,16*Math.cos(p*22+j),j%3?gold:white);c.restore();
      }
    }
    const beam=unit((p-(champion ? .25 : .12))/.28)*2600-500;
    if(beam<2000)rect(0,0,width,height,grad(beam-160,0,beam+180,90,'#fff0','#ffffff35','#fff0'));
    c.restore();
  }

  const images={}, reduced=matchMedia('(prefers-reduced-motion: reduce)');
  let film, frameId, expiry;
  function prepare(teams,logos,bowl) {
    for(const t of teams){
      if(!images[t.id] && logos[t.id]){
        const img=new Image();img.src=logos[t.id];images[t.id]=img;
      }
    }
    if(!bowl || images.trophy)return;
    images.trophy=new Image();images.trophy.src=trophy;
    if(reduced.matches)return;
    film=document.createElement('video');
    film.muted=true;film.playsInline=true;film.preload='auto';
    film.src=source;
  }
  function stop(){
    cancelAnimationFrame(frameId);clearTimeout(expiry);
    if(film && !film.paused) film.pause();
    document.getElementById('intro').replaceChildren();
  }
  function play(data,ms) {
    stop();
    if(reduced.matches)return 0;
    const host=document.getElementById('intro'), canvas=document.createElement('canvas');
    const champ=data.stage==='bowl' && data.score && data.score[0]!==data.score[1];
    const c=canvas.getContext('2d',{alpha:false});
    if(!c)return 0;
    canvas.width=width;canvas.height=height;
    canvas.setAttribute('role','img');
    canvas.setAttribute('aria-label',data.teams.map((t,i)=>t.full+(data.score?' '+data.score[i]:'')).join(' versus ')+(champ?' · IFL Bowl champions '+data.teams[data.score[0]>data.score[1]?0:1].full:''));
    host.appendChild(canvas);
    if(champ && film){film.currentTime=0;film.play().catch(()=>{});}
    const start=performance.now();
    function draw(now){
      const p=unit((now-start)/ms);
      if(p>=1){stop();return;}
      paint(c,data,p,images,champ && !film?.paused?film:null);
      canvas.style.opacity=String(Math.min(ease(p/.065),ease((1-p)/.105)));
      frameId=requestAnimationFrame(draw);
    }
    draw(start);
    expiry=setTimeout(stop,ms+30);
    return ms;
  }
  return {paint,prepare,play,stop,trophy,width,height,source};
})();
