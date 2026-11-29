'use strict';
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const SCHEMA = require('./schema');
const pbkdf2 = promisify(crypto.pbkdf2);

const ITER = 120000;
const SESSION_HOURS = 12;
const ROLES = ['admin', 'staff', 'viewer'];

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);

// ---------- helpers ----------
const nowIso = () => new Date().toISOString();
function b64u(buf) { return Buffer.from(buf).toString('base64url'); }

async function hashPw(pw) {
  const salt = crypto.randomBytes(16);
  const h = await pbkdf2(pw, salt, ITER, 32, 'sha256');
  return ['pbkdf2', ITER, salt.toString('base64'), h.toString('base64')].join('$');
}
async function checkPw(pw, stored) {
  const [kind, it, salt, hash] = String(stored).split('$');
  if (kind !== 'pbkdf2') return false;
  const h = await pbkdf2(pw, Buffer.from(salt, 'base64'), Number(it), 32, 'sha256');
  const a = Buffer.from(hash, 'base64');
  return a.length === h.length && crypto.timingSafeEqual(a, h);
}
function sign(secret, payload) {
  const body = b64u(JSON.stringify(payload));
  const mac = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return body + '.' + mac;
}
function verify(secret, token) {
  if (typeof token !== 'string') return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const want = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(mac), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (!p.exp || p.exp < Date.now()) return null;
    return p;
  } catch { return null; }
}

