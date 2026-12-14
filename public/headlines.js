'use strict';
// Keep the carousel outside the 15-second home scoreboard refresh.
function createHeadlineBanner(root, { crest, esc, divOfTeam, openClub, replay }) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let stories = [], key = '', index = 0, paused = reduced.matches, timer;
  function schedule() {
    clearTimeout(timer);
    timer = null;
    if (!paused && stories.length > 1 && !document.hidden && root.closest('.view.on')) {
      timer = setTimeout(() => {
        if (root.querySelector('.storyCopy :focus, .storyCopy a:hover, .storyCopy button:hover') || !root.closest('.view.on')) schedule();
        else show(index + 1);
      }, 9000);
    }
  }
  function show(next) {
    index = (next + stories.length) % stories.length;
    root.querySelectorAll('article').forEach((el,i) => {
      el.classList.toggle('showStory',i===index);
      el.inert = i!==index;
    });
    const controls = root.querySelector('.storyNav');
    if (controls) {
      controls.querySelector('output').textContent = (index+1)+' / '+stories.length;
      const button = controls.querySelector('[data-action="pause"]');
      button.textContent = paused ? '▶' : 'Ⅱ';
      button.title = paused ? 'Play headlines' : 'Pause headlines';
      button.setAttribute('aria-label', button.title);
    }
    schedule();
  }
  root.onclick = e => {
    const button = e.target.closest('button');
    if (!button) return;
    const action = button.dataset.action;
    if (action === 'pause') {
      paused = !paused;
      show(index);
    } else if (action === 'next' || action === 'prev') show(index + (action==='next'?1:-1));
    else if (action === 'replay') replay(stories[index].gid);
    else if (action === 'team') openClub(stories[index].team.id);
  };
  document.addEventListener('visibilitychange',schedule);
  reduced.addEventListener('change', () => {
    if (reduced.matches && stories.length) { paused = true; show(index); }
  });
  return items => {
    const current = JSON.stringify(items.map(x=>[x.team.id,x.gid,x.h,x.sub,x.tag]));
    if (current === key) {
      if (!timer) schedule();
      return;
    }
    key = current;
    stories = items;
    clearTimeout(timer);
    if (!items.length) { root.replaceChildren(); return; }
    root.innerHTML = items.map(({team:t,h,sub,tag,gid},i) => {
      const div = divOfTeam(t.id);
      return `<article class="polarStory" aria-label="${i+1} of ${items.length}" style="--storyColor:${t.colors[0]};--storyTrim:${t.colors[1]}">
        <div class="storyCopy">
          <small>${LeagueView.mark(div?.conference,26)} ${esc(div?.name || t.city)} &nbsp; / &nbsp; ${esc(tag || 'News')}</small>
          <h2>${esc(h)}</h2>
          ${sub ? '<p>'+esc(sub)+'</p>' : ''}
          <button data-action="team">Meet the ${esc(t.name)} <span aria-hidden="true">→</span></button>
          ${gid ? '<button class="storyReplay" data-action="replay">▶ Replay game</button>' : '<a class="storyTimeline" href="#/timeline">Explore the timeline →</a>'}
        </div>
        <div class="polarArt" aria-hidden="true"><strong>${t.abbr}</strong>${crest(t,182)}</div>
      </article>`;
    }).join('') + (items.length > 1 ? `<div class="storyNav">
      <button data-action="prev" aria-label="Previous headline">‹</button>
      <output aria-live="off"></output>
      <button data-action="next" aria-label="Next headline">›</button>
      <button data-action="pause"></button></div>` : '');
    show(0);
  };
}
