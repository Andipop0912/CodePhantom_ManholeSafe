// Points the whole test run at its own SQLite file, never the development
// database. Runs before any test file (and therefore before any test
// file's `require('../src/config/db')`, which is what actually constructs
// the shared PrismaClient) — dotenv does not override variables already
// present in process.env, so setting this here wins even against
// .env's DATABASE_URL, the same mechanism the SMS override below already
// relies on.
//
// This exists because most of this suite's cleanup calls
// prisma.<model>.deleteMany({}) with no filter — clearing the entire table,
// not just what that test created (a few suites already learned this the
// hard way and switched to scoped deletes; most didn't). Without this
// override, every one of those calls ran directly against
// backend/prisma/dev.db — the same file the real dev server, Prisma
// Studio, and `prisma db seed` all use — and running `npm test` silently
// wiped Contractor/Supervisor/Manhole/WorkOrder/PermitEntry/SmsLog back to
// empty every time. Admin/City/Ward were never targeted by any test's
// cleanup, which is why they were the only tables still populated after a
// wipe — that asymmetry is what made this diagnosable.
//
// The test database's schema is kept in sync by `npm test`'s own `pretest`
// script (`prisma migrate deploy` against this same file) — see
// package.json. It is never migrated against the dev database.
process.env.DATABASE_URL = 'file:./test.db';

// Forces the test suite onto the mock SMS provider, regardless of what
// MOCK_SMS/SMS_PROVIDER are set to in .env. This exists because the suite
// previously had no isolation from .env at all: running `npm test` with
// .env pointed at a live Fast2SMS key sent a real SMS (and spent real
// money) for every entry/exit/escalation path a test exercised. Tests must
// never depend on, or pay for, a live SMS provider — see the README's SMS
// integration section for the corresponding warning to run tests with
// MOCK_SMS=true.
process.env.MOCK_SMS = 'true';
process.env.SMS_PROVIDER = 'mock';
