/* Season-aware presentation shared by the home, teams and season screens. */
const LeagueView = (() => {
  const names = {OFC:'Original Football Conference', RFC:'Renegade Football Conference'};
  // Only conference playoff IDs carry a conference. Legacy games and the Bowl stay neutral.
  const gameCode = gid => /^P-(OFC|RFC)-(?:SF[12]|CC)$/.exec(gid)?.[1] || '';
  const logoSrc = code => IFL.conferences.includes(code) ? 'conferences/' + code + '.svg' : '';
  function mark(code, size = 22) {
    const src = logoSrc(code);
    return src ? `<img class="confMark" src="${src}" width="${size}" height="${size}" alt="" title="${names[code]}">` : '';
  }
  function filters(root, options, selected, change) {
    root.replaceChildren(...options.map(value => {
      const button = document.createElement('button');
      if (logoSrc(value)) {
        button.className = value;
        button.innerHTML = mark(value,20);
      }
      button.append(value);
      button.setAttribute('aria-pressed', value === selected);
      button.onclick = () => change(value);
      return button;
    }));
  }
  function conference(code, crest) {
    const divisions = IFL.DIVISIONS.filter(d => d.conference === code);
    const teams = divisions.flatMap(d => d.teams.map(id => IFL.getTeam(id)));
    const open = teams.filter(t => t.placeholder).length;
    const groups = divisions.map(d => {
      const region = d.name.split(' ').pop();
      const clubs = d.teams.map(id => {
        const t = IFL.getTeam(id);
        return `<button data-club="${id}" title="${t.full}" aria-label="${t.full}" class="${t.placeholder ? 'vacancy' : ''}">
          ${t.placeholder ? '<i>+</i>Open' : crest(t,30)+'<span>'+t.abbr+'</span>'}</button>`;
      }).join('');
      return `<section class="region"><h3>${region}</h3>${clubs}</section>`;
    }).join('');
    return `<section class="conference ${code}">
      <h2><button class="identity" data-standings="${code}" aria-label="View ${names[code]} standings">
        ${mark(code,52)}<span class="confName">${names[code]}
        <small>${teams.length-open} clubs · ${open ? open + (open===1?' open spot':' open spots') : divisions.length + ' divisions'}</small></span>
        <svg class="confArrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 12h16m-7-7 7 7-7 7"/></svg>
      </button></h2>
      <div class="regions">${groups}</div></section>`;
  }
  function masthead(season,settings) {
    const split = season.teams.length === 24;
    const phase = season.champion ? 'Season complete' : settings.paused ? 'Schedule paused' :
      season.playoffs ? 'Playoffs' : 'Regular season';
    const title = split ? 'League home' : 'International Football Conference';
    return `<header class="seasonHead"><div><small>International Football League &nbsp; / &nbsp; Season ${season.number}</small>
      <h1>${title}</h1></div>
      <div class="seasonActions">
        ${season.number >= 4 ? '<button id="watchFilm" aria-haspopup="dialog">Watch The Split</button>' : ''}
        <div class="phase">${phase}</div>
      </div></header>`;
  }
  function alignment(season,crest) {
    return season.teams.length === 24 ? '<div class="conferenceGrid">'+IFL.conferences.map(c => conference(c,crest)).join('')+'</div>' : '';
  }
  return { masthead, alignment, filters, mark, logoSrc, gameCode };
})();
