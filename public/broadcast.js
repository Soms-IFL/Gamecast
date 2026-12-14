// Graphics run only on fresh plays. The game clock and replay timeline own timing.
const Broadcast = (() => {
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const ball = '<g class="flight"><path fill="#a74422" stroke="#fff" stroke-width="2.6" d="M29 52Q28 24 61 20Q62 49 29 52Z"/><path d="M38 43l14-14m-12 8 4 4m0-8 4 4m0-8 4 4" stroke="white" stroke-width="2" fill="none"/></g>';
  const plays = {
    kick: '<path class="uprights" d="M17 7v45h56V7M45 52v26" fill="none" stroke="#ffda59" stroke-width="5" stroke-linecap="round"/>'+ball,
    return: '<path class="reversal" fill="none" stroke="#ffda59" stroke-width="6" stroke-linejoin="round" d="M12 17h45a21 21 0 0 1 0 42H10m18-17L10 59l18 17"/>'+ball,
    score: '<path class="rush" fill="none" stroke="#ffda59" stroke-width="5" d="M4 28h23M1 42h20M12 56h17M76 11v59"/>'+ball,
    time: '<circle cx="45" cy="40" r="31" fill="none" stroke="white" stroke-width="4"/><path class="hand" stroke="#ffda59" stroke-width="5" d="M45 40V15"/>'
  };
  function graphic(ev) {
    const kind = ev.banner === 'FIELD GOAL' ? 'kick' : ev.banner === 'OVERTIME' ? 'time' :
      /PICK SIX|INTERCEPTED|FUMBLE|RETURN|BLOCK|DOWNS|RECOVERED|MUFFED/.test(ev.banner) ? 'return' : 'score';
    const delta = ev.scoring == null ? 0 : ev.post.score[ev.scoring] - ev.pre.score[ev.scoring];
    const label = delta > 0 ? '+'+delta+' PTS' : kind === 'time' ? 'EXTRA PERIOD' : 'CHANGE OF POSSESSION';
    return `<div class="playArt ${kind}" aria-hidden="true"><svg viewBox="0 0 90 82">${plays[kind]}</svg></div>
      <div class="playLabel">${label}</div>`;
  }
  function score(ev) {
    if (reduced() || ev.scoring == null) return;
    const node = document.querySelector(ev.scoring === 0 ? '#tmHome .score' : '#tmAway .score');
    if (!node || !node.animate) return;
    node.animate([
      {transform:'translateY(25%)',opacity:.25},
      {transform:'translateY(-5%) scale(1.22)',color:'#ffdc73',opacity:1,offset:.36},
      {transform:'none',opacity:1}
    ],{duration:680,easing:'ease-out'});
  }
  function sparks(count) {
    if (reduced()) return '';
    return '<span class="sparks" aria-hidden="true">'+Array.from({length:count},(_,i) =>
      `<i style="left:${(i*41)%100}%;--delay:${i%7*47}ms;--wind:${i%2?1:-1};--fall:${960+i%6*104}ms"></i>`).join('')+'</span>';
  }
  return { graphic, score, sparks };
})();
