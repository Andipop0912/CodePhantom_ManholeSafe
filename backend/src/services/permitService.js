const crypto = require('crypto');
const { calculateDistance } = require('../utils/gps');
const { isSamePhone } = require('../utils/phone');
const smsService = require('./smsService');
const ppeDetectionService = require('./ppeDetectionService');
const workOrderService = require('./workOrderService');
const prisma = require('../config/db');
const { getEffectiveL1Deadline, getConfirmWindowSeconds } = require('../config/timers');

// Every permit state that is not 'closed' means the worker is either inside a
// manhole or unaccounted for. Both cases must block that same worker being
// signed into a second permit — 'escalated'/'unconfirmed' especially, since
// those are precisely the permits where nobody can currently vouch for where
// the worker is.
const ACTIVE_PERMIT_STATUSES = ['in_progress', 'pending_confirmation', 'unconfirmed', 'escalated'];

const LOCATION_THRESHOLD = parseInt(process.env.LOCATION_THRESHOLD_METERS) || 40;

// Resolves a scanned qr_token and runs the real authorization checks, in
// this exact order, on the permit-open/-exit request itself — never on the
// earlier scan/resolve step. A photographed or reused QR only ever proves
// step (a); it grants nothing on its own without also passing every other
// check against the logged-in supervisor's own work order.
//
// Claim model: a work order has no assigned supervisor at creation anymore
// (see WorkOrder.claimed_by_supervisor_id) — any supervisor employed by the
// work order's contractor is eligible to claim it, and does so simply by
// being the first to successfully scan it here. `allowClaim` gates whether
// *this* call is allowed to perform that claim: true from openPermit (the
// action that actually starts the job), false from exitPermit (exiting must
// never have the side effect of claiming a job nobody has opened yet — if
// the work order is still unclaimed at exit time, permitEntry simply won't
// exist, and the caller's own "Permit not found" check below is the correct
// error, not an accidental claim).
//
// Returns both the work order (post-claim, if one just happened) and the
// *acting* supervisor making this request.
const authorizeManholeForWorkOrder = async (supervisorId, workOrderId, qrToken, { allowClaim = false } = {}) => {
  let workOrder = await prisma.workOrder.findUnique({
    where: { id: workOrderId },
    include: { manhole: true },
  });

  if (!workOrder) {
    throw new Error('Work Order not found');
  }

  // (a) Does the token resolve to a known manhole?
  const scannedManhole = await prisma.manhole.findUnique({ where: { qr_token: qrToken } });
  if (!scannedManhole) {
    throw new Error('QR Code does not match the assigned manhole for this work order.');
  }

  // (b) Contractor match. This boundary never moves, claimed or not: a
  // supervisor from a *different* contractor than the one this work order
  // belongs to is rejected outright, before the claim/ownership check even
  // runs — they were never eligible to claim it in the first place.
  const actingSupervisor = await prisma.supervisor.findUnique({ where: { id: supervisorId } });
  if (!actingSupervisor || actingSupervisor.contractor_id !== workOrder.contractor_id) {
    throw new Error('You are not authorized to open this work order.');
  }

  // (c) Does the resolved manhole match that work order's assigned manhole?
  if (workOrder.manhole_id !== scannedManhole.id) {
    throw new Error('QR Code does not match the assigned manhole for this work order.');
  }

  // (d) Claim / ownership check — the operative authorization once (a)-(c)
  // have confirmed this is genuinely the right manhole for a contractor
  // `actingSupervisor` belongs to.
  if (workOrder.claimed_by_supervisor_id == null) {
    if (allowClaim) {
      // Atomic, race-safe claim — see workOrderService.attemptClaim. Two
      // supervisors from the same contractor scanning within moments of
      // each other can never both succeed here.
      const claimedWorkOrder = await workOrderService.attemptClaim(workOrder.id, actingSupervisor.id);
      if (!claimedWorkOrder) {
        throw new Error('This job was just claimed by another supervisor. Refresh and pick another job.');
      }
      workOrder = { ...claimedWorkOrder, manhole: workOrder.manhole };
    }
    // else (exitPermit): leave unclaimed. There is no permit to exit on an
    // unclaimed work order, so the caller's own downstream lookup produces
    // the real error — claiming here would be a confusing side effect of an
    // action that isn't the one that's supposed to start the job.
  } else if (workOrder.claimed_by_supervisor_id !== actingSupervisor.id) {
    // Claimed by someone else — applies to every action, not just the
    // initial claim: a same-contractor colleague who didn't win the race
    // can never act on this work order's permit, including later actions
    // like logging the exit.
    throw new Error('This work order has already been claimed by another supervisor.');
  }

  return { workOrder, actingSupervisor };
};

