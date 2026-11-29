# Design note

## Shape
One Node API (`lib/app.js`, a route table with role checks) and a static single-page UI (`public/`). Two database drivers with the same interface: Turso over HTTP (production) and SQLite (tests, local). `lib/schema.js` creates all tables on first run.

## Tables
| table | key columns | constraints |
|---|---|---|
| users | username, role, pw hash | username UNIQUE, role in (admin, staff, viewer) |
| leads | child_name (NOCASE), guardian_name, guardian_phone, email, grade_sought, source, stage, lost_reason, owner_id, next_follow_up | UNIQUE(guardian_phone, child_name), stage in (inquiry, tour, applied, offered, enrolled, lost), source in a fixed list, owner_id FK users, CHECK stage <> 'lost' OR lost_reason <> '' |
| interactions | lead_id, kind, note, user_id, ts | lead_id FK, kind in (call, whatsapp, visit, email, note, stage). Append only |
| tours | lead_id, tour_at, status | lead_id FK, status in (scheduled, done, no_show, cancelled), UNIQUE INDEX on tour_at WHERE status = 'scheduled' |
| audit | ts, user_id, action, entity | append only |
| login_attempts | username, fails, locked_until | |

Relations: user 1-N leads (owner), lead 1-N interactions, lead 1-N tours.
Indexes: leads(stage), leads(next_follow_up), leads(owner_id), interactions(lead_id, id), tours(lead_id), the partial unique index on scheduled tours, plus the unique keys.

## Rules kept in the database and the API
- No double booking: the partial unique index refuses a second scheduled tour at the same time. Cancelling or finishing a tour frees the slot.
- A lead cannot be closed without a reason (CHECK plus API check).
- Stage changes are one conditional UPDATE (`WHERE stage = <old stage>`), so two officers cannot overwrite each other. The loser gets a clear message.
- Enrolling needs the offered stage first. Enrolled is final. Closed leads can only reopen to inquiry. Closing or enrolling clears the follow-up date.
- Booking a tour moves an inquiry to the tour stage. Closed leads cannot get tours.
- Owners must be active, non-viewer users.
- Setup (first admin) needs `SETUP_KEY`, compared in constant time.

## API (all under /api, JSON, bearer token)
setup-status, setup, login, password | users, owners | leads, leads/:id, leads/:id/stage, leads/:id/interactions, leads/:id/tours | tours, tours/:id/status | followups | dashboard | audit | export/:kind

## Roles
admin: everything, including users and audit. staff: leads, history, tours. viewer: read only.
