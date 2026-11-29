# Admissions CRM

A pipeline for school admissions: from the first inquiry to an enrolled child. It keeps every call and visit, books campus tours without double booking, and tells staff who needs a follow-up today.

## What it does
- Real backend (Node, no dependencies) and a real database (Turso/libSQL in production, SQLite for tests and local use).
- Login with roles: admin, staff (admissions officer) and viewer (read only). Several users at once, each lead has an owner. Lockout after 5 wrong passwords.
- Pipeline stages: inquiry, tour, applied, offered, enrolled, or closed with a reason. A child can only be enrolled after an offer. Enrolled is final. A closed lead can be reopened.
- The same child and phone cannot be entered twice (siblings with the same phone are fine).
- History per lead: calls, WhatsApp, visits, emails, notes, and every stage change, with who and when.
- Tours: one tour per time slot, so two families are never booked together. Mark done, no show or cancelled. Cancelled slots can be booked again.
- Follow-up queue: leads whose follow-up date is today or late. Closed leads drop out.
- Today screen: open leads, follow-ups due, tours this week, new this month, enrolled, and the share won of closed leads.
- Audit trail (admin) and CSV export of leads, history and tours.
- Works on phone screens (checked at 390x844, no horizontal scroll).

## Run
```
npm test            # API tests on in-memory SQLite
node server.js      # local, SQLite file dev.db
```
Production: set `TURSO_URL`, `TURSO_TOKEN`, `SESSION_SECRET` and `SETUP_KEY`, deploy on Vercel. The first account needs the setup key, so a stranger cannot claim admin.

Design and schema are in [DESIGN.md](DESIGN.md).

## Limits
- It records contacts, it does not send WhatsApp, SMS or email.
- One school, no application forms or document uploads, no fee quotes.
- Times are stored in UTC.