const openPermit = async (supervisorId, body, file) => {
  const { work_order_id, qr_token, worker_phone, emergency_contact_phone, lat, lng } = body;

  if (!file) {
    throw new Error('Live photo upload is required.');
  }

  // allowClaim: true — opening a permit is the action that actually starts
  // the job, so this is the one call site allowed to claim an unclaimed
  // work order (see authorizeManholeForWorkOrder for the full claim rules).
  const { workOrder, actingSupervisor } = await authorizeManholeForWorkOrder(
    supervisorId,
    parseInt(work_order_id),
    qr_token,
    { allowClaim: true }
  );

  if (workOrder.status !== 'pending') {
    throw new Error(`Cannot open permit. Work order status is currently: ${workOrder.status}`);
  }

  // The supervisor is the person who stays outside and raises the alarm. If
  // they sign the worker in under their own number, every downstream safety
  // signal collapses onto one phone: the entry SMS, the "confirm you're out"
  // link, and the L1 escalation alert would all go to the same handset — so
  // the supervisor would be the one confirming the worker's safety on the
  // worker's behalf, and nobody independent would be alerted if that phone
  // stopped answering. Compared on normalized digits, since the supervisor's
  // stored number is E.164 and the worker number is typed free-form on-device.
  //
  // Checked against actingSupervisor (whoever is actually claiming/opening
  // this permit right now) — it's the claiming supervisor's own number that
  // must differ from the worker's.
  if (isSamePhone(worker_phone, actingSupervisor.phone)) {
    throw new Error(
      'The worker phone cannot be your own number. The safety confirmation and escalation alerts must reach two different people.'
    );
  }

  // One worker, one open permit. Without this a single worker could be signed
  // into two manholes at once, which is either a data-entry error or a real
  // safety problem — and in both cases the second permit's timers/escalations
  // would silently target a worker the first permit already considers
  // unaccounted for. Non-closed statuses all count as open (see
  // ACTIVE_PERMIT_STATUSES).
  const activePermits = await prisma.permitEntry.findMany({
    where: { status: { in: ACTIVE_PERMIT_STATUSES } },
    include: { workOrder: { include: { manhole: true } } },
  });
  // Normalized in JS rather than matched in SQL: worker_phone is stored exactly
  // as typed, so the same worker can appear as "+919876543210" on one row and
  // "9876543210" on another, and a SQL equality check would miss the conflict
  // this rule exists to catch.
  const conflicting = activePermits.find((p) => isSamePhone(p.worker_phone, worker_phone));
  if (conflicting) {
    throw new Error(
      `This worker already has an open permit (${conflicting.workOrder.manhole.qr_code_id}, status: ${conflicting.status}). Close or resolve that permit before opening another for the same worker.`
    );
  }

  const hasCoords = lat != null && lng != null && !Number.isNaN(parseFloat(lat)) && !Number.isNaN(parseFloat(lng));
  const entryLat = hasCoords ? parseFloat(lat) : null;
  const entryLng = hasCoords ? parseFloat(lng) : null;
  const locationMissing = !hasCoords;

  let distance = null;
  if (hasCoords) {
    distance = calculateDistance(workOrder.manhole.lat, workOrder.manhole.lng, entryLat, entryLng);
  }

  const locationWarning = distance !== null && distance > LOCATION_THRESHOLD;

  // Run against the entry (PPE) photo before the DB transaction opens — this
  // is an external network call to Roboflow, and wrapping a slow external
  // call inside prisma.$transaction previously caused a silent rollback
  // elsewhere in this file (see the L2-escalation fix in timerJob.js) once
  // the call exceeded Prisma's interactive-transaction timeout. Advisory
  // only: a failed or negative detection is recorded, never blocks opening.
  const ppeResult = await ppeDetectionService.detectPpe(file.path);

  // Generated at open time, not exit — the worker needs an SOS link the
  // whole time they're actually in the manhole, which is the entry SMS, not
  // the exit one. Same crypto.randomBytes(32) pattern as worker_confirm_token,
  // but this one is deliberately reusable for the permit's whole in_progress
  // duration rather than single-use — see the schema comment on sos_token.
  const sosToken = crypto.randomBytes(32).toString('hex');

  const permitEntry = await prisma.$transaction(async (tx) => {
    await tx.workOrder.update({
      where: { id: workOrder.id },
      data: { status: 'in_progress' },
    });

    const permit = await tx.permitEntry.create({
      data: {
        work_order_id: workOrder.id,
        // Who claimed/opened this job lives on WorkOrder now (claimed_by_supervisor_id,
        // set by authorizeManholeForWorkOrder above) — not duplicated onto the permit.
        worker_phone,
        emergency_contact_phone: emergency_contact_phone || null,
        entry_photo_path: `/uploads/${file.filename}`,
        entry_lat: entryLat,
        entry_lng: entryLng,
        location_missing: locationMissing,
        ppe_verified: ppeResult.ppe_verified,
        ppe_max_confidence: ppeResult.ppe_max_confidence,
        ppe_detection_result: ppeResult.ppe_detection_result ? JSON.stringify(ppeResult.ppe_detection_result) : null,
        status: 'in_progress',
        sos_token: sosToken,
      },
    });

    return permit;
  });

  const frontendUrlBase = (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/['"]/g, '');
  await smsService.sendSMS(permitEntry.id, worker_phone, 'entry', {
    manhole_id: workOrder.manhole.qr_code_id,
    sos_link: `${frontendUrlBase}/sos/${sosToken}`,
  });

  return {
    success: true,
    permit_id: permitEntry.id,
    location_missing: locationMissing,
    location_warning: locationWarning,
    distance_meters: distance !== null ? Math.round(distance) : null,
    ppe_verified: ppeResult.ppe_verified,
    ppe_max_confidence: ppeResult.ppe_max_confidence,
  };
};

// The exit photo is optional, unlike the entry photo. At entry the photo is the
// only record that the worker went in wearing PPE at all, so it's mandatory. At
// exit the safety-critical evidence is the worker's own "I'm safe" confirmation
// (with their own GPS), not a second photo — and requiring one meant a
// supervisor whose camera failed, or who was photographing a worker climbing
// out in the dark, could be blocked from logging an exit that had actually
// happened. Blocking an exit log is strictly worse for safety than losing an
// advisory PPE data point, so the photo degrades to optional here.
const exitPermit = async (supervisorId, body, file) => {
  const { work_order_id, qr_token, lat, lng } = body;

  // allowClaim defaults to false — exiting must never have the side effect
  // of claiming a job nobody has opened yet. The claim already happened at
  // open time; this just re-checks that the caller is either the supervisor
  // who claimed it, or (in the unclaimed case) simply produces the correct
  // "Permit not found" error below rather than claiming on the way there.
  const { workOrder } = await authorizeManholeForWorkOrder(supervisorId, parseInt(work_order_id), qr_token);

  const permitEntry = await prisma.permitEntry.findUnique({
    where: { work_order_id: workOrder.id },
    include: {
      workOrder: {
        include: { manhole: true },
      },
    },
  });

  if (!permitEntry) {
    throw new Error('Permit not found for this work order.');
  }

  if (permitEntry.status !== 'in_progress') {
    throw new Error(`Cannot exit permit. Current status is: ${permitEntry.status}`);
  }

  const hasCoords = lat != null && lng != null && !Number.isNaN(parseFloat(lat)) && !Number.isNaN(parseFloat(lng));
  const exitLat = hasCoords ? parseFloat(lat) : null;
  const exitLng = hasCoords ? parseFloat(lng) : null;
  const locationMissing = !hasCoords;

  let distance = null;
  if (hasCoords) {
    distance = calculateDistance(permitEntry.workOrder.manhole.lat, permitEntry.workOrder.manhole.lng, exitLat, exitLng);
  }

  const locationWarning = distance !== null && distance > LOCATION_THRESHOLD;
  const confirmDeadline = new Date(Date.now() + getConfirmWindowSeconds() * 1000);

  // Cryptographically random, single-use confirmation token — generated at
  // exit-scan time (not entry), stored on the row itself rather than signed
  // as a JWT. This makes the single-use guarantee real: consuming it flips
  // worker_confirm_token_used, and a re-used or guessed token has nothing to
  // decode/verify against, only a DB lookup that will already show "used".
  const confirmToken = crypto.randomBytes(32).toString('hex');

  // Same advisory PPE check as at entry, against the exit photo — answers
  // "was the worker still in PPE coming out", which the entry-only check
  // couldn't. Runs before the write for the same reason as openPermit: it's a
  // network call, and it must not sit inside a DB transaction. Results go to
  // their own exit_ columns so the entry result stays intact.
  //
  // Skipped entirely when no photo was supplied (the photo is optional at
  // exit). The exit_ppe_ columns stay null in that case rather than being
  // written as false/0 — "no exit photo was taken" and "a photo was taken and
  // no PPE was found in it" are different facts, and the ledger's
  // weakest-evidence sort depends on not confusing them.
  const exitPpeResult = file ? await ppeDetectionService.detectPpe(file.path) : null;

  const updatedPermit = await prisma.permitEntry.update({
    where: { id: permitEntry.id },
    data: {
      exit_photo_path: file ? `/uploads/${file.filename}` : null,
      exit_time: new Date(),
      exit_lat: exitLat,
      exit_lng: exitLng,
      location_missing: locationMissing,
      exit_ppe_verified: exitPpeResult ? exitPpeResult.ppe_verified : null,
      exit_ppe_max_confidence: exitPpeResult ? exitPpeResult.ppe_max_confidence : null,
      exit_ppe_detection_result: exitPpeResult && exitPpeResult.ppe_detection_result
        ? JSON.stringify(exitPpeResult.ppe_detection_result)
        : null,
      worker_confirm_token: confirmToken,
      worker_confirm_token_used: false,
      worker_confirm_expires_at: confirmDeadline,
      status: 'pending_confirmation',
    },
  });

  const frontendUrl = (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/['"]/g, '');
  const confirmationLink = `${frontendUrl}/confirm/${confirmToken}`;

  await smsService.sendSMS(updatedPermit.id, updatedPermit.worker_phone, 'exit', {
    manhole_id: permitEntry.workOrder.manhole.qr_code_id,
    link: confirmationLink,
  });

  return {
    success: true,
    permit_id: updatedPermit.id,
    status: updatedPermit.status,
    location_missing: locationMissing,
    location_warning: locationWarning,
    distance_meters: distance !== null ? Math.round(distance) : null,
    // Null (not false) when no exit photo was supplied — see the skip above.
    ppe_verified: exitPpeResult ? exitPpeResult.ppe_verified : null,
    ppe_max_confidence: exitPpeResult ? exitPpeResult.ppe_max_confidence : null,
    exit_photo_provided: Boolean(file),
  };
};

// Allows an admin to manually close out a permit that is stuck in
// 'unconfirmed' or 'escalated' state (e.g. worker never tapped the SMS
// confirmation link). Previously there was a validation schema for this
// (permitValidation.resolvePermit) but no route/controller/service ever
// used it, so escalated permits had no way to be closed.
const resolvePermit = async (permitId, adminResolutionNote, adminId) => {
  const id = parseInt(permitId);

  const permitEntry = await prisma.permitEntry.findUnique({ where: { id } });

  if (!permitEntry) {
    throw new Error('Permit not found.');
  }

  if (!['unconfirmed', 'escalated'].includes(permitEntry.status)) {
    throw new Error(`Cannot resolve permit. Current status is: ${permitEntry.status}`);
  }

  const updatedPermit = await prisma.$transaction(async (tx) => {
    const permit = await tx.permitEntry.update({
      where: { id },
      data: {
        status: 'closed',
        admin_resolution_note: adminResolutionNote,
        // Taken from the caller's verified JWT in the controller, never from
        // the request body. Manual resolution overrides the safety state
        // machine, so the note alone ("why") is not enough of an audit trail
        // without the acting admin ("who") and the time ("when").
        resolved_by_admin_id: adminId,
        resolved_at: new Date(),
      },
    });

    await tx.workOrder.update({
      where: { id: permit.work_order_id },
      data: { status: 'completed' },
    });

    return permit;
  });

  return {
    success: true,
    permit_id: updatedPermit.id,
    status: updatedPermit.status,
  };
};

// Read-only lookup of a permit entry (with SMS history) by work order id, for
// the admin ledger detail panel and the supervisor's own ticket. Previously
// there was no way to read a PermitEntry's live status/timers/GPS flags/SMS
// history outside of the open/exit response payloads themselves.
const getPermitByWorkOrder = async (workOrderId) => {
  const permitEntry = await prisma.permitEntry.findUnique({
    where: { work_order_id: parseInt(workOrderId) },
    include: {
      smsLogs: { orderBy: { sent_at: 'asc' } },
      // claimedBy is the accountability record under the claim model — who
      // actually claimed this job by being first to scan it. Null means
      // still unclaimed (only possible if this permit doesn't exist yet,
      // since claiming happens at open time — kept nullable in the type
      // regardless, for the "Unclaimed" display state).
      workOrder: {
        include: { manhole: true, claimedBy: { select: { id: true, name: true, phone: true } } },
      },
      // Username only — never the password hash, since this payload is sent
      // to the admin ledger UI.
      resolvedByAdmin: { select: { id: true, username: true } },
    },
  });

  if (!permitEntry) {
    throw new Error('Permit not found for this work order.');
  }

  const manhole = permitEntry.workOrder.manhole;
  const entryDistance =
    permitEntry.entry_lat != null && permitEntry.entry_lng != null
      ? calculateDistance(manhole.lat, manhole.lng, permitEntry.entry_lat, permitEntry.entry_lng)
      : null;
  const exitDistance =
    permitEntry.exit_lat != null && permitEntry.exit_lng != null
      ? calculateDistance(manhole.lat, manhole.lng, permitEntry.exit_lat, permitEntry.exit_lng)
      : null;
  // Measured against the manhole like the other two, so an admin can see
  // whether the worker confirmed "I'm safe" from the worksite or from
  // somewhere else entirely — the latter being the case this column exists to
  // surface (e.g. a supervisor tapping the link on the worker's behalf from
  // the office). Deliberately not folded into location_mismatch below: that
  // flag is about the supervisor's scans, and a distant worker confirmation
  // is a different question that shouldn't silently trip the same badge.
  const workerConfirmDistance =
    permitEntry.worker_confirm_lat != null && permitEntry.worker_confirm_lng != null
      ? calculateDistance(manhole.lat, manhole.lng, permitEntry.worker_confirm_lat, permitEntry.worker_confirm_lng)
      : null;

  // Absolute deadline the entry-timeout escalation job actually polls against
  // — the exact same getEffectiveL1Deadline call timerJob.js makes, so this is
  // never a second, potentially-diverging calculation of "when is this
  // overdue". Derived from the work order's estimated_end_time when it has
  // one (per-job timer), otherwise the global default. Exposed so the
  // supervisor's live countdown and the admin detail view both show the real
  // per-job deadline instead of guessing "demo vs prod" duration client-side,
  // which drifts or resets incorrectly on page refresh.
  const entryDeadline = getEffectiveL1Deadline(permitEntry.entry_time, permitEntry.workOrder.estimated_end_time);

  return {
    id: permitEntry.id,
    work_order_id: permitEntry.work_order_id,
    status: permitEntry.status,
    worker_phone: permitEntry.worker_phone,
    emergency_contact_phone: permitEntry.emergency_contact_phone,
    entry_time: permitEntry.entry_time,
    entry_deadline: entryDeadline,
    // Nested so the supervisor's active-permit screen (and admin ledger
    // detail panel) can render the manhole id/ward without a second request.
    // estimated_end_time included so the UI can show *why* the deadline is
    // what it is (derived from this) rather than just the deadline itself.
    workOrder: {
      id: permitEntry.workOrder.id,
      estimated_end_time: permitEntry.workOrder.estimated_end_time,
      // The claim record: who claimed this job by being first to scan it,
      // and when. Null claimedBy (with claimed_at also null) means still
      // unclaimed — the UI should render that as an explicit "Unclaimed —
      // awaiting a supervisor" state, not a blank field.
      claimed_by_supervisor_id: permitEntry.workOrder.claimed_by_supervisor_id,
      claimed_at: permitEntry.workOrder.claimed_at,
      claimedBy: permitEntry.workOrder.claimedBy,
      manhole: {
        qr_code_id: manhole.qr_code_id,
        ward: manhole.ward,
      },
    },
    entry_photo_path: permitEntry.entry_photo_path,
    entry_lat: permitEntry.entry_lat,
    entry_lng: permitEntry.entry_lng,
    exit_time: permitEntry.exit_time,
    exit_photo_path: permitEntry.exit_photo_path,
    exit_lat: permitEntry.exit_lat,
    exit_lng: permitEntry.exit_lng,
    worker_confirmed_time: permitEntry.worker_confirmed_time,
    worker_confirm_expires_at: permitEntry.worker_confirm_expires_at,
    // Worker's own device at "I'm safe" time — independent of the supervisor's
    // exit scan coordinates above.
    worker_confirm_lat: permitEntry.worker_confirm_lat,
    worker_confirm_lng: permitEntry.worker_confirm_lng,
    worker_confirm_location_missing: permitEntry.worker_confirm_location_missing,
    worker_confirm_distance_meters:
      workerConfirmDistance !== null ? Math.round(workerConfirmDistance) : null,
    worker_confirm_location_mismatch:
      workerConfirmDistance !== null && workerConfirmDistance > LOCATION_THRESHOLD,
    admin_resolution_note: permitEntry.admin_resolution_note,
    resolved_at: permitEntry.resolved_at,
    resolved_by_admin: permitEntry.resolvedByAdmin
      ? { id: permitEntry.resolvedByAdmin.id, username: permitEntry.resolvedByAdmin.username }
      : null,
    location_missing: permitEntry.location_missing,
    location_mismatch:
      (entryDistance !== null && entryDistance > LOCATION_THRESHOLD) ||
      (exitDistance !== null && exitDistance > LOCATION_THRESHOLD),
    entry_distance_meters: entryDistance !== null ? Math.round(entryDistance) : null,
    exit_distance_meters: exitDistance !== null ? Math.round(exitDistance) : null,
    ppe_verified: permitEntry.ppe_verified,
    ppe_max_confidence: permitEntry.ppe_max_confidence,
    ppe_detection_result: permitEntry.ppe_detection_result ? JSON.parse(permitEntry.ppe_detection_result) : null,
    exit_ppe_verified: permitEntry.exit_ppe_verified,
    exit_ppe_max_confidence: permitEntry.exit_ppe_max_confidence,
    exit_ppe_detection_result: permitEntry.exit_ppe_detection_result
      ? JSON.parse(permitEntry.exit_ppe_detection_result)
      : null,
    l1_ack_used: permitEntry.l1_ack_used,
    l1_acked_by: permitEntry.l1_acked_by,
    l1_acked_at: permitEntry.l1_acked_at,
    l2_ack_used: permitEntry.l2_ack_used,
    l2_acked_by: permitEntry.l2_acked_by,
    l2_acked_at: permitEntry.l2_acked_at,
    // Worker-initiated distress, distinct from a timer-driven escalation —
    // both can leave status 'escalated', but the admin UI badges this
    // separately so "worker asked for help" doesn't read as "timer expired."
    worker_flagged: permitEntry.worker_flagged,
    worker_flagged_at: permitEntry.worker_flagged_at,
    sms_logs: permitEntry.smsLogs.map((s) => ({
      id: s.id,
      message_type: s.message_type,
      delivery_status: s.delivery_status,
      sent_at: s.sent_at,
    })),
  };
};

module.exports = {
  openPermit,
  exitPermit,
  resolvePermit,
  getPermitByWorkOrder,
};
