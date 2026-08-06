// Forces the test suite onto the mock SMS provider, regardless of what
// MOCK_SMS/SMS_PROVIDER are set to in .env. Runs before any test file (and
// therefore before any test file's `require('dotenv').config()` call) —
// dotenv does not override variables already present in process.env, so
// setting these here wins even against a live-configured .env.
//
// This exists because the suite previously had no isolation from .env at
// all: running `npm test` with .env pointed at a live Fast2SMS key sent a
// real SMS (and spent real money) for every entry/exit/escalation path a
// test exercised. Tests must never depend on, or pay for, a live SMS
// provider — see the README's SMS integration section for the corresponding
// warning to run tests with MOCK_SMS=true.
process.env.MOCK_SMS = 'true';
process.env.SMS_PROVIDER = 'mock';
