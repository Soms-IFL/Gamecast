'use strict';
function createMapView({ $, T, SVGNS, setA, sw, esc }) {
  let mapSel = null;
  function renderMap() {
    const mapped = T.filter(IFL.located);
    const pending = T.filter(t=>!t.placeholder && !IFL.located(t)).map(t=>t.city);
    $('#mapCoverage').textContent = pending.length
      ? 'Awaiting coordinates for ' + new Intl.ListFormat('en').format(pending) + '.' : '';
    const svg = $('#map'); svg.innerHTML = '';
    const xs = mapped.map(t => t.x), zs = mapped.map(t => t.z);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
    const pad = 80, W = 1000, H = 560;
    // Compress the empty stretch west of Bordenville only while it is unoccupied.
    const gap = maxX >= 46000 && !xs.some(x => x > 4000 && x < 46000);
    const project = x => gap && x >= 46000 ? x - 40000 : x;
    const sc = Math.min((W - pad * 2) / (project(maxX) - minX), (H - pad * 2) / (maxZ - minZ));
    const ox = (W - (project(maxX) - minX) * sc) / 2, oz = (H - (maxZ - minZ) * sc) / 2;
    const Pt = t => [ox + (project(t.x) - minX) * sc, oz + (t.z - minZ) * sc];
    const ns = (tag, a, par) => { const e = document.createElementNS(SVGNS, tag); for (const k in a) setA(e, k, a[k]); (par || svg).appendChild(e); return e; };
    const g = ns('g', { stroke: 'var(--border)', 'stroke-width': 1 });
    for (let x = Math.ceil(minX / 2000) * 2000 - 4000; x <= maxX + 4000; x += 2000) {
      if (gap && x > 4000 && x < 46000) continue;
      const px = ox + (project(x) - minX) * sc;
      if (px <= 0 || px >= W) continue;
      ns('line', { x1:px, y1:0, x2:px, y2:H }, g);
      if (px < 27 || px > W - 27) continue;
      const shift = gap && x === 4000 ? -12 : gap && x === 46000 ? 12 : 0;
      const tx = ns('text', { x:px+shift, y:H-8, 'text-anchor':'middle', fill:'var(--muted)', 'font-size':10, stroke:'none' }, g);
      tx.textContent = 'X ' + x;
    }
    for (let z = Math.ceil(minZ / 2000) * 2000 - 4000; z <= maxZ + 4000; z += 2000) { const pz = oz + (z - minZ) * sc; if (pz > 0 && pz < H) { ns('line', { x1: 0, y1: pz, x2: W, y2: pz }, g); const tz = ns('text', { x: 6, y: pz - 4, fill: 'var(--muted)', 'font-size': 11, stroke: 'none' }, g); tz.textContent = 'Z ' + z; } }
    const nt = ns('text', { x: W - 30, y: 34, fill: 'var(--muted)', 'font-size': 14, 'font-weight': 700, 'text-anchor': 'middle' }); nt.textContent = 'N ↑';
    const selected = mapped.find(t => t.id === mapSel);
    if (selected) {
      const [x1, y1] = Pt(selected);
      for (const t of mapped) {
        if (t === selected) continue;
        const [x2, y2] = Pt(t);
        ns('line', { x1, y1, x2, y2, stroke: 'var(--accent)', 'stroke-width': 1.5, 'stroke-dasharray': '5 5', opacity: .45 });
      }
    }
    if (gap) {
      const x = ox + (5000 - minX) * sc;
      ns('rect', { x:x-15, y:0, width:30, height:H, fill:'var(--surface-2)' });
      for (const edge of [x-15,x+15]) ns('line', { x1:edge, x2:edge, y1:0, y2:H, stroke:'var(--muted)', 'stroke-dasharray':'4 5' });
      const label = ns('text', { transform:`translate(${x+4} ${H/2}) rotate(-90)`, 'text-anchor':'middle', fill:'var(--muted)', 'font-size':12, 'font-weight':700 });
      label.textContent = 'AXIS BREAK   //   40,000 BLOCKS OMITTED';
    }
    // Offset only the labels. Keep city centres at their actual coordinates.
    const offsets = {
      OC1:[-25,35], TRO:[25,26], RE2:[22,-12], OE2:[0,28], OE1:[0,-28], SEA:[-24,-24], ASH:[24,5], ORD:[22,-26], NSH:[-27,-17],
      NDM:[-16,26], LAI:[32,-2], NSO:[29,39], BRV:[0,-30],
      DEN:[-25,-27], GHB:[14,-59], MON:[24,4], PAR:[-14,38],
      ARG:[-24,-19], NWT:[0,-25], MIS:[0,-39]
    };
    mapped.forEach(t => {
      const [x, y] = Pt(t);
      const [dx,dy] = offsets[t.id] || [0,-22];
      const anchor = dx < 0 ? 'end' : dx > 0 ? 'start' : 'middle';
      const grp = ns('g', { style: 'cursor:pointer' });
      ns('line', { x1:x, y1:y, x2:x+dx*.87, y2:y+dy-4, stroke:'var(--muted)' }, grp);
      ns('circle', { cx:x, cy:y, r:['OC1','ARG'].includes(t.id) ? 2 : 5, fill:t.colors[0], stroke:t.colors[1], 'stroke-width':2 }, grp);
      const lb = ns('text', { x:x+dx, y:y+dy, fill: t === selected ? 'var(--accent)' : 'var(--text)', 'font-size':13, 'font-weight':700, 'text-anchor':anchor, 'paint-order':'stroke', stroke:'var(--surface-2)', 'stroke-width':4 }, grp);
      lb.textContent = t.city;
      if (selected && selected !== t) {
        const dist = ns('tspan', { x:x+dx, dy:14, 'font-size':11, fill:'var(--muted)' }, lb);
        dist.textContent = IFL.travelDist(selected,t).toLocaleString();
      }
      const ttl = ns('title', {}, grp); ttl.textContent = `${t.full}  (X ${t.x}, Z ${t.z})`;
      grp.onclick = () => { mapSel = mapSel === t.id ? null : t.id; renderMap(); };
    });
    $('#matrix').innerHTML = `<tr><th></th>${mapped.map(t => `<th>${t.abbr}</th>`).join('')}</tr>` + mapped.map(a => `<tr><td class="l">${sw(a)} ${esc(a.city)}</td>${mapped.map(b => `<td class="${mapSel && (a.id === mapSel || b.id === mapSel) && a.id !== b.id ? 'hi' : ''}">${a.id === b.id ? '—' : IFL.travelDist(a, b).toLocaleString()}</td>`).join('')}</tr>`).join('');
  }

  return renderMap;
}
