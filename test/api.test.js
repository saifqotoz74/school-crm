'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../lib/app');
const { createSqlite } = require('../lib/db-sqlite');

async function setup() {
  const app = createApp(createSqlite(':memory:'), { secret: 'test-secret-test-secret', setupKey: 'key-123' });
  const call = async (method, path, body, token, query) => {
    const r = await app.handle({ method, path, body, query: query || {}, headers: token ? { authorization: 'Bearer ' + token } : {} });
    return { status: r.status, body: r.json, text: r.text, headers: r.headers };
  };
  const admin = (await call('POST', '/api/setup', { name: 'Admin', username: 'admin', password: 'admin-pass-1', setup_key: 'key-123' })).body.token;
  const mk = async (username, role) => {
    const r = await call('POST', '/api/users', { username, name: username, role, password: 'password-' + username }, admin);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return { id: r.body.id, token: (await call('POST', '/api/login', { username, password: 'password-' + username })).body.token };
  };
  return { call, admin, s: await mk('mona', 'staff'), s2: await mk('omar', 'staff'), v: await mk('viewer1', 'viewer') };
}
const day = (n) => new Date(Date.now() + n * 86400e3).toISOString().slice(0, 10);
const lead = (o) => Object.assign({ child_name: 'Nour Hany', guardian_name: 'Hany Fawzy', guardian_phone: '0100 123 4567', grade_sought: 'Grade 1', source: 'website', guardian_email: 'hany@example.com' }, o);
const mk = async (c, o, tok) => { const r = await c.call('POST', '/api/leads', lead(o), tok || c.s.token); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.id; };
const stage = (c, id, to, reason, tok) => c.call('POST', `/api/leads/${id}/stage`, { stage: to, reason }, tok || c.s.token);

test('setup needs the key; lockout; auth required', async () => {
  const app = createApp(createSqlite(':memory:'), { secret: 'test-secret-test-secret', setupKey: 'key-123' });
  const call = (m, p, b) => app.handle({ method: m, path: p, body: b, query: {}, headers: {} });
  assert.equal((await call('POST', '/api/setup', { name: 'X', username: 'evil', password: 'password-1' })).status, 403);
  assert.equal((await call('POST', '/api/setup', { name: 'X', username: 'owner', password: 'password-1', setup_key: 'key-123' })).status, 200);
  const { call: c2 } = await setup();
  assert.equal((await c2('GET', '/api/leads')).status, 401);
  for (let i = 0; i < 5; i++) assert.equal((await c2('POST', '/api/login', { username: 'admin', password: 'bad' + i })).status, 401);
  assert.equal((await c2('POST', '/api/login', { username: 'admin', password: 'admin-pass-1' })).status, 429);
});

test('leads: create, roles, validation, duplicate child+phone (case-insensitive, phone formats)', async () => {
  const c = await setup();
  await mk(c, {});
  assert.equal((await c.call('POST', '/api/leads', lead({ child_name: 'nour hany', guardian_phone: '01001234567' }), c.s.token)).status, 409);
  assert.equal((await c.call('POST', '/api/leads', lead({ child_name: 'Sibling' }), c.s.token)).status, 200, 'sibling with same phone is fine');
  assert.equal((await c.call('POST', '/api/leads', lead({ child_name: 'V' }), c.v.token)).status, 403);
  assert.equal((await c.call('POST', '/api/leads', lead({ child_name: 'B', guardian_phone: 'abc' }), c.s.token)).status, 400);
  assert.equal((await c.call('POST', '/api/leads', lead({ child_name: 'B', guardian_phone: '0100 000 0000', guardian_email: 'nope' }), c.s.token)).status, 400);
  assert.equal((await c.call('POST', '/api/leads', lead({ child_name: 'B', guardian_phone: '0100 000 0000', source: 'tv' }), c.s.token)).status, 400);
  assert.equal((await c.call('POST', '/api/leads', lead({ child_name: '', guardian_phone: '0100 000 0000' }), c.s.token)).status, 400);
  const list = (await c.call('GET', '/api/leads', null, c.v.token)).body.leads;
  assert.equal(list.length, 2); assert.equal(list[0].stage, 'inquiry'); assert.equal(list[0].owner_name, 'mona');
  assert.equal((await c.call('GET', '/api/leads/9999', null, c.v.token)).status, 404);
});

