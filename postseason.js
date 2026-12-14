'use strict';

// Return only the next uncreated round. Existing games survive restarts.
module.exports = function nextRound({ playoffs, games, number }) {
  const seeds = playoffs.seeds;
  const split = seeds.length === 8;
  const groups = split ? ['OFC', 'RFC'] : [''];
  const byId = new Map(games.map(g => [g.gid, g]));
  const winner = id => {
    const g = byId.get(id);
    return g?.result && (g.result.score[0] > g.result.score[1] ? g.home : g.away);
  };
  const pair = (gid, label, home, away) => ({ gid, label, home, away });
  const first = groups.flatMap((c,i) => {
    const [a,b,d,e] = seeds.slice(4*i);
    const prefix = c ? 'P-' + c + '-' : 'P-';
    const label = c ? c + ' Semifinal' : 'Semifinal';
    return [pair(prefix+'SF1',label,a,e), pair(prefix+'SF2',label,b,d)];
  });
  const missing = first.filter(g => !byId.has(g.gid));
  if (missing.length) return missing;
  if (!first.every(g => winner(g.gid))) return [];
  let finalists = first.map(g => winner(g.gid));
  if (split) {
    const titles = groups.map((c,i) => {
      const [a,b] = finalists.slice(i*2,i*2+2).sort((a,b) => seeds.indexOf(a)-seeds.indexOf(b));
      return pair('P-'+c+'-CC', c+' Championship', a,b);
    });
    const pending = titles.filter(g => !byId.has(g.gid));
    if (pending.length) return pending;
    finalists = titles.map(g => winner(g.gid));
    if (!finalists.every(Boolean)) return [];
    if (number % 2 === 0) finalists.reverse();
  } else finalists.sort((a,b) => seeds.indexOf(a)-seeds.indexOf(b));
  return byId.has('P-F') ? [] : [pair('P-F','IFL Bowl',...finalists)];
};
