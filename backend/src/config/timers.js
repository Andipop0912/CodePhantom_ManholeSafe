// Single source of truth for the entry/escalation/confirmation timer
// durations, so the polling job, the permit-open/-exit service, and any
// API response that needs to tell a client "here is the deadline" all agree
// on the same numbers instead of each guessing/duplicating them.
const DEMO_L1_TIMER_MS = 2 * 60 * 1000;
const DEMO_L2_TIMER_MS = 1 * 60 * 1000;
const PROD_L1_TIMER_MS = 45 * 60 * 1000;
const PROD_L2_TIMER_MS = 10 * 60 * 1000;

const DEMO_CONFIRM_WINDOW_SECONDS = 180;
const PROD_CONFIRM_WINDOW_SECONDS = 1800;

// Grace period added on top of a work order's own estimated_end_time when
// deriving that job's L1 deadline (see getEffectiveL1Deadline below) — a job
// isn't overdue the instant its estimate passes, only once it's run
// meaningfully past it. Scaled down in demo mode like every other timer here,
// and overridable via L1_BUFFER_MINUTES for a real deployment to tune without
// a code change.
const DEMO_L1_BUFFER_MS = 20 * 1000;
const PROD_L1_BUFFER_MS = 15 * 60 * 1000;

const isDemoMode = () => process.env.DEMO_MODE === 'true';

const getL1TimerMs = () => (isDemoMode() ? DEMO_L1_TIMER_MS : PROD_L1_TIMER_MS);
const getL2TimerMs = () => (isDemoMode() ? DEMO_L2_TIMER_MS : PROD_L2_TIMER_MS);

const getL1BufferMs = () => {
  const minutes = Number(process.env.L1_BUFFER_MINUTES);
  if (Number.isFinite(minutes) && minutes >= 0) return minutes * 60 * 1000;
  return isDemoMode() ? DEMO_L1_BUFFER_MS : PROD_L1_BUFFER_MS;
};

// The single place that decides when a permit's L1 (supervisor) escalation
// fires. Per-work-order timing (§1 of the per-job-timer feature): if the work
// order has an estimated_end_time, L1 is derived from it — estimated end +
// buffer — instead of a fixed offset from entry, since a job scoped for 6
// hours and a job scoped for 20 minutes shouldn't share one global "overdue"
// threshold.
//
// estimated_end_time is optional by design (not every admin will estimate a
// duration), so this is a strict fallback: no estimate, or an estimate that
// — mistyped or otherwise — would derive a deadline at or before entry_time
// itself, both fall through to the existing global default unchanged. A
// derived deadline earlier than entry would escalate the permit the instant
// it opens, which is a data-entry footgun, not a useful signal.
const getEffectiveL1Deadline = (entryTime, estimatedEndTime) => {
  if (!entryTime) return null;
  const entryMs = new Date(entryTime).getTime();

  if (estimatedEndTime) {
    const derivedMs = new Date(estimatedEndTime).getTime() + getL1BufferMs();
    if (derivedMs > entryMs) return new Date(derivedMs);
  }

  return new Date(entryMs + getL1TimerMs());
};

const getConfirmWindowSeconds = () => {
  const defaultWindow = isDemoMode() ? DEMO_CONFIRM_WINDOW_SECONDS : PROD_CONFIRM_WINDOW_SECONDS;
  return Number(process.env.CONFIRM_WINDOW_SECONDS) || defaultWindow;
};

module.exports = {
  isDemoMode,
  getL1TimerMs,
  getL2TimerMs,
  getL1BufferMs,
  getEffectiveL1Deadline,
  getConfirmWindowSeconds,
};