test('stage rules: enroll only after offer, close needs reason, reopen to inquiry, enrolled is final', async () => {
  const c = await setup();
  const id = await mk(c, {});
  assert.equal((await stage(c, id, 'enrolled')).status, 409, 'cannot skip the offer');
  assert.equal((await stage(c, id, 'inquiry')).status, 409, 'same stage');
  assert.equal((await stage(c, id, 'bogus')).status, 400);
  assert.equal((await stage(c, id, 'lost')).status, 400, 'reason needed');
  assert.equal((await stage(c, id, 'applied', '', c.v.token)).status, 403);
  assert.equal((await stage(c, id, 'applied')).status, 200);
  assert.equal((await stage(c, id, 'lost', 'Chose another school')).status, 200);
  assert.equal((await stage(c, id, 'applied')).status, 409, 'closed can only reopen to inquiry');
  assert.equal((await stage(c, id, 'inquiry')).status, 200);
  assert.equal((await stage(c, id, 'offered')).status, 200);
  assert.equal((await stage(c, id, 'enrolled')).status, 200);
  assert.equal((await stage(c, id, 'lost', 'x')).status, 409, 'enrolled is final');
  const d = (await c.call('GET', '/api/leads/' + id, null, c.v.token)).body;
  assert.equal(d.lead.stage, 'enrolled'); assert.equal(d.lead.next_follow_up, ''); assert.equal(d.lead.lost_reason, '');
  assert.ok(d.interactions.filter((i) => i.kind === 'stage').length >= 5);
});

test('interactions and follow-ups: due list, overdue, closed leads drop out', async () => {
  const c = await setup();
  const a = await mk(c, {}), b = await mk(c, { child_name: 'Laila', guardian_phone: '0111 222 3333' }), d = await mk(c, { child_name: 'Omar', guardian_phone: '0122 333 4444' });
  const upd = (id, n) => c.call('PATCH', '/api/leads/' + id, { next_follow_up: day(n) }, c.s.token);
  await upd(a, -2); await upd(b, 0); await upd(d, 5);
  const fu = async () => (await c.call('GET', '/api/followups', null, c.v.token, { today: day(0) })).body.followups.map((x) => x.child_name);
  assert.deepEqual(await fu(), ['Nour Hany', 'Laila']);
  const dash = (await c.call('GET', '/api/dashboard', null, c.v.token, { today: day(0) })).body;
  assert.equal(dash.due, 2); assert.equal(dash.overdue, 1);
  assert.equal((await c.call('POST', `/api/leads/${a}/interactions`, { kind: 'call', note: 'Spoke to mother', next_follow_up: day(3) }, c.s.token)).status, 200);
  assert.equal((await c.call('POST', `/api/leads/${a}/interactions`, { kind: 'fax', note: 'x' }, c.s.token)).status, 400);
  assert.equal((await c.call('POST', `/api/leads/${a}/interactions`, { kind: 'call', note: '' }, c.s.token)).status, 400);
  assert.equal((await c.call('POST', `/api/leads/${a}/interactions`, { kind: 'call', note: 'x' }, c.v.token)).status, 403);
  assert.deepEqual(await fu(), ['Laila']);
  await stage(c, b, 'lost', 'Too far');
  assert.deepEqual(await fu(), []);
});