function str(v, name, { max = 200, required = false } = {}) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw bad(name + ' must be text');
  v = v.trim();
  if (required && !v) throw bad(name + ' is required');
  if (v.length > max) throw bad(name + ' is too long');
  return v;
}
function int(v, name, { min = 0, max = 1e9, required = true } = {}) {
  if (v === undefined || v === null || v === '') { if (required) throw bad(name + ' is required'); return null; }
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(name + ' is invalid');
  return n;
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
function date(v, name, required = true) {
  if (!v && !required) return '';
  if (typeof v !== 'string' || !DATE_RE.test(v) || isNaN(Date.parse(v + 'T00:00:00Z'))) throw bad(name + ' must be YYYY-MM-DD');
  return v;
}
function addMinutes(local, minutes) {
  const d = new Date(local + ':00Z');
  d.setUTCMinutes(d.getUTCMinutes() + minutes);
  return d.toISOString().slice(0, 16);
}
function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // block spreadsheet formula injection
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function toCsv(cols, rows) {
  return '\ufeff' + [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n') + '\r\n';
}
const money = (c) => (c / 100).toFixed(2);

function need(user, roles) {
  if (!user) throw new HttpError(401, 'Sign in required');
  if (!roles.includes(user.role)) throw new HttpError(403, 'Your role cannot do this');
}

// ---------- app ----------
function createApp(db, { secret, setupKey = '' }) {
  if (!secret || secret.length < 16) throw new Error('SESSION_SECRET must be at least 16 characters');
  let ready = null;
  const init = () => (ready ||= (async () => { for (const s of SCHEMA) await db.query(s); })().catch((e) => { ready = null; throw e; }));

  async function audit(user, action, entity, entityId, detail = '') {
    try { await db.query('INSERT INTO audit(ts,user_id,action,entity,entity_id,detail) VALUES (?,?,?,?,?,?)', [nowIso(), user ? user.id : null, action, entity, entityId, detail]); } catch { /* audit must not break the request */ }
  }
  const one = async (sql, args) => (await db.query(sql, args)).rows[0] || null;

  async function authenticate(headers) {
    const h = headers.authorization || headers.Authorization || '';
    const m = /^Bearer (.+)$/.exec(h);
    if (!m) return null;
    const p = verify(secret, m[1]);
    if (!p) return null;
    const u = await one('SELECT id, username, name, role, active FROM users WHERE id = ?', [p.uid]);
    if (!u || !u.active) return null;
    return u;
  }
  const publicUser = (u) => ({ id: u.id, username: u.username, name: u.name, role: u.role, active: !!u.active });
  const sessionFor = (u) => ({ token: sign(secret, { uid: u.id, exp: Date.now() + SESSION_HOURS * 3600e3 }), user: publicUser(u) });

  function validatePassword(pw) {
    if (typeof pw !== 'string' || pw.length < 8) throw bad('Password must be at least 8 characters');
    if (pw.length > 200) throw bad('Password is too long');
  }
  function validateUsername(u) {
    u = str(u, 'username', { required: true, max: 40 }).toLowerCase();
    if (!/^[a-z0-9._-]{3,40}$/.test(u)) throw bad('Username: 3 to 40 letters, numbers, dot, dash or underscore');
    return u;
  }

  const routes = [];
  const route = (method, pattern, roles, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), roles, fn });

  // ----- public -----
  route('GET', '/health', null, async () => ({ ok: true }));
  route('GET', '/setup-status', null, async () => {
    const r = await one('SELECT COUNT(*) AS n FROM users');
    return { needs_setup: r.n === 0, needs_key: !!setupKey };
  });
  route('POST', '/setup', null, async ({ body }) => {
    if (setupKey) {
      const a = Buffer.from(String(body.setup_key || '')), b = Buffer.from(setupKey);
      if (a.length !== b.length || !require('node:crypto').timingSafeEqual(a, b)) throw new HttpError(403, 'Setup key is wrong');
    }
    const name = str(body.name, 'name', { required: true, max: 80 });
    const username = validateUsername(body.username);
    validatePassword(body.password);
    const pw = await hashPw(body.password);
    const r = await db.query(
      "INSERT INTO users(username,name,role,pw,active,created_at) SELECT ?,?,'admin',?,1,? WHERE NOT EXISTS (SELECT 1 FROM users)",
      [username, name, pw, nowIso()]);
    if (!r.changes) throw new HttpError(409, 'Setup is already done');
    const u = await one('SELECT * FROM users WHERE username = ?', [username]);
    await audit(u, 'setup', 'user', u.id);
    return sessionFor(u);
  });
  route('POST', '/login', null, async ({ body }) => {
    const username = str(body.username, 'username', { required: true, max: 40 }).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    const att = await one('SELECT * FROM login_attempts WHERE username = ?', [username]);
    if (att && att.locked_until && att.locked_until > nowIso()) throw new HttpError(429, 'Too many failed attempts. Try again in a few minutes.');
    const u = await one('SELECT * FROM users WHERE username = ?', [username]);
    // run the hash even for unknown users so timing does not reveal them
    const ok = u ? await checkPw(password, u.pw) : (await checkPw(password, 'pbkdf2$1000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='), false);
    if (!ok || !u.active) {
      const fails = (att ? att.fails : 0) + 1;
      const lock = fails >= 5 ? new Date(Date.now() + 10 * 60e3).toISOString() : '';
      await db.query('INSERT INTO login_attempts(username,fails,locked_until) VALUES (?,?,?) ON CONFLICT(username) DO UPDATE SET fails=excluded.fails, locked_until=excluded.locked_until', [username, lock ? 0 : fails, lock]);
      throw new HttpError(401, 'Wrong username or password');
    }
    await db.query('DELETE FROM login_attempts WHERE username = ?', [username]);
    await audit(u, 'login', 'user', u.id);
    return sessionFor(u);
  });

  // ----- any signed in user -----
  const ALL = ROLES;
  route('GET', '/me', ALL, async ({ user }) => publicUser(user));
  route('POST', '/password', ALL, async ({ user, body }) => {
    validatePassword(body.new_password);
    const u = await one('SELECT * FROM users WHERE id = ?', [user.id]);
    if (!(await checkPw(String(body.current_password || ''), u.pw))) throw new HttpError(403, 'Current password is wrong');
    await db.query('UPDATE users SET pw = ? WHERE id = ?', [await hashPw(body.new_password), user.id]);
    await audit(user, 'password_change', 'user', user.id);
    return { ok: true };
  });

  // ----- users (admin) -----
  route('GET', '/users', ['admin'], async () => ({ users: (await db.query('SELECT id, username, name, role, active, created_at FROM users ORDER BY name')).rows }));
  route('POST', '/users', ['admin'], async ({ user, body }) => {
    const username = validateUsername(body.username);
    const name = str(body.name, 'name', { required: true, max: 80 });
    if (!ROLES.includes(body.role)) throw bad('role is invalid');
    validatePassword(body.password);
    try {
      const r = await db.query('INSERT INTO users(username,name,role,pw,active,created_at) VALUES (?,?,?,?,1,?)', [username, name, body.role, await hashPw(body.password), nowIso()]);
      await audit(user, 'create', 'user', r.lastId, username + ' as ' + body.role);
      return { id: r.lastId };
    } catch (e) { if (e.unique) throw new HttpError(409, 'That username is taken'); throw e; }
  });
  route('PATCH', '/users/:id', ['admin'], async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const target = await one('SELECT * FROM users WHERE id = ?', [id]);
    if (!target) throw new HttpError(404, 'User not found');
    const sets = [], args = [];
    if (body.name !== undefined) { sets.push('name = ?'); args.push(str(body.name, 'name', { required: true, max: 80 })); }
    if (body.role !== undefined) { if (!ROLES.includes(body.role)) throw bad('role is invalid'); sets.push('role = ?'); args.push(body.role); }
    if (body.active !== undefined) { sets.push('active = ?'); args.push(body.active ? 1 : 0); }
    if (body.password !== undefined) { validatePassword(body.password); sets.push('pw = ?'); args.push(await hashPw(body.password)); }
    if (!sets.length) throw bad('Nothing to change');
    // never lock the clinic out: keep at least one active admin
    const demotes = (body.role !== undefined && body.role !== 'admin') || body.active === false || body.active === 0;
    if (target.role === 'admin' && target.active && demotes) {
      const r = await one("SELECT COUNT(*) AS n FROM users WHERE role='admin' AND active=1 AND id <> ?", [id]);
      if (r.n === 0) throw new HttpError(409, 'There must be at least one active admin');
    }
    await db.query('UPDATE users SET ' + sets.join(', ') + ' WHERE id = ?', [...args, id]);
    await audit(user, 'update', 'user', id, Object.keys(body).filter((k) => k !== 'password').join(',') + (body.password ? ',password' : ''));
    return { ok: true };
  });


  route('GET', '/owners', ALL, async () => ({ owners: (await db.query("SELECT id, name FROM users WHERE active = 1 AND role <> 'viewer' ORDER BY name")).rows }));

  // ----- leads -----
  const WRITE = ['admin', 'staff'];
  const STAGES = ['inquiry', 'tour', 'applied', 'offered', 'enrolled'];
  const SOURCES = ['walk_in', 'phone', 'website', 'referral', 'social', 'event', 'other'];
  const todayUtc = () => new Date().toISOString().slice(0, 10);
  const TOUR_RE = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/;
  const phone = (v) => { const p = str(v, 'phone', { required: true, max: 30 }).replace(/[\s-]/g, ''); if (!/^\+?\d{7,15}$/.test(p)) throw bad('Phone is invalid'); return p; };
  const email = (v) => { const e = str(v, 'email', { max: 120 }); if (e && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw bad('Email is invalid'); return e; };
  const L_SQL = 'SELECT l.*, u.name AS owner_name FROM leads l LEFT JOIN users u ON u.id = l.owner_id';
  async function ownerOk(id) {
    if (id === null || id === undefined || id === '') return null;
    const n = int(id, 'owner', { min: 1 });
    if (!(await one("SELECT 1 AS x FROM users WHERE id = ? AND active = 1 AND role <> 'viewer'", [n]))) throw bad('Owner not found');
    return n;
  }
  async function log(leadId, kind, note, user) { await db.query('INSERT INTO interactions(lead_id,kind,note,user_id,ts) VALUES (?,?,?,?,?)', [leadId, kind, note, user.id, nowIso()]); }

  route('GET', '/leads', ALL, async ({ query }) => {
    const where = [], args = [];
    if (query.stage) { if (![...STAGES, 'lost', 'open'].includes(query.stage)) throw bad('stage is invalid'); if (query.stage === 'open') where.push("l.stage NOT IN ('enrolled','lost')"); else { where.push('l.stage = ?'); args.push(query.stage); } }
    if (query.owner_id) { where.push('l.owner_id = ?'); args.push(int(query.owner_id, 'owner', { min: 1 })); }
    if (query.source) { if (!SOURCES.includes(query.source)) throw bad('source is invalid'); where.push('l.source = ?'); args.push(query.source); }
    const q = str(query.q || '', 'q', { max: 80 });
    if (q) { const like = '%' + q.replace(/[%_\\]/g, (c) => '\\' + c) + '%'; where.push("(l.child_name LIKE ? ESCAPE '\\' OR l.guardian_name LIKE ? ESCAPE '\\' OR l.guardian_phone LIKE ? ESCAPE '\\')"); args.push(like, like, like); }
    return { leads: (await db.query(L_SQL + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY l.id DESC LIMIT 300', args)).rows };
  });
  route('POST', '/leads', WRITE, async ({ user, body }) => {
    const f = { child_name: str(body.child_name, 'child name', { required: true, max: 100 }), guardian_name: str(body.guardian_name, 'guardian name', { required: true, max: 100 }),
      guardian_phone: phone(body.guardian_phone), guardian_email: email(body.guardian_email), grade_sought: str(body.grade_sought, 'grade', { max: 40 }),
      source: body.source || 'other', notes: str(body.notes, 'notes', { max: 1000 }) };
    if (!SOURCES.includes(f.source)) throw bad('source is invalid');
    const owner = body.owner_id === undefined ? user.id : await ownerOk(body.owner_id);
    const follow = body.next_follow_up ? date(body.next_follow_up, 'follow-up date') : todayUtc();
    try {
      const now = nowIso();
      const r = await db.query('INSERT INTO leads(child_name,guardian_name,guardian_phone,guardian_email,grade_sought,source,owner_id,next_follow_up,notes,created_at,stage_changed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        [f.child_name, f.guardian_name, f.guardian_phone, f.guardian_email, f.grade_sought, f.source, owner, follow, f.notes, now, now]);
      await log(r.lastId, 'stage', 'New inquiry', user);
      await audit(user, 'create', 'lead', r.lastId, f.child_name);
      return { id: r.lastId };
    } catch (e) { if (e.unique) throw new HttpError(409, 'This child is already in the pipeline for that phone number'); throw e; }
  });
  route('GET', '/leads/:id', ALL, async ({ params }) => {
    const id = int(params.id, 'id', { min: 1 });
    const l = await one(L_SQL + ' WHERE l.id = ?', [id]);
    if (!l) throw new HttpError(404, 'Lead not found');
    const interactions = (await db.query('SELECT i.*, u.name AS by_name FROM interactions i LEFT JOIN users u ON u.id = i.user_id WHERE lead_id = ? ORDER BY i.id DESC', [id])).rows;
    const tours = (await db.query('SELECT * FROM tours WHERE lead_id = ? ORDER BY tour_at DESC', [id])).rows;
    return { lead: l, interactions, tours };
  });
  route('PATCH', '/leads/:id', WRITE, async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const l = await one('SELECT * FROM leads WHERE id = ?', [id]);
    if (!l) throw new HttpError(404, 'Lead not found');
    const f = {
      child_name: body.child_name === undefined ? l.child_name : str(body.child_name, 'child name', { required: true, max: 100 }),
      guardian_name: body.guardian_name === undefined ? l.guardian_name : str(body.guardian_name, 'guardian name', { required: true, max: 100 }),
      guardian_phone: body.guardian_phone === undefined ? l.guardian_phone : phone(body.guardian_phone),
      guardian_email: body.guardian_email === undefined ? l.guardian_email : email(body.guardian_email),
      grade_sought: body.grade_sought === undefined ? l.grade_sought : str(body.grade_sought, 'grade', { max: 40 }),
      notes: body.notes === undefined ? l.notes : str(body.notes, 'notes', { max: 1000 }),
      source: body.source === undefined ? l.source : body.source,
      owner_id: body.owner_id === undefined ? l.owner_id : await ownerOk(body.owner_id),
      next_follow_up: body.next_follow_up === undefined ? l.next_follow_up : date(body.next_follow_up, 'follow-up date', false)
    };
    if (!SOURCES.includes(f.source)) throw bad('source is invalid');
    try { await db.query('UPDATE leads SET child_name=?, guardian_name=?, guardian_phone=?, guardian_email=?, grade_sought=?, notes=?, source=?, owner_id=?, next_follow_up=? WHERE id=?', [f.child_name, f.guardian_name, f.guardian_phone, f.guardian_email, f.grade_sought, f.notes, f.source, f.owner_id, f.next_follow_up, id]); }
    catch (e) { if (e.unique) throw new HttpError(409, 'Another lead has this child and phone'); throw e; }
    await audit(user, 'update', 'lead', id);
    return { ok: true };
  });
  // stages move forward one step at a time to "enrolled" only through "offered"; closing needs a reason
  route('POST', '/leads/:id/stage', WRITE, async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const l = await one('SELECT * FROM leads WHERE id = ?', [id]);
    if (!l) throw new HttpError(404, 'Lead not found');
    const to = body.stage;
    if (![...STAGES, 'lost'].includes(to)) throw bad('stage is invalid');
    if (to === l.stage) throw new HttpError(409, 'Already in this stage');
    const reason = str(body.reason, 'reason', { max: 200 });
    if (l.stage === 'enrolled') throw new HttpError(409, 'Enrolled leads are final');
    if (to === 'lost' && !reason) throw bad('A reason is required to close a lead');
    if (to === 'enrolled' && l.stage !== 'offered') throw new HttpError(409, 'A place must be offered before enrolling');
    if (l.stage === 'lost' && to !== 'inquiry') throw new HttpError(409, 'A closed lead can only be reopened to inquiry');
    const now = nowIso();
    const r = await db.query('UPDATE leads SET stage = ?, lost_reason = ?, stage_changed_at = ? WHERE id = ? AND stage = ?', [to, to === 'lost' ? reason : '', now, id, l.stage]);
    if (!r.changes) throw new HttpError(409, 'The lead was changed by someone else. Reload.');
    if (to === 'lost' || to === 'enrolled') await db.query("UPDATE leads SET next_follow_up = '' WHERE id = ?", [id]);
    await log(id, 'stage', l.stage + ' to ' + to + (reason ? ': ' + reason : ''), user);
    await audit(user, 'stage', 'lead', id, l.stage + ' to ' + to);
    return { ok: true };
  });
  route('POST', '/leads/:id/interactions', WRITE, async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const l = await one('SELECT * FROM leads WHERE id = ?', [id]);
    if (!l) throw new HttpError(404, 'Lead not found');
    const kind = body.kind;
    if (!['call', 'whatsapp', 'visit', 'email', 'note'].includes(kind)) throw bad('kind is invalid');
    const note = str(body.note, 'note', { required: true, max: 500 });
    await log(id, kind, note, user);
    if (body.next_follow_up && !['enrolled', 'lost'].includes(l.stage)) {
      const d = date(body.next_follow_up, 'follow-up date');
      await db.query('UPDATE leads SET next_follow_up = ? WHERE id = ?', [d, id]);
    }
    await audit(user, 'contact', 'lead', id, kind);
    return { ok: true };
  });

  // ----- tours -----
  route('POST', '/leads/:id/tours', WRITE, async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const l = await one('SELECT * FROM leads WHERE id = ?', [id]);
    if (!l) throw new HttpError(404, 'Lead not found');
    if (['enrolled', 'lost'].includes(l.stage)) throw new HttpError(409, 'This lead is closed');
    if (typeof body.tour_at !== 'string' || !TOUR_RE.test(body.tour_at)) throw bad('Tour time must be YYYY-MM-DDTHH:MM');
    try {
      const r = await db.query('INSERT INTO tours(lead_id,tour_at,user_id,created_at) VALUES (?,?,?,?)', [id, body.tour_at, user.id, nowIso()]);
      if (l.stage === 'inquiry') await db.query("UPDATE leads SET stage = 'tour', stage_changed_at = ? WHERE id = ? AND stage = 'inquiry'", [nowIso(), id]);
      await log(id, 'visit', 'Tour booked for ' + body.tour_at.replace('T', ' '), user);
      await audit(user, 'create', 'tour', r.lastId, body.tour_at);
      return { id: r.lastId };
    } catch (e) { if (e.unique) throw new HttpError(409, 'Another tour is already booked at that time'); throw e; }
  });
  route('POST', '/tours/:id/status', WRITE, async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const t = await one('SELECT * FROM tours WHERE id = ?', [id]);
    if (!t) throw new HttpError(404, 'Tour not found');
    if (!['done', 'no_show', 'cancelled'].includes(body.status)) throw bad('status is invalid');
    if (t.status !== 'scheduled') throw new HttpError(409, 'Tour is already ' + t.status);
    const r = await db.query("UPDATE tours SET status = ? WHERE id = ? AND status = 'scheduled'", [body.status, id]);
    if (!r.changes) throw new HttpError(409, 'Tour was changed by someone else');
    await log(t.lead_id, 'visit', 'Tour ' + body.status.replace('_', ' '), user);
    await audit(user, 'tour_' + body.status, 'tour', id);
    return { ok: true };
  });
  route('GET', '/tours', ALL, async ({ query }) => {
    const from = date(query.from || todayUtc(), 'from');
    const r = await db.query("SELECT t.*, l.child_name, l.guardian_name, l.guardian_phone FROM tours t JOIN leads l ON l.id = t.lead_id WHERE t.status = 'scheduled' AND substr(t.tour_at,1,10) >= ? ORDER BY t.tour_at LIMIT 100", [from]);
    return { tours: r.rows };
  });

  // ----- follow-ups, dashboard, audit, export -----
  route('GET', '/followups', ALL, async ({ query }) => {
    const today = date(query.today || todayUtc(), 'today');
    const r = await db.query(L_SQL + " WHERE l.stage NOT IN ('enrolled','lost') AND l.next_follow_up <> '' AND l.next_follow_up <= ? ORDER BY l.next_follow_up, l.id LIMIT 200", [today]);
    return { followups: r.rows };
  });
  route('GET', '/dashboard', ALL, async ({ query }) => {
    const today = date(query.today || todayUtc(), 'today');
    const n = async (sql, args = []) => (await one(sql, args)).n || 0;
    const by = Object.fromEntries((await db.query('SELECT stage, COUNT(*) AS n FROM leads GROUP BY stage')).rows.map((x) => [x.stage, x.n]));
    const total = Object.values(by).reduce((a, b) => a + b, 0);
    const closed = (by.enrolled || 0) + (by.lost || 0);
    return {
      funnel: Object.fromEntries([...STAGES, 'lost'].map((s) => [s, by[s] || 0])), total,
      open: total - closed,
      conversion: closed ? Math.round(((by.enrolled || 0) * 100) / closed) : null,
      new_month: await n('SELECT COUNT(*) AS n FROM leads WHERE substr(created_at,1,7) = ?', [today.slice(0, 7)]),
      due: await n("SELECT COUNT(*) AS n FROM leads WHERE stage NOT IN ('enrolled','lost') AND next_follow_up <> '' AND next_follow_up <= ?", [today]),
      overdue: await n("SELECT COUNT(*) AS n FROM leads WHERE stage NOT IN ('enrolled','lost') AND next_follow_up <> '' AND next_follow_up < ?", [today]),
      tours_week: await n("SELECT COUNT(*) AS n FROM tours WHERE status = 'scheduled' AND substr(tour_at,1,10) >= ? AND substr(tour_at,1,10) <= ?", [today, new Date(Date.parse(today + 'T00:00:00Z') + 7 * 86400e3).toISOString().slice(0, 10)])
    };
  });
  route('GET', '/audit', ['admin'], async () => ({ audit: (await db.query('SELECT a.*, u.username FROM audit a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 200')).rows }));
  const EXPORTS = {
    leads: { cols: ['id', 'child_name', 'guardian_name', 'guardian_phone', 'guardian_email', 'grade_sought', 'source', 'stage', 'lost_reason', 'owner_name', 'next_follow_up', 'created_at'], sql: L_SQL + ' ORDER BY l.id' },
    interactions: { cols: ['lead_id', 'child_name', 'ts', 'kind', 'note', 'by_name'], sql: 'SELECT i.lead_id, l.child_name, i.ts, i.kind, i.note, u.name AS by_name FROM interactions i JOIN leads l ON l.id = i.lead_id LEFT JOIN users u ON u.id = i.user_id ORDER BY i.id' },
    tours: { cols: ['tour_at', 'status', 'child_name', 'guardian_name', 'guardian_phone'], sql: 'SELECT t.tour_at, t.status, l.child_name, l.guardian_name, l.guardian_phone FROM tours t JOIN leads l ON l.id = t.lead_id ORDER BY t.tour_at' }
  };
  route('GET', '/export/:kind', ALL, async ({ user, params }) => {
    const e = EXPORTS[params.kind];
    if (!e) throw new HttpError(404, 'Unknown export');
    const rows = (await db.query(e.sql)).rows;
    await audit(user, 'export', params.kind, null, rows.length + ' rows');
    return { csv: toCsv(e.cols, rows), filename: 'admissions-' + params.kind + '-' + todayUtc() + '.csv' };
  });

  // ----- dispatcher -----
  async function handle({ method, path, query = {}, headers = {}, body }) {
    try {
      await init();
      path = path.replace(/^\/api/, '').replace(/\/+$/, '') || '/';
      for (const r of routes) {
        if (r.method !== method) continue;
        const m = r.re.exec(path);
        if (!m) continue;
        let user = null;
        if (r.roles) { user = await authenticate(headers); need(user, r.roles); }
        if (method !== 'GET' && (body === undefined || body === null || typeof body !== 'object' || Array.isArray(body))) body = {};
        const out = await r.fn({ user, params: m.groups || {}, query, body: body || {} });
        if (out && out.csv !== undefined) return { status: 200, headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="' + out.filename + '"' }, text: out.csv };
        return { status: 200, json: out };
      }
      return { status: 404, json: { error: 'Not found' } };
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, json: { error: e.message } };
      console.error('server error', e && e.message);
      return { status: 500, json: { error: 'Server error' } };
    }
  }
  return { handle };
}

module.exports = { createApp, hashPw, checkPw, addMinutes, toCsv };
