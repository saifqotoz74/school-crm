'use strict';
(function () {
  // ---------- tiny helpers ----------
  const $app = document.getElementById('app');
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const k in attrs || {}) {
      const v = attrs[k];
      if (v === false || v === null || v === undefined) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) { if (kid === null || kid === undefined || kid === false) continue; el.append(kid.nodeType ? kid : document.createTextNode(String(kid))); }
    return el;
  }
  const money = (c) => (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const today = () => new Date().toLocaleDateString('en-CA');
  
  let session = null;
  try { session = JSON.parse(sessionStorage.getItem('admissions-crm-session') || 'null'); } catch { session = null; }
  const save = (s) => { session = s; if (s) sessionStorage.setItem('admissions-crm-session', JSON.stringify(s)); else sessionStorage.removeItem('admissions-crm-session'); };

  async function api(method, path, body, raw) {
    const res = await fetch('/api' + path, {
      method, headers: Object.assign({ 'content-type': 'application/json' }, session ? { authorization: 'Bearer ' + session.token } : {}),
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (raw && res.ok) return res;
    let j = {};
    try { j = await res.json(); } catch { /* not json */ }
    if (res.status === 401 && session) { save(null); render(); throw new Error('Session ended. Please sign in again.'); }
    if (!res.ok) throw new Error(j.error || 'Request failed (' + res.status + ')');
    return j;
  }
  function toast(msg) { const t = h('div', { class: 'toast', role: 'status' }, msg); document.body.append(t); setTimeout(() => t.remove(), 2600); }

  function modal(title, body) {
    const dlg = h('dialog', {}, h('h1', {}, title), body);
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg); dlg.showModal();
    return dlg;
  }
  function errBox() { return h('div', { class: 'err', role: 'alert', hidden: true }); }
  function showErr(box, e) { box.textContent = e.message || String(e); box.hidden = false; }
  // wrap a submit handler: disables the button, shows errors
  function form(fields, onSubmit, label, extra) {
    const err = errBox();
    const btn = h('button', { class: 'btn', type: 'submit' }, label);
    const f = h('form', { novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); err.hidden = true; btn.disabled = true;
      try { await onSubmit(Object.fromEntries(new FormData(f).entries())); } catch (x) { showErr(err, x); } finally { btn.disabled = false; }
    } }, err, fields, h('div', { class: 'row' }, btn, extra));
    return f;
  }
  const field = (label, name, opts = {}) => {
    const id = 'f-' + name + Math.random().toString(36).slice(2, 6);
    let input;
    if (opts.options) input = h('select', { id, name }, opts.options.map(([v, t]) => h('option', { value: v, selected: String(opts.value) === String(v) }, t)));
    else if (opts.area) input = h('textarea', { id, name, maxlength: opts.max }, opts.value || '');
    else input = h('input', { id, name, type: opts.type || 'text', value: opts.value, autocomplete: opts.auto || 'off', inputmode: opts.mode, min: opts.min, step: opts.step, maxlength: opts.max, required: opts.required });
    return h('div', { class: 'field' }, h('label', { for: id }, label), input);
  };

  // ---------- auth screens ----------
  async function authScreen() {
    let needs = false, needsKey = false;
    try { const st = await api('GET', '/setup-status'); needs = st.needs_setup; needsKey = st.needs_key; } catch (e) { $app.replaceChildren(h('div', { class: 'auth' }, h('div', { class: 'err' }, e.message))); return; }
    const f = needs
      ? form([field('Your name', 'name', { required: true, auto: 'name' }), field('Username', 'username', { required: true, auto: 'username' }), field('Password (8+ characters)', 'password', { type: 'password', auto: 'new-password' }), needsKey ? field('Setup key', 'setup_key', { type: 'password', required: true }) : null],
        async (v) => { save(await api('POST', '/setup', v)); render(); }, 'Create admin account')
      : form([field('Username', 'username', { required: true, auto: 'username' }), field('Password', 'password', { type: 'password', auto: 'current-password' })],
        async (v) => { save(await api('POST', '/login', v)); location.hash = '#/dashboard'; render(); }, 'Sign in');
    $app.replaceChildren(h('div', { class: 'auth' }, h('h1', {}, 'Admissions CRM'),
      h('div', { class: 'card' }, needs ? h('p', { class: 'note' }, 'First run. This account becomes the admin and can add pharmacists and viewers.') : null, f)));
  }


  // ---------- shell ----------
  const NAV = [
    ['dashboard', 'Today', ['admin', 'staff', 'viewer']],
    ['pipeline', 'Pipeline', ['admin', 'staff', 'viewer']],
    ['tours', 'Tours', ['admin', 'staff', 'viewer']],
    ['team', 'Team', ['admin']],
    ['account', 'Account', ['admin', 'staff', 'viewer']]
  ];
  function shell(active, content) {
    const u = session.user;
    const nav = h('nav', { class: 'nav', 'aria-label': 'Main' }, h('div', { class: 'brand' }, 'Admissions CRM'),
      NAV.filter((n) => n[2].includes(u.role)).map((n) => h('a', { href: '#/' + n[0], class: active === n[0] ? 'on' : '', 'aria-current': active === n[0] ? 'page' : false }, n[1])),
      h('div', { class: 'who' }, u.name, h('br'), u.role));
    $app.replaceChildren(h('div', { class: 'shell' }, nav, h('main', {}, content)));
  }
  const canWrite = () => session.user.role !== 'viewer';
  const stat = (n, label, cls) => h('div', { class: 'stat' }, h('b', { class: cls || '' }, n), h('span', {}, label));
  const todayStr = () => new Date().toLocaleDateString('en-CA');
  const when = (ts) => ts.slice(0, 16).replace('T', ' ') + ' UTC';
  const STG = { inquiry: ['Inquiry', ''], tour: ['Tour', ''], applied: ['Applied', 'warn'], offered: ['Offered', 'warn'], enrolled: ['Enrolled', 'ok'], lost: ['Closed', 'bad'] };
  const SRC = { walk_in: 'Walk-in', phone: 'Phone', website: 'Website', referral: 'Referral', social: 'Social media', event: 'Event', other: 'Other' };
  const KIND = { call: 'Call', whatsapp: 'WhatsApp', visit: 'Visit', email: 'Email', note: 'Note', stage: 'Stage' };
  const cancelBtn = (dlg) => h('button', { class: 'btn alt', type: 'button', onclick: () => dlg.close() }, 'Close');
  const sBadge = (s) => h('span', { class: 'badge ' + STG[s][1] }, STG[s][0]);
  const fuBadge = (l) => !l.next_follow_up ? null : l.next_follow_up < todayStr() ? h('span', { class: 'badge bad' }, 'Late ' + l.next_follow_up.slice(5)) : l.next_follow_up === todayStr() ? h('span', { class: 'badge warn' }, 'Today') : h('span', { class: 'badge' }, l.next_follow_up.slice(5));
  const leadRow = (l, right) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('a', { class: 't', href: '#/lead/' + l.id }, l.child_name), h('div', { class: 'muted small' }, [l.guardian_name, l.grade_sought, l.owner_name].filter(Boolean).join(' · '))), right === undefined ? sBadge(l.stage) : right);

  async function viewDashboard() {
    const [d, f, t] = await Promise.all([api('GET', '/dashboard?today=' + todayStr()), api('GET', '/followups?today=' + todayStr()), api('GET', '/tours?from=' + todayStr())]);
    const stats = h('div', { class: 'stats' }, stat(d.open, 'Open leads'), stat(d.due, 'Follow-ups due', d.overdue ? 'neg' : ''), stat(d.tours_week, 'Tours, next 7 days'), stat(d.new_month, 'New this month'), stat(d.funnel.enrolled, 'Enrolled'), stat(d.conversion === null ? '-' : d.conversion + '%', 'Won of closed'));
    const funnel = h('div', { class: 'card' }, h('h2', {}, 'Pipeline'), h('div', { class: 'funnel' }, Object.keys(STG).map((s) => h('a', { class: 'fstage', href: '#/pipeline/' + s }, h('b', {}, d.funnel[s]), h('span', {}, STG[s][0])))));
    const due = h('div', { class: 'card' }, h('h2', {}, 'Follow up now'), f.followups.length ? f.followups.map((l) => leadRow(l, fuBadge(l))) : h('p', { class: 'muted' }, 'Nobody is waiting for a follow-up.'));
    const tours = h('div', { class: 'card' }, h('h2', {}, 'Upcoming tours'), t.tours.length ? t.tours.slice(0, 8).map((x) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('a', { class: 't', href: '#/lead/' + x.lead_id }, x.child_name), h('div', { class: 'muted small' }, x.tour_at.replace('T', ' ') + ' · ' + x.guardian_name)))) : h('p', { class: 'muted' }, 'No tours booked.'));
    shell('dashboard', [h('div', { class: 'row sp' }, h('h1', {}, 'Today'), canWrite() ? h('button', { class: 'btn', onclick: () => leadDialog() }, 'New inquiry') : null), stats, funnel, due, tours]);
  }

  async function leadDialog(x) {
    let dlg;
    const owners = (await api('GET', '/owners')).owners;
    const f = form([field('Child name', 'child_name', { value: x && x.child_name, required: true, max: 100 }), field('Guardian name', 'guardian_name', { value: x && x.guardian_name, required: true, max: 100 }),
      field('Guardian phone', 'guardian_phone', { type: 'tel', mode: 'tel', value: x && x.guardian_phone, required: true, max: 30 }), field('Email', 'guardian_email', { type: 'email', value: x && x.guardian_email, max: 120 }),
      field('Grade wanted', 'grade_sought', { value: x && x.grade_sought, max: 40 }), field('Heard about us from', 'source', { options: Object.keys(SRC).map((k) => [k, SRC[k]]), value: x ? x.source : 'walk_in' }),
      field('Owner', 'owner_id', { options: owners.map((o) => [String(o.id), o.name]), value: String(x ? x.owner_id : session.user.id) }),
      field('Next follow-up', 'next_follow_up', { type: 'date', value: x ? x.next_follow_up : todayStr() }), field('Notes', 'notes', { area: true, max: 1000, value: x && x.notes })],
    async (v) => {
      const body = Object.assign({}, v, { owner_id: Number(v.owner_id) });
      if (x) await api('PATCH', '/leads/' + x.id, body); else { const r = await api('POST', '/leads', body); location.hash = '#/lead/' + r.id; }
      dlg.close(); toast('Saved'); render();
    }, 'Save', cancelBtn({ close: () => dlg.close() }));
    dlg = modal(x ? 'Edit lead' : 'New inquiry', f);
  }

  async function viewPipeline(stage) {
    const owners = (await api('GET', '/owners')).owners;
    const q = h('input', { type: 'search', placeholder: 'Search child, guardian, phone', 'aria-label': 'Search', class: 'grow' });
    const st = h('select', { 'aria-label': 'Stage' }, [['open', 'All open'], ...Object.keys(STG).map((k) => [k, STG[k][0]])].map(([v, t]) => h('option', { value: v, selected: v === (stage || 'open') }, t)));
    const ow = h('select', { 'aria-label': 'Owner' }, [['', 'Any owner'], ...owners.map((o) => [String(o.id), o.name])].map(([v, t]) => h('option', { value: v }, t)));
    const list = h('div', { class: 'card' });
    async function load() {
      const p = new URLSearchParams(); if (q.value.trim()) p.set('q', q.value.trim()); p.set('stage', st.value); if (ow.value) p.set('owner_id', ow.value);
      const r = await api('GET', '/leads?' + p);
      list.replaceChildren(...(r.leads.length ? r.leads.map((l) => leadRow(l, h('div', { class: 'actions' }, fuBadge(l), sBadge(l.stage)))) : [h('p', { class: 'muted' }, 'No leads match.')]));
    }
    let t; const go = () => { clearTimeout(t); t = setTimeout(() => load().catch((e) => toast(e.message)), 200); };
    q.addEventListener('input', go); st.addEventListener('change', go); ow.addEventListener('change', go);
    shell('pipeline', [h('div', { class: 'row sp' }, h('h1', {}, 'Pipeline'), canWrite() ? h('button', { class: 'btn', onclick: () => leadDialog() }, 'New inquiry') : null), h('div', { class: 'row', style: 'margin-bottom:12px' }, q, st, ow), list]);
    await load();
  }

  function contactDialog(id) {
    let dlg;
    const f = form([field('How', 'kind', { options: ['call', 'whatsapp', 'visit', 'email', 'note'].map((k) => [k, KIND[k]]), value: 'call' }), field('What was said', 'note', { area: true, max: 500, required: true }),
      field('Next follow-up (optional)', 'next_follow_up', { type: 'date' })],
    async (v) => { const b = { kind: v.kind, note: v.note }; if (v.next_follow_up) b.next_follow_up = v.next_follow_up; await api('POST', '/leads/' + id + '/interactions', b); dlg.close(); toast('Saved'); render(); }, 'Save', cancelBtn({ close: () => dlg.close() }));
    dlg = modal('Log contact', f);
  }
  function tourDialog(id) {
    let dlg;
    const f = form([field('Date', 'd', { type: 'date', value: todayStr() }), field('Time', 't', { type: 'time', value: '10:00' })],
      async (v) => { await api('POST', '/leads/' + id + '/tours', { tour_at: v.d + 'T' + v.t }); dlg.close(); toast('Tour booked'); render(); }, 'Book tour', cancelBtn({ close: () => dlg.close() }));
    dlg = modal('Book a tour', f);
  }
  function closeDialog(id) {
    let dlg;
    const f = form([field('Why is the lead closed?', 'reason', { area: true, max: 200, required: true })], async (v) => { await api('POST', '/leads/' + id + '/stage', { stage: 'lost', reason: v.reason }); dlg.close(); toast('Closed'); render(); }, 'Close lead', cancelBtn({ close: () => dlg.close() }));
    dlg = modal('Close lead', f);
  }

  async function viewLead(id) {
    const r = await api('GET', '/leads/' + id);
    const l = r.lead;
    const move = async (to) => { try { await api('POST', '/leads/' + id + '/stage', { stage: to }); toast('Moved to ' + STG[to][0]); render(); } catch (e) { toast(e.message); } };
    const order = ['inquiry', 'tour', 'applied', 'offered', 'enrolled'];
    const next = order[order.indexOf(l.stage) + 1];
    const info = h('div', { class: 'card' }, h('div', { class: 'row sp' }, h('div', {}, h('h1', { style: 'margin-bottom:4px' }, l.child_name), h('div', { class: 'muted' }, [l.grade_sought, SRC[l.source]].filter(Boolean).join(' · '))), sBadge(l.stage)),
      h('p', {}, l.guardian_name + ' · ', h('a', { href: 'tel:' + l.guardian_phone }, l.guardian_phone), l.guardian_email ? [' · ', h('a', { href: 'mailto:' + l.guardian_email }, l.guardian_email)] : null),
      h('div', { class: 'muted small' }, 'Owner: ' + (l.owner_name || 'none') + (l.next_follow_up ? ' · follow-up ' + l.next_follow_up : '') + (l.stage === 'lost' ? ' · closed: ' + l.lost_reason : '')),
      l.notes ? h('p', { style: 'white-space:pre-wrap' }, l.notes) : null,
      canWrite() ? h('div', { class: 'actions', style: 'margin-top:10px' },
        l.stage !== 'enrolled' && l.stage !== 'lost' && next ? h('button', { class: 'btn sm', onclick: () => move(next) }, 'Move to ' + STG[next][0]) : null,
        l.stage !== 'enrolled' && l.stage !== 'lost' ? [h('button', { class: 'btn sm alt', onclick: () => contactDialog(id) }, 'Log contact'), h('button', { class: 'btn sm alt', onclick: () => tourDialog(id) }, 'Book tour'), h('button', { class: 'btn sm danger', onclick: () => closeDialog(id) }, 'Close')] : null,
        l.stage === 'lost' ? h('button', { class: 'btn sm', onclick: () => move('inquiry') }, 'Reopen') : null,
        l.stage !== 'enrolled' ? h('button', { class: 'btn sm alt', onclick: () => leadDialog(l) }, 'Edit') : null) : null);
    const tours = h('div', { class: 'card' }, h('h2', {}, 'Tours'), r.tours.length ? r.tours.map((t) => h('div', { class: 'item small' }, h('div', { class: 'main' }, t.tour_at.replace('T', ' ')), h('span', { class: 'badge ' + (t.status === 'done' ? 'ok' : t.status === 'scheduled' ? 'warn' : 'bad') }, t.status.replace('_', ' ')),
      canWrite() && t.status === 'scheduled' ? h('div', { class: 'actions' }, ['done', 'no_show', 'cancelled'].map((s) => h('button', { class: 'btn sm alt', onclick: async () => { try { await api('POST', '/tours/' + t.id + '/status', { status: s }); render(); } catch (e) { toast(e.message); } } }, s === 'done' ? 'Done' : s === 'no_show' ? 'No show' : 'Cancel'))) : null)) : h('p', { class: 'muted' }, 'No tours.'));
    const log = h('div', { class: 'card' }, h('h2', {}, 'History'), r.interactions.map((i) => h('div', { class: 'item small' }, h('div', { class: 'main' }, h('span', { class: 'badge' }, KIND[i.kind]), ' ' + i.note, h('div', { class: 'muted' }, (i.by_name || '') + ' · ' + when(i.ts))))));
    shell('pipeline', [h('p', {}, h('a', { href: '#/pipeline' }, 'All leads')), info, tours, log]);
  }

  async function viewTours() {
    const t = await api('GET', '/tours?from=' + todayStr());
    shell('tours', [h('h1', {}, 'Tours'), h('div', { class: 'card' }, t.tours.length ? t.tours.map((x) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('a', { class: 't', href: '#/lead/' + x.lead_id }, x.tour_at.replace('T', ' ') + ' · ' + x.child_name), h('div', { class: 'muted small' }, x.guardian_name + ' · ' + x.guardian_phone)))) : h('p', { class: 'muted' }, 'No tours booked.'))]);
  }

  async function viewTeam() {
    const [u, a] = await Promise.all([api('GET', '/users'), api('GET', '/audit')]);
    const rows = u.users.map((x) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('div', { class: 't' }, x.name), h('div', { class: 'muted small' }, x.username + ' · ' + x.role)), x.active ? null : h('span', { class: 'badge bad' }, 'Disabled'), h('div', { class: 'actions' }, h('button', { class: 'btn sm alt', onclick: () => userDialog(x) }, 'Edit'))));
    const log = h('div', { class: 'card' }, h('h2', {}, 'Recent activity'), a.audit.slice(0, 40).map((e) => h('div', { class: 'item small' }, h('div', { class: 'main' }, (e.username || 'system') + ' ' + e.action + ' ' + e.entity + (e.entity_id ? ' #' + e.entity_id : ''), e.detail ? h('span', { class: 'muted' }, ' · ' + e.detail) : null), h('div', { class: 'muted' }, e.ts.slice(0, 16).replace('T', ' ')))));
    shell('team', [h('div', { class: 'row sp' }, h('h1', {}, 'Team'), h('button', { class: 'btn', onclick: () => userDialog() }, 'Add user')), h('div', { class: 'card' }, rows), log]);
  }
  function userDialog(x) {
    let dlg;
    const f = form([field('Name', 'name', { value: x && x.name, required: true, max: 80 }), x ? null : field('Username', 'username', { required: true, max: 40 }),
      field('Role', 'role', { options: [['staff', 'Admissions officer'], ['viewer', 'Viewer (read only)'], ['admin', 'Admin']], value: x ? x.role : 'staff' }),
      x ? field('Status', 'active', { options: [['1', 'Active'], ['0', 'Disabled']], value: x.active ? '1' : '0' }) : null,
      field(x ? 'New password (leave empty to keep)' : 'Password (8+ characters)', 'password', { type: 'password', auto: 'new-password' })],
    async (v) => {
      if (x) { const body = { name: v.name, role: v.role, active: v.active === '1' }; if (v.password) body.password = v.password; await api('PATCH', '/users/' + x.id, body); } else await api('POST', '/users', v);
      dlg.close(); toast('Saved'); render();
    }, 'Save', h('button', { class: 'btn alt', type: 'button', onclick: () => dlg.close() }, 'Close'));
    dlg = modal(x ? 'Edit user' : 'Add user', f);
  }

  function viewAccount() {
    const u = session.user;
    const pw = form([field('Current password', 'current_password', { type: 'password', auto: 'current-password' }), field('New password (8+ characters)', 'new_password', { type: 'password', auto: 'new-password' })],
      async (v) => { await api('POST', '/password', v); toast('Password changed'); pw.reset(); }, 'Change password');
    const dl = (kind) => h('button', { class: 'btn alt', onclick: async () => {
      try { const res = await api('GET', '/export/' + kind, undefined, true); const blob = await res.blob(); const a = h('a', { href: URL.createObjectURL(blob), download: 'admissions-' + kind + '.csv' }); document.body.append(a); a.click(); a.remove(); } catch (e) { toast(e.message); }
    } }, kind[0].toUpperCase() + kind.slice(1));
    shell('account', [h('h1', {}, 'Account'), h('div', { class: 'card' }, h('p', {}, u.name + ' · ' + u.role + ' · ' + u.username)), h('div', { class: 'card' }, h('h2', {}, 'Change password'), pw),
      h('div', { class: 'card' }, h('h2', {}, 'Export CSV'), h('div', { class: 'row' }, dl('leads'), dl('interactions'), dl('tours'))),
      h('button', { class: 'btn danger', onclick: () => { save(null); render(); } }, 'Sign out')]);
  }

  // ---------- router ----------
  let busy = 0;
  async function render() {
    const n = ++busy;
    document.querySelectorAll('dialog').forEach((d) => d.close());
    if (!session) return authScreen();
    const parts = (location.hash.replace(/^#\//, '') || 'dashboard').split('/');
    try {
      switch (parts[0]) {
        case 'pipeline': await viewPipeline(parts[1]); break;
        case 'lead': await viewLead(parts[1]); break;
        case 'tours': await viewTours(); break;
        case 'team': if (session.user.role !== 'admin') throw new Error('Not available for your role'); await viewTeam(); break;
        case 'account': viewAccount(); break;
        default: await viewDashboard();
      }
    } catch (e) {
      if (n !== busy || !session) return;
      shell('dashboard', [h('div', { class: 'err' }, e.message), h('a', { href: '#/dashboard' }, 'Back to today')]);
    }
  }
  window.addEventListener('hashchange', render);
  render();
})();
