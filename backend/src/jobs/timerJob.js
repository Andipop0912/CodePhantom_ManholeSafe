const cron = require('node-cron');
const crypto = require('crypto');
const smsService = require('../services/smsService');
const pdfExportService = require('../services/pdfExportService');
const logger = require('../config/logger');
const prisma = require('../config/db');
const { getL1TimerMs, getL2TimerMs, getEffectiveL1Deadline } = require('../config/timers');

// Same frontend-URL-cleanup pattern permitService.js uses for the worker
// confirmation link.
const frontendUrl = () => (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/['"]/g, '');

// The evidence link is a direct backend download (no interactive frontend
// page to render it through, unlike confirm/ack), so it needs the backend's
// own public origin rather than FRONTEND_URL. Falls back to the local dev
// API port so this works out of the box in development.
const backendPublicUrl = () => (process.env.BACKEND_PUBLIC_URL || 'http://localhost:5000').replace(/['"]/g, '');
const evidenceUrl = (token) => `${backendPublicUrl()}/api/public/evidence/${token}`;

// Turns the stored PPE detection result into one plain-language clause for the
// family alert. A family member cannot act on "ppe_verified: false, 0.16" — but
// they can act on knowing the check never ran versus the gear not being seen.
// Each branch below is a genuinely different fact, and collapsing them (the
// obvious "verified ? yes : no") would tell a family the worker had no safety
// gear in cases where the truth is that nobody checked.
const describePpeForFamily = (permit) => {
  let detection = null;
  try {
    detection = permit.ppe_detection_result ? JSON.parse(permit.ppe_detection_result) : null;
  } catch {
    detection = null;
  }

  if (!detection || detection.error) {
    return 'could not be confirmed (automatic check unavailable)';
  }

  const predictions = Array.isArray(detection.predictions) ? detection.predictions : [];

  if (permit.ppe_verified && predictions.length > 0) {
    const items = [...new Set(predictions.map((p) => p.class).filter(Boolean))].slice(0, 4);
    const confidence =
      permit.ppe_max_confidence != null ? ` (${Math.round(permit.ppe_max_confidence * 100)}% confidence)` : '';
    return items.length > 0
      ? `safety gear detected in the entry photo — ${items.join(', ')}${confidence}`
      : `safety gear detected in the entry photo${confidence}`;
  }

  return 'no safety gear detected in the entry photo';
};

// A plain coordinate pair is not usable by someone trying to reach a site in an
// emergency. This is the manhole's registered location (not the worker's last
// known position, which the system does not have) — the distinction matters
// enough that the SMS says "Location: Manhole X" rather than implying it is a
// live worker position.
const mapsLink = (manhole) =>
  manhole?.lat != null && manhole?.lng != null
    ? `https://maps.google.com/?q=${manhole.lat},${manhole.lng}`
    : null;

// Sends the L1 (supervisor) escalation SMS and records its ack token — the
// one action both the normal timer-driven escalation ladder below AND the
// worker's SOS link (publicService.triggerSos) need to trigger, so this is
// the single place that builds it rather than two copies that could drift.
// Requires `permit.workOrder.claimedBy` and `.manhole` to already be loaded.
const sendL1EscalationSms = async (permit) => {
  const l1AckToken = crypto.randomBytes(32).toString('hex');
  await smsService.sendSMS(permit.id, permit.workOrder.claimedBy.phone, 'escalation_supervisor', {
    emergency_contact_phone: permit.emergency_contact_phone,
    worker_phone: permit.worker_phone,
    manhole_id: permit.workOrder.manhole.qr_code_id,
    ack_link: `${frontendUrl()}/escalation-ack/l1/${l1AckToken}`,
  });
  await prisma.permitEntry.update({
    where: { id: permit.id },
    data: { l1_ack_token: l1AckToken },
  });
};

// Flags work orders nobody ever scanned in for. Distinct from the escalation
// ladder below, which only ever runs against permits that already exist — a
// work order with no PermitEntry at all is a different failure mode (no one
// showed up / no one claimed it in time), not a permit stuck mid-flow.
//
// Grace period reuses the existing L1 timer (getL1TimerMs) rather than a new
// constant — it's already demo/prod-scaled and already means "how long is
// too long to leave something unattended" everywhere else in this file, so a
// second, separately-tuned duration for the same kind of judgment would just
// be one more number to keep in sync for no real benefit.
//
// Idempotent by construction: the query itself only ever matches rows where
// never_entered is still false, so a work order already flagged can never be
// re-selected, re-logged, or re-written on a later tick — no separate
// "already processed" check needed, the same pattern smsLogs plays for the
// escalation ladder above.
//
// Exported (not just inlined in the cron closure) so it can be invoked
// directly — including twice in a row — without waiting on node-cron's
// schedule, e.g. from a test asserting the flag sets exactly once.
const detectNeverEntered = async () => {
  const graceMs = getL1TimerMs();
  const cutoff = new Date(Date.now() - graceMs);

  const overdueUnentered = await prisma.workOrder.findMany({
    where: {
      status: 'pending',
      never_entered: false,
      scheduled_time: { lt: cutoff },
      permitEntry: null,
    },
    include: { manhole: true },
  });

  for (const workOrder of overdueUnentered) {
    logger.info(
      `WorkOrder ${workOrder.id} (Manhole ${workOrder.manhole.qr_code_id}) flagged as never entered — scheduled ${workOrder.scheduled_time.toISOString()}, no permit opened.`
    );
    await prisma.workOrder.update({
      where: { id: workOrder.id },
      data: { never_entered: true },
    });
  }

  return overdueUnentered.length;
};

const startBackgroundJobs = () => {
  logger.info('Starting Background Scheduling Jobs...');

  // Poll every 10s; this is meaningfully smaller than the shortest timeout window
  // used in demo/prod operation, so the job can detect expired entry windows and
  // worker confirmation deadlines without drifting far behind real time.
  cron.schedule('*/10 * * * * *', async () => {
    try {
      await detectNeverEntered();

      const l2Timer = getL2TimerMs();

      const now = new Date();

      const permitsToCheck = await prisma.permitEntry.findMany({
        where: {
          OR: [
            { status: 'in_progress' },
            { status: 'pending_confirmation' },
            { status: 'unconfirmed' },
          ],
        },
        include: {
          workOrder: {
            // claimedBy, not the legacy `supervisor` relation — every permit
            // reaching this job was necessarily claimed by whoever opened it
            // (see permitService.openPermit's allowClaim:true), so claimedBy
            // is guaranteed non-null here. See WorkOrder.claimed_by_supervisor_id.
            include: { claimedBy: true, manhole: true }
          },
          smsLogs: {
            where: {
              // escalation_family is included so the family alert is covered by
              // the same send-once-per-permit guard as the other two — this
              // poll runs every 10s, and without it a family would be re-texted
              // that their relative is missing on every single tick.
              message_type: { in: ['escalation_supervisor', 'escalation_nodal', 'escalation_family'] }
            }
          }
        },
      });

      for (const permit of permitsToCheck) {
        if (permit.status === 'pending_confirmation') {
          if (permit.worker_confirm_expires_at && new Date(permit.worker_confirm_expires_at).getTime() <= now.getTime()) {
            logger.info(`Permit ${permit.id} confirmation window expired; marking as unconfirmed.`);
            await prisma.permitEntry.update({
              where: { id: permit.id },
              data: { status: 'unconfirmed' },
            });
          }
          continue;
        }

        // Deliberately does not escalate further: the supervisor already
        // confirmed (via the exit scan) that the worker was physically out.
        // What's missing is only the independent worker-side confirmation,
        // which is a lower-severity gap than a permit stuck in_progress with
        // no supervisor sign-off at all. Stays admin-resolvable only.
        if (permit.status === 'unconfirmed') continue;

        if (permit.status !== 'in_progress' || !permit.entry_time) continue;

        const supervisorLog = permit.smsLogs.find(log => log.message_type === 'escalation_supervisor');
        const nodalLog = permit.smsLogs.find(log => log.message_type === 'escalation_nodal');
        const familyLog = permit.smsLogs.find(log => log.message_type === 'escalation_family');

        if (supervisorLog && !nodalLog) {
          const l1Time = new Date(supervisorLog.sent_at).getTime();
          if (now.getTime() - l1Time > l2Timer) {
            logger.info(`Escalating Permit ${permit.id} to Level 2 (Nodal Officer)`);

            // Digital Evidence Package: generated once, right as L2 fires,
            // before either SMS goes out — the family alert embeds its
            // secure link. Best-effort: a PDF-rendering failure must never
            // block the nodal alert or the family alert, so this is
            // isolated in its own try/catch and degrades to a plain "not
            // available" line in the family SMS rather than losing the
            // escalation entirely. Idempotent via the atomic
            // evidence_token claim inside generateEvidencePackage — safe to
            // call on every tick this permit is still in this branch.
            let evidenceToken = null;
            try {
              const evidence = await pdfExportService.generateEvidencePackage(permit.id, { escalationTime: now });
              evidenceToken = evidence.token;
            } catch (evidenceError) {
              logger.error(
                `Failed to generate Digital Evidence Package for Permit ${permit.id}: ${evidenceError.message}`
              );
            }

            // Send first, update status after — not wrapped in a DB
            // transaction. Prisma's interactive-transaction timeout
            // (default 5s) was previously wrapping this SMS call, and a
            // live provider response occasionally exceeding 5s silently
            // rolled back the status update while smsService's own
            // (separately-connected) smsLog write still committed — the
            // permit stayed 'in_progress' forever despite the nodal SMS
            // having actually sent. The job is idempotent via smsLogs
            // either way, so there's nothing atomicity was protecting here.
            const nodalPhone = process.env.NODAL_PHONE || permit.workOrder.claimedBy.phone;
            // Generated before the SMS goes out (not after) so the link in
            // the message body is always valid — same ordering
            // permitService.exitPermit uses for the worker confirm token.
            const l2AckToken = crypto.randomBytes(32).toString('hex');
            logger.info(`Admin/Nodal Alert Sent for Permit ${permit.id}`);
            await smsService.sendSMS(permit.id, nodalPhone, 'escalation_nodal', {
              emergency_contact_phone: permit.emergency_contact_phone,
              worker_phone: permit.worker_phone,
              manhole_id: permit.workOrder.manhole.qr_code_id,
              ack_link: `${frontendUrl()}/escalation-ack/l2/${l2AckToken}`,
            });
            // The worker's family is alerted at this same tier, not a later
            // one. L2 is the point the system has concluded nobody in the
            // operational chain has resolved this — waiting any longer to tell
            // the family means the people with the strongest reason to push for
            // a response are the last to know.
            //
            // Sent after the nodal SMS rather than before, and awaited
            // separately, so that a failure to reach the family (bad/absent
            // number) can never prevent the nodal officer being alerted. The
            // send is best-effort: smsService already swallows and logs its own
            // errors, and the try/catch here guards the surrounding update.
            if (permit.emergency_contact_phone && !familyLog) {
              try {
                logger.info(`Family Alert Sent for Permit ${permit.id}`);
                await smsService.sendSMS(permit.id, permit.emergency_contact_phone, 'escalation_family', {
                  worker_phone: permit.worker_phone,
                  manhole_id: permit.workOrder.manhole.qr_code_id,
                  ward: permit.workOrder.manhole.ward,
                  maps_link: mapsLink(permit.workOrder.manhole),
                  supervisor_name: permit.workOrder.claimedBy.name,
                  supervisor_phone: permit.workOrder.claimedBy.phone,
                  ppe_summary: describePpeForFamily(permit),
                  evidence_url: evidenceToken ? evidenceUrl(evidenceToken) : null,
                  entry_time: permit.entry_time ? new Date(permit.entry_time).toLocaleString('en-IN') : null,
                  expected_exit_time: permit.workOrder.estimated_end_time
                    ? new Date(permit.workOrder.estimated_end_time).toLocaleString('en-IN')
                    : null,
                });
                logger.info(`Family emergency alert sent for Permit ${permit.id}`);
              } catch (familyError) {
                logger.error(
                  `Failed to send family alert for Permit ${permit.id}: ${familyError.message}`
                );
              }
            } else if (!permit.emergency_contact_phone) {
              // Surfaced as a warning because it's a gap in coverage for a
              // permit that has just become an emergency, not routine noise:
              // the emergency contact is optional at permit-open time, and this
              // is the moment that choice has a consequence.
              logger.warn(
                `Permit ${permit.id} escalated to L2 with no emergency contact on file — no family alert sent.`
              );
            }

            await prisma.permitEntry.update({
              where: { id: permit.id },
              data: { status: 'escalated', l2_ack_token: l2AckToken },
            });
            continue;
          }
        }

        if (!supervisorLog) {
          // Per-work-order timer: derived from estimated_end_time + buffer
          // when the work order has one, otherwise the existing global
          // default — see getEffectiveL1Deadline for the fallback rules.
          const l1Deadline = getEffectiveL1Deadline(permit.entry_time, permit.workOrder.estimated_end_time);
          if (l1Deadline && now.getTime() > l1Deadline.getTime()) {
            logger.info(`Escalating Permit ${permit.id} to Level 1 (Supervisor)`);
            await sendL1EscalationSms(permit);
          }
        }
      }
    } catch (error) {
      logger.error(`Error in Background Timer Job: ${error.message}`);
    }
  });
};

module.exports = {
  startBackgroundJobs,
  detectNeverEntered,
  sendL1EscalationSms,
};
