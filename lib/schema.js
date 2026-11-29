'use strict';
module.exports = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin','staff','viewer')), pw TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT, child_name TEXT NOT NULL COLLATE NOCASE, guardian_name TEXT NOT NULL,
    guardian_phone TEXT NOT NULL, guardian_email TEXT NOT NULL DEFAULT '', grade_sought TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'other' CHECK (source IN ('walk_in','phone','website','referral','social','event','other')),
    stage TEXT NOT NULL DEFAULT 'inquiry' CHECK (stage IN ('inquiry','tour','applied','offered','enrolled','lost')),
    lost_reason TEXT NOT NULL DEFAULT '', owner_id INTEGER REFERENCES users(id), next_follow_up TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, stage_changed_at TEXT NOT NULL,
    UNIQUE (guardian_phone, child_name),
    CHECK (stage <> 'lost' OR lost_reason <> ''))`,
  `CREATE INDEX IF NOT EXISTS lead_stage ON leads(stage)`,
  `CREATE INDEX IF NOT EXISTS lead_follow ON leads(next_follow_up)`,
  `CREATE INDEX IF NOT EXISTS lead_owner ON leads(owner_id)`,
  `CREATE TABLE IF NOT EXISTS interactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER NOT NULL REFERENCES leads(id),
    kind TEXT NOT NULL CHECK (kind IN ('call','whatsapp','visit','email','note','stage')),
    note TEXT NOT NULL DEFAULT '', user_id INTEGER, ts TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS inter_lead ON interactions(lead_id, id)`,
  `CREATE TABLE IF NOT EXISTS tours (
    id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER NOT NULL REFERENCES leads(id), tour_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','done','no_show','cancelled')),
    user_id INTEGER, created_at TEXT NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS tour_slot ON tours(tour_at) WHERE status = 'scheduled'`,
  `CREATE INDEX IF NOT EXISTS tour_lead ON tours(lead_id)`,
  `CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, user_id INTEGER, action TEXT NOT NULL,
    entity TEXT NOT NULL, entity_id INTEGER, detail TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS login_attempts (
    username TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, locked_until TEXT NOT NULL DEFAULT '')`
];
