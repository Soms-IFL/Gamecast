'use strict';
// Resuming the schedule never starts a game by itself: the admin picks when the next round starts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('Resume schedules the next round at a chosen time and carries on as usual', { timeout: 60000 }, async t => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'ifl-sched-'));
  const password = require('node:crypto').randomUUID();
  const port = 32000 + Math.floor(Math.random() * 10000), url = 'http://127.0.0.1:' + port;
  const child = require('node:child_process').spawn(process.execPath, ['server.js'], {
    cwd: __dirname, env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), IFL_DATA_DIR: dir, IFL_ADMIN_PASSWORD: password, IFL_API_RATE: '0' },
    stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
  });
  const exit = require('node:events').once(child, 'exit');
  t.after(async () => { child.kill(); await exit; fs.rmSync(dir, { recursive: true, force: true }); });
  await Promise.race([exit.then(() => { throw Error('Test server stopped'); }), new Promise(resolve => {
    child.stdout.on('data', d => { if (d.toString().includes('League is live')) resolve(); });
  })]);
  const call = async (action, body = {}) => {
    const r = await fetch(url + '/api/admin/' + action, { method: 'POST', headers: { 'x-admin-key': password, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const state = async () => (await fetch(url + '/api/state')).json();
  const pending = async () => (await state()).season.games.filter(g => !g.result);
  const hhmm = ms => { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };

  await t.test('pausing clears the air times', async () => {
    assert.equal((await call('pause', { paused: true })).status, 200);
    assert.ok((await pending()).every(g => g.airStart == null));
  });

  await t.test('resuming with no time picked waits for the next daily start instead of airing right away', async () => {
    const before = Date.now();
    const r = await call('pause', { paused: false });
    assert.equal(r.status, 200);
    const st = await state(), first = st.season.games.find(g => !g.result);
    assert.equal(st.settings.paused, false);
    assert.ok(first.airStart >= before + 60000, 'must not start within the next minute');
    assert.equal(hhmm(first.airStart), st.settings.dailyStart);
  });

  await t.test('a chosen start time is used, same-day games follow it and later days keep the daily start', async () => {
    await call('pause', { paused: true });
    const at = Date.now() + 3 * 3600000 + 17 * 60000; // deliberately not on the daily slot
    const r = await call('resume', { startAt: at });
    assert.equal(r.status, 200);
    const gap = (await state()).settings.gapMin * 60000;
    const games = await pending();
    assert.equal(games[0].airStart, at);
    // the next game of that day follows after the usual gap (later only if the first one runs longer than that)
    assert.equal(games[1].airStart, Math.max(at + gap, at + games[0].dur + 60000));
    const days = new Set(games.map(g => new Date(g.airStart).toDateString()));
    assert.ok(days.size > 1, 'the season spans more than one day');
    const later = games.find(g => new Date(g.airStart).toDateString() !== new Date(at).toDateString());
    assert.equal(hhmm(later.airStart), (await state()).settings.dailyStart, 'later days start at the daily start time');
  });

  await t.test('the chosen start survives other schedule changes', async () => {
    const first = (await pending())[0].airStart;
    assert.equal((await call('settings', { gapMin: 12 })).status, 200);
    assert.equal((await pending())[0].airStart, first);
    const [g0, g1] = await pending();
    assert.equal(g1.airStart, Math.max(first + 12 * 60000, first + g0.dur + 60000), 'the new gap applies');
    await call('settings', { gapMin: 10 });
  });

  await t.test('"right now" is allowed, bad times are refused', async () => {
    const bad = [{ startAt: 5 }, { startAt: 'abc' }, { startAt: Date.now() + 200 * 86400000 }];
    for (const b of bad) assert.equal((await call('resume', b)).status, 400, JSON.stringify(b));
    await call('pause', { paused: true });
    const r = await call('resume', { startAt: Date.now() });
    assert.equal(r.status, 200);
    assert.ok(Math.abs((await pending())[0].airStart - Date.now()) < 5000);
  });

  await t.test('it needs the admin password', async () => {
    const r = await fetch(url + '/api/admin/resume', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 401);
  });
});