test('tours: no double booking, status flow, books moves inquiry to tour', async () => {
  const c = await setup();
  const a = await mk(c, {}), b = await mk(c, { child_name: 'Laila', guardian_phone: '0111 222 3333' });
  const at = day(2) + 'T10:00';
  const t1 = await c.call('POST', `/api/leads/${a}/tours`, { tour_at: at }, c.s.token);
  assert.equal(t1.status, 200);
  assert.equal((await c.call('POST', `/api/leads/${b}/tours`, { tour_at: at }, c.s.token)).status, 409, 'slot taken');
  assert.equal((await c.call('POST', `/api/leads/${b}/tours`, { tour_at: 'tomorrow' }, c.s.token)).status, 400);
  assert.equal((await c.call('POST', `/api/leads/${b}/tours`, { tour_at: day(2) + 'T25:00' }, c.s.token)).status, 400);
  assert.equal((await c.call('POST', `/api/leads/${b}/tours`, { tour_at: day(2) + 'T11:00' }, c.v.token)).status, 403);
  assert.equal((await c.call('GET', '/api/leads/' + a, null, c.v.token)).body.lead.stage, 'tour');
  assert.equal((await c.call('POST', `/api/tours/${t1.body.id}/status`, { status: 'cancelled' }, c.s.token)).status, 200);
  assert.equal((await c.call('POST', `/api/tours/${t1.body.id}/status`, { status: 'done' }, c.s.token)).status, 409, 'already cancelled');
  assert.equal((await c.call('POST', `/api/leads/${b}/tours`, { tour_at: at }, c.s.token)).status, 200, 'freed slot can be rebooked');
  const up = (await c.call('GET', '/api/tours', null, c.v.token, { from: day(0) })).body.tours;
  assert.equal(up.length, 1); assert.equal(up[0].child_name, 'Laila');
  await stage(c, a, 'lost', 'Moved abroad');
  assert.equal((await c.call('POST', `/api/leads/${a}/tours`, { tour_at: day(4) + 'T09:00' }, c.s.token)).status, 409, 'closed lead');
});

test('owner assignment, filters, funnel and conversion', async () => {
  const c = await setup();
  const own = (await c.call('GET', '/api/owners', null, c.v.token)).body.owners.map((o) => o.name).sort();
  assert.deepEqual(own, ['admin', 'mona', 'omar'].map((x) => x === 'admin' ? 'Admin' : x).sort());
  assert.equal((await c.call('POST', '/api/leads', lead({ owner_id: c.v.id }), c.s.token)).status, 400, 'viewer cannot own');
  const a = await mk(c, {}, c.s.token), b = await mk(c, { child_name: 'Laila', guardian_phone: '0111 222 3333', owner_id: c.s2.id, source: 'referral' });
  const e = await mk(c, { child_name: 'Omar', guardian_phone: '0122 333 4444' });
  await stage(c, a, 'offered'); await stage(c, a, 'enrolled'); await stage(c, e, 'lost', 'Fees');
  const q = async (query) => (await c.call('GET', '/api/leads', null, c.v.token, query)).body.leads.map((x) => x.child_name);
  assert.deepEqual(await q({ owner_id: String(c.s2.id) }), ['Laila']);
  assert.deepEqual(await q({ source: 'referral' }), ['Laila']);
  assert.deepEqual(await q({ stage: 'open' }), ['Laila']);
  assert.deepEqual(await q({ q: 'oma' }), ['Omar']);
  assert.equal((await c.call('GET', '/api/leads', null, c.v.token, { stage: 'x' })).status, 400);
  const d = (await c.call('GET', '/api/dashboard', null, c.v.token, { today: day(0) })).body;
  assert.deepEqual(d.funnel, { inquiry: 1, tour: 0, applied: 0, offered: 0, enrolled: 1, lost: 1 }); assert.equal(d.conversion, 50); assert.equal(d.total, 3); assert.equal(d.open, 1);
  assert.equal(b > 0, true);
});

test('export, formula guard and audit', async () => {
  const c = await setup();
  await mk(c, { child_name: '=SUM(1)' });
  const ex = await c.call('GET', '/api/export/leads', null, c.v.token);
  assert.equal(ex.status, 200); assert.match(ex.text, /child_name/); assert.match(ex.text, /'=SUM/);
  assert.equal((await c.call('GET', '/api/export/interactions', null, c.v.token)).status, 200);
  assert.equal((await c.call('GET', '/api/export/nope', null, c.v.token)).status, 404);
  assert.equal((await c.call('GET', '/api/audit', null, c.s.token)).status, 403);
  assert.ok((await c.call('GET', '/api/audit', null, c.admin)).body.audit.some((x) => x.action === 'create' && x.entity === 'lead'));
});
