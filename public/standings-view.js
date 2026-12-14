'use strict';
function createStandingsView({ crest, sw, esc, teamById, serverNow, fmtWhen, TROPHY }) {
  function standingsTable(rows, cutoff, seedOf, showDiv, clin) {
    return `<tr><th>#</th><th style="text-align:left">Team</th><th>W</th><th>L</th><th>T</th><th>PCT</th>${showDiv ? '<th>DIV</th>' : ''}<th>PF</th><th>PA</th><th>DIFF</th><th class="o">HOME</th><th class="o">AWAY</th><th class="o">STRK</th></tr>` +
      rows.map((r, i) => {
        const t = teamById(r.id), d = r.pf - r.pa, sd = seedOf ? seedOf[r.id] : null;
        return `<tr style="${cutoff && i === cutoff - 1 ? 'border-bottom:2px solid var(--text)' : ''}"><td>${i + 1}</td><td class="l"><span class="tcell">${crest(t, 24)} ${esc(t.full)}${clin && clin[r.id] ? `<span class="clin ${clin[r.id]}">${clin[r.id] === 'e' ? '-e' : '-' + clin[r.id]}</span>` : ''}${sd ? `<span class="seedb" title="Playoff seed">${sd}</span>` : ''}</span></td><td>${r.w}</td><td>${r.l}</td><td>${r.t}</td><td>${r.pct.toFixed(3).replace(/^0/, '')}</td>${showDiv ? `<td>${r.dw}-${r.dl}${r.dt ? '-' + r.dt : ''}</td>` : ''}<td>${r.pf}</td><td>${r.pa}</td><td style="color:${d > 0 ? 'var(--good)' : d < 0 ? 'var(--bad)' : 'inherit'}">${d > 0 ? '+' : ''}${d}</td><td class="o">${r.hw}-${r.hl}</td><td class="o">${r.aw}-${r.al}</td><td class="o">${r.strk}</td></tr>`;
      }).join('');
  }
  // Division tables + playoff picture. seeds: the final seeds ({id, seed, how}) once set, otherwise the current projection is shown.
  function standingsHTML(games, divisional, seeds, filter = 'All') {
    const reg = games.filter(g => !g.playoff);
    if (!divisional) return `<div class="tblscroll"><table class="t">${standingsTable(IFL.standings(reg), IFL.divisionStandings(reg).length === 6 ? 0 : 4)}</table></div>`;
    const projected = seeds || (reg.some(g => g.result) ? IFL.playoffSeeds(reg) : null);
    const pic = projected?.filter(x => filter === 'All' || x.conference === filter);
    const seedOf = {}; if (pic) pic.forEach(x => seedOf[x.id] = x.seed);
    const clin = seeds ? null : clinchMarks(reg);
    let h = IFL.divisionStandings(reg).filter(d => filter === 'All' || d.conference === filter).map(d => `<div class="sect ${d.conference || ''}">${LeagueView.mark(d.conference,25)}${d.name}</div><div class="tblscroll"><table class="t">${standingsTable(d.rows, 0, seedOf, true, clin)}</table></div>`).join('');
    if (clin && Object.keys(clin).length) h += '<div class="legend">z = clinched top seed · y = clinched division · x = clinched playoff spot · e = eliminated</div>';
    if (pic?.length) {
      h += `<div class="sect">${seeds ? 'Playoff seeds' : 'Playoff picture (if the season ended today)'}</div>`;
      for (const code of new Set(pic.map(x => x.conference))) {
        if (code) h += `<div class="seedHeading ${code}">${LeagueView.mark(code)}${code}</div>`;
        const rows = pic.filter(x => x.conference === code).map(x => {
          const t = teamById(x.id);
          return `<span class="s">${x.seed}</span><span>${sw(t)} ${esc(t.full)}</span><span class="muted">${x.how}</span>`;
        });
        h += `<div class="pic">${rows.join('')}</div>`;
      }
    }
    return h;
  }
  // Conservative clinch / elimination marks (leave tied records undecided).
  function clinchMarks(reg) {
    if (!reg.some(g => g.result) || reg.every(g => g.result)) return null;
    const st = IFL.standings(reg), left = {};
    for (const g of reg) if (!g.result) { left[g.home] = (left[g.home] || 0) + 1; left[g.away] = (left[g.away] || 0) + 1; }
    const wins = r => r.w + r.t / 2;
    const maxW = r => wins(r) + (left[r.id] || 0);
    const wildCards = Math.max(0, IFL.PLAYOFF_TEAMS - Math.min(3, IFL.divisionStandings(reg).length));
    const out = {};
    for (const r of st) {
      const others = st.filter(o => o.id !== r.id && (st.length !== 24 || teamById(o.id).conference === teamById(r.id).conference));
      const rivals = others.filter(o => o.div === r.div);
      const threat = others.filter(o => maxW(o) >= wins(r)).length;
      if (!others.some(o => maxW(o) >= wins(r))) out[r.id] = 'z';
      else if (!rivals.some(o => maxW(o) >= wins(r))) out[r.id] = 'y';
      else if (threat <= wildCards) out[r.id] = 'x';
      else {
        const above = others.filter(o => wins(o) > maxW(r));
        if (rivals.some(o => wins(o) > maxW(r)) && above.length >= IFL.PLAYOFF_TEAMS) out[r.id] = 'e';
      }
    }
    return out;
  }

  function bracketHTML(S) {
    if (!S || !S.playoffs) return '';
    const g3 = S.games.filter(g => g.playoff), seed = id => { const x = (S.playoffs.info || []).find(i => i.id === id); return x ? x.seed : ''; };
    const n = serverNow();
    const cell = (g, lab) => {
      if (!g) return `<div class="m"><span class="lab">${lab}</span><span class="l">TBD</span><span></span></div>`;
      const aired = g.result && g.airStart + g.dur <= n, A = teamById(g.away), H = teamById(g.home);
      const line = (t, sc, w) => `<span class="${aired ? (w ? 'w' : 'l') : 'w'}">(${seed(t.id)}) ${t.abbr}</span><span class="${aired ? (w ? 'w' : 'l') : 'w'}">${aired ? sc : ''}</span>`;
      return `<div class="m"><span class="lab">${lab}</span>${line(A, aired && g.result.score[1], aired && g.result.score[1] > g.result.score[0])}${line(H, aired && g.result.score[0], aired && g.result.score[0] > g.result.score[1])}</div>`;
    };
    if (S.playoffs.seeds.length === 8) {
      const round = g3.at(-1)?.gid.split('-').at(-1);
      const current = g3.filter(g => g.gid.split('-').at(-1)[0] === round[0]);
      return `<div class="bracket split">${current.map(g => cell(g, g.label)).join('')}</div>`;
    }
    return `<div class="bracket">${cell(g3.find(g => g.gid === 'P-SF1'), 'Semifinal')}${cell(g3.find(g => g.gid === 'P-SF2'), 'Semifinal')}${cell(g3.find(g => g.gid === 'P-F'), 'IFL Bowl')}</div>`;
  }

  function bracketBig(S) {
    const g3 = S.games.filter(g => g.playoff), info = S.playoffs.info || [], n = serverNow();
    const seed = id => { const x = info.find(i => i.id === id); return x ? x.seed : ''; };
    const m = (g, lab, ids) => {
      const aired = g && g.result && g.airStart + g.dur <= n;
      const teams = g ? [g.away, g.home] : ids;
      const rows = teams.map((id, k) => {
        if (!id) return `<div class="br-t muted">TBD</div>`;
        const t = teamById(id), sc = aired ? g.result.score[k === 0 ? 1 : 0] : '', w = aired && sc > g.result.score[k === 0 ? 0 : 1];
        return `<div class="br-t${aired && !w ? ' l' : ''}"><span class="sd">${seed(id)}</span>${crest(t, 22)}<span class="nm">${esc(t.name)}</span><b>${sc}</b></div>`;
      }).join('');
      const on = g && g.airStart != null && g.airStart <= n && n < g.airStart + g.dur;
      return `<div class="br-m"><div class="br-l">${lab}${on ? ' · <span style="color:var(--live)">LIVE</span>' : g && g.airStart && !aired ? ' · ' + fmtWhen(g.airStart) : ''}</div>${rows}</div>`;
    };
    const s = info.map(x => x.id);
    const champion = S.champion ? `<div class="br-ch">${TROPHY}<b>${esc(teamById(S.champion).full)}</b><span>Champions</span></div>` : '';
    if (s.length === 8) {
      const match = (id,label) => m(g3.find(g => g.gid === id),label,[null,null]);
      const sides = IFL.conferences.map(c => `<section class="tree ${c}">
        <strong>${LeagueView.mark(c,36)}${c} playoffs</strong>${match('P-'+c+'-SF1','Semifinal · 1 vs 4')}
        ${match('P-'+c+'-SF2','Semifinal · 2 vs 3')}${match('P-'+c+'-CC',c+' Championship')}</section>`);
      return `<div class="trees">${sides.join('')}</div><div class="titleGame">${match('P-F','IFL Bowl')}${champion}</div>`;
    }
    const sf1 = g3.find(g => g.gid === 'P-SF1'), sf2 = g3.find(g => g.gid === 'P-SF2'), fin = g3.find(g => g.gid === 'P-F');
    return `<div class="bracketbig"><div class="br-col">${m(sf1, 'Semifinal · 1 vs 4', [s[3], s[0]])}${m(sf2, 'Semifinal · 2 vs 3', [s[2], s[1]])}</div><div class="br-col fin">${m(fin, 'IFL Bowl', [null, null])}${champion}</div></div>`;
  }

  return { standingsHTML, clinchMarks, bracketHTML, bracketBig };
}
