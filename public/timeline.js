'use strict';
function createTimeline({root, NET, crest, esc, serverNow, offlineNote, replay, archive}) {
  const team = id => IFL.getTeam(id);
  const mark = (id, size) => crest(team(id), size);
  const clubs = ids => '<div class="tlClubs">'+ids.map(id =>
    `<span>${mark(id,26)}${esc(team(id).full)}</span>`).join('')+'</div>';
  const chapter = (key, date, title, copy, extra = '') => `
    <article id="tl-${key}" tabindex="-1">
      <small>${date}</small><h2>${title}</h2><p>${copy}</p>${extra}
    </article>`;
  const score = g => g.result.score.join('–') + (g.result.ot ? ' OT' : '');
  function fixture(g, number) {
    return `<button class="tlFixture" data-season="${number}" data-game="${esc(g.gid)}">
      <small>${esc('S'+number+' · '+(g.label || 'Week '+g.week))}</small>
      <span>${team(g.home).abbr} ${mark(g.home,24)}</span>
      <b>${score(g)}</b><span>${mark(g.away,24)} ${team(g.away).abbr}</span>
      <em>▶ Replay</em></button>`;
  }
  function season(s, previous, current) {
    const n = s.number;
    const played = s.games.filter(g => g.result && (!current || g.airStart + g.dur <= serverNow()));
    const final = played.find(g => g.gid === 'P-F');
    const playoffs = played.filter(g => g.playoff && g !== final);
    const ids = s.teams || (n === 1 ? IFL.ORIGINAL_TEAMS : IFL.PRE_SPLIT);
    const added = previous?.teams ? ids.filter(id => !previous.teams.includes(id)) : [];
    const key = 's'+n;
    let title, copy, box = '';
    if (final) {
      const [a,b] = final.result.score;
      const [winner, loser] = a > b ? [final.home,final.away] : [final.away,final.home];
      const champ = team(winner);
      const points = g => g.result.score[0] + g.result.score[1];
      const shootout = played.filter(g=>!g.playoff).sort((a,b)=>points(b)-points(a))[0];
      const record = s.standings?.find(t => t.id === winner);
      const semi = playoffs.find(g => g.home === winner || g.away === winner);
      title = esc(champ.city) + (n === 1 ? ' wins the first IFL Bowl' : ' lifts the trophy');
      const path = semi ? `The ${esc(champ.name)} beat ${esc(team(semi.home === winner ? semi.away : semi.home).city)} ${Math.max(...semi.result.score)}–${Math.min(...semi.result.score)}${semi.result.ot ? ' in overtime' : ''} to reach the Bowl. ` : '';
      copy = path + `${semi ? 'They' : 'The '+esc(champ.name)} finished the season with a ${Math.abs(a-b)}-point win over the ${esc(team(loser).full)}.`;
      if (n===1 && winner==='ARG' && playoffs.some(g => g.home==='ARG' && g.away==='KYL' && score(g)==='30–27'))
        copy = 'Argiroupolis edged Kyleton 30–27 in the semifinal. The Silvers went on to beat Ashford for the inaugural title. For the Polar Bears, that three-point loss would linger for years.';
      if (n===2 && winner==='MON' && loser==='BRV' && added.includes('MON') && added.includes('BRV')) {
        title = 'Two newcomers reach the Bowl';
        copy = 'Four clubs joined the original eight. Two of them, Montford and Bradyville, made the final in their first season. The Monarchs took the trophy home.';
      }
      if (n===3 && winner==='ARG' && previous?.champion==='MON' && semi?.result.ot && [semi.home,semi.away].includes('MON'))
        copy = 'The defending champion Monarchs took the Silvers to overtime in the semifinal. Argiroupolis survived, then beat '+esc(team(loser).city)+' in the Bowl.';
      if (n===4 && winner==='NSO' && previous?.champion==='ARG' && semi && [semi.home,semi.away].includes('ARG')) {
        title = 'New Southington closes the IFC era';
        copy = 'The Skylines knocked out defending champion Argiroupolis '+score(semi)+' in the semifinal. Their win over '+esc(team(loser).city)+' made them the last champions of the single-conference league.';
      }
      box = `<div class="tlBowl" style="--champ:${champ.colors[0]}">
        ${mark(winner,76)}<div><small>IFL Bowl · Season ${n}</small><strong>${esc(champ.full)}</strong>
        <span>${Math.max(a,b)}–${Math.min(a,b)}${final.result.ot?' OT':''} vs. ${esc(team(loser).full)}</span></div>
        <button data-season="${n}" data-game="P-F">▶ Replay Bowl</button></div>
        <details><summary>Road to the Bowl${record ? ' · '+champ.abbr+' went '+[record.w,record.l,...(record.t?[record.t]:[])].join('–')+' in the regular season' : ''}</summary>
        ${playoffs.map(g => fixture(g,n)).join('')}</details>
        ${shootout ? `<details><summary>Highest-scoring regular-season game · ${points(shootout)} points</summary>${fixture(shootout,n)}</details>` : ''}`;
    } else {
      const regular = s.games.filter(g => !g.playoff);
      const count = played.filter(g => !g.playoff).length;
      title = n===5 && ids.length===24 ? 'The first two-conference season' : current ? 'The season so far' : 'Season archive';
      copy = n===5 && ids.length===24 ? 'Twelve expansion clubs doubled the field. Each conference has a West, Central and East division of four clubs. The OFC and RFC champions will meet in the IFL Bowl.' : 'The league recorded '+played.length+' completed games this season.';
      box = `<div class="tlProgress"><b>${count} / ${regular.length} regular-season games</b> · ${current ? NET.state.settings?.paused ? 'Paused' : s.playoffs ? 'Playoffs' : 'In progress' : 'Archived'}</div>`;
      box += (playoffs.length ? playoffs : played.slice(-3)).map(g => fixture(g,n)).join('');
    }
    const entrants = added.length ? `<details ${added.length===4?'open':''}><summary>${added.length} expansion clubs</summary>${clubs(added)}</details>` : '';
    return chapter(key,`Season ${n} &nbsp; / &nbsp; ${ids.length} clubs &nbsp; / &nbsp; ${played.length} games played`,title,copy,
      box + entrants + `<button class="tlLink" data-archive="${n}">Season ${n} standings and results →</button>`);
  }

  function split(seasons) {
    const meetings = seasons.filter(s=>s.number<=4).flatMap(s=>s.games
      .filter(g=>g.result && [g.home,g.away].includes('KYL') && [g.home,g.away].includes('ARG'))
      .map(g=>({g,n:s.number})));
    const silversWins = meetings.filter(({g})=>g.result.score[g.home==='ARG'?0:1] > g.result.score[g.home==='ARG'?1:0]).length;
    const losses = seasons.filter(s => s.number<=4).flatMap(s => s.games.filter(g =>
      g.label === 'Semifinal' && g.result && [g.home,g.away].includes('KYL') &&
      g.result.score[g.home==='KYL'?0:1] < g.result.score[g.home==='KYL'?1:0]).map(g=>fixture(g,s.number)));
    return chapter('split','Between Seasons 4 and 5','Miskauga leads the breakaway',
      'The Boulders believed the IFC gave its perennial contenders too much influence. Parikia, Laiyford, Montford, Bradyville and Newtown joined Miskauga in calling for a conference of their own.',
      `<div class="tlSides">${['MIS','PAR','LAI','MON','BRV','NWT'].map(id=>mark(id,46)).join('')}</div>
      <h3>Kyleton becomes the seventh</h3>
      <p>The Polar Bears had the second-best point differential across the first four seasons, including the playoffs. They never reached the Bowl. The players still carried the sting of losing to the Silvers, and they sided with the six.</p>
      ${losses.length ? '<details><summary>Kyleton’s semifinal defeats</summary>'+losses.join('')+'</details>' : ''}
      ${meetings.length ? `<details><summary>Silvers vs. Polar Bears · Argiroupolis won ${silversWins} of ${meetings.length} meetings</summary>
      ${meetings.map(({g,n})=>fixture(g,n)).join('')}</details>` : ''}
      <div class="tlConfs">${['OFC','RFC'].map(code=>`<div>${LeagueView.mark(code,60)}<strong>${code==='OFC'?'Original':'Renegade'} Football Conference</strong>
        <p>${code==='OFC'?'The IFC took a new name. Five clubs stayed.':'Seven clubs left the IFC to form the RFC.'}</p>
        ${clubs(IFL.PRE_SPLIT.filter(id=>team(id).conference===code))}</div>`).join('')}</div>`);
  }

  let serial = 0;
  async function render() {
    const request = ++serial;
    if (!NET.online) { root.innerHTML = offlineNote(); return; }
    if (!NET.history) {
      if (!root.querySelector('article')) root.innerHTML = '<p role="status">Loading league archives…</p>';
      try {
        const response = await fetch('/api/history',{cache:'no-store'});
        if (!response.ok) throw Error();
        const data = await response.json();
        if (request !== serial) return;
        NET.history = data.history;
      } catch {
        if (request === serial) root.innerHTML = '<p>Could not load the timeline. <button data-retry>Try again</button></p>';
        return;
      }
    }
    const now = NET.state.season;
    const seasons = NET.history.filter(s=>s.number!==now?.number).sort((a,b)=>a.number-b.number);
    if (now) seasons.push(now);
    const chapters = [['origin','Founding',chapter('origin','January 29, 2025','The league begins in Fernopolis',
      'The Fernopolis Boulders founded the International Football League. They later moved to Miskauga, where the club would lead the push to reshape the league it had started.',
      `<h3>The original eight</h3><p>All eight clubs played in the International Football Conference (IFC). These are the founding franchises under their current names.</p>${clubs(IFL.ORIGINAL_TEAMS)}`)]];
    seasons.forEach((s,i)=>{
      if (s.number===5 && s.teams?.length===24) chapters.push(['split','The split',split(seasons)]);
      chapters.push(['s'+s.number,'Season '+s.number,season(s,seasons[i-1],s===now)]);
    });
    const open = Array.from(root.querySelectorAll('details'),d=>d.open);
    root.innerHTML = `<header class="tlHero">
      <div><small>International Football League &nbsp; / &nbsp; Est. 2025</small>
      <h1>IFL Timeline</h1><p>Eight founding clubs. One breakaway. Two conferences.</p></div>
      <img src="IFL.svg" alt=""></header>
      <div class="tlLayout"><nav aria-label="Timeline chapters"><small>Chapters</small>
      ${chapters.map(([key,label])=>`<button data-jump="${key}">${label}</button>`).join('')}</nav>
      <div class="tlStory">${chapters.map(c=>c[2]).join('')}</div></div>`;
    root.querySelectorAll('details').forEach((d,i)=>{ if (i<open.length) d.open=open[i]; });
    highlight();
  }
  function highlight() {
    if (!root.classList.contains('on')) return;
    const sections = Array.from(root.querySelectorAll('article'));
    const active = sections.filter(a=>a.getBoundingClientRect().top<=200).pop() || sections[0];
    root.querySelectorAll('[data-jump]').forEach(b=>{
      if ('tl-'+b.dataset.jump===active?.id) b.setAttribute('aria-current','location');
      else b.removeAttribute('aria-current');
    });
  }
  window.addEventListener('scroll',highlight,{passive:true});
  root.addEventListener('click',event=>{
    const b = event.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (d.jump) {
      const target = document.getElementById('tl-'+d.jump);
      target.focus({preventScroll:true});
      target.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
    } else if (d.game) replay(+d.season,d.game);
    else if (d.archive) archive(+d.archive);
    else if ('retry' in d) render();
  });
  return render;
}
