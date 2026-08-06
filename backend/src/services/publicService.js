const prisma = require('../config/db');

// Looks up a PermitEntry by its stored worker_confirm_token. Deliberately
// does not distinguish "token doesn't exist" from "token exists but is
// wrong shape" in its error — same principle as the QR scan lookup: don't
// give an attacker a way to tell malformed from merely-unknown.
const findPermitByToken = async (token) => {
  if (!token || typeof token !== 'string') {
    throw new Error('Invalid or expired confirmation link.');
  }

  const permitEntry = await prisma.permitEntry.findUnique({
    where: { worker_confirm_token: token },
    include: { workOrder: { include: { manhole: true, contractor: true } } },
  });

  if (!permitEntry) {
    throw new Error('Invalid or expired confirmation link.');
  }

  return permitEntry;
};

// `coords` comes from the worker's own device at the moment they tap "I'm
// safe". It is deliberately never required: this link is opened on an unknown
// handset from an SMS, and a worker who has denied location permission (or
// whose phone simply can't get a fix underground-adjacent) must still be able
// to report themselves safe. A blocked confirmation is a worse safety outcome
// than a confirmation with no coordinates, so a missing fix is recorded as a
// flag rather than treated as an error.
const confirmPermit = async (token, coords = {}) => {
  const permitEntry = await findPermitByToken(token);

  // Single-use: a token already marked used cannot be replayed, even if the
  // permit's status was somehow left in a confirmable-looking state.
  if (permitEntry.worker_confirm_token_used) {
    throw new Error('This permit has already been confirmed and closed.');
  }

  if (permitEntry.worker_confirm_expires_at && new Date(permitEntry.worker_confirm_expires_at).getTime() <= Date.now()) {
    throw new Error('Invalid or expired confirmation link.');
  }

  if (!['pending_confirmation', 'unconfirmed', 'escalated'].includes(permitEntry.status)) {
    throw new Error(`Permit is in an invalid state for confirmation: ${permitEntry.status}`);
  }

  const now = new Date();

  // Parsed defensively: these arrive in a public, unauthenticated request body,
  // so anything non-numeric is treated as "no fix" rather than written through.
  const lat = parseFloat(coords.lat);
  const lng = parseFloat(coords.lng);
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng);

  const updatedPermit = await prisma.$transaction(async (tx) => {
    const permit = await tx.permitEntry.update({
      where: { id: permitEntry.id },
      data: {
        status: 'closed',
        worker_confirmed_time: now,
        worker_confirm_token_used: true,
        worker_confirm_lat: hasCoords ? lat : null,
        worker_confirm_lng: hasCoords ? lng : null,
        worker_confirm_location_missing: !hasCoords,
      },
    });

    await tx.workOrder.update({
      where: { id: permitEntry.work_order_id },
      data: {
        status: 'completed',
        payment_status: 'paid',
      },
    });

    return permit;
  });

  return {
    success: true,
    message: 'Safety confirmed successfully. Payment unlocked.',
    data: {
      permit_id: permitEntry.id,
      manhole_id: permitEntry.workOrder.manhole.qr_code_id,
      ward: permitEntry.workOrder.manhole.ward,
      worker_phone: permitEntry.worker_phone,
      confirmed_at: now,
      location_captured: hasCoords,
    },
  };
};

// Read-only preview of what a confirmation token points to, so the worker
// page can show the fact block (manhole, entry time, contractor) before the
// worker taps confirm, without mutating anything. Mirrors the same
// token/state checks as confirmPermit but performs no writes.
const getPermitPreview = async (token) => {
  const permitEntry = await findPermitByToken(token);

  if (permitEntry.worker_confirm_token_used || permitEntry.status === 'closed') {
    const err = new Error('This confirmation was already recorded.');
    err.alreadyConfirmed = true;
    err.confirmedAt = permitEntry.worker_confirmed_time;
    throw err;
  }

  if (permitEntry.worker_confirm_expires_at && new Date(permitEntry.worker_confirm_expires_at).getTime() <= Date.now()) {
    throw new Error('Invalid or expired confirmation link.');
  }

  return {
    manhole_id: permitEntry.workOrder.manhole.qr_code_id,
    ward: permitEntry.workOrder.manhole.ward,
    contractor_name: permitEntry.workOrder.contractor.name,
    entry_time: permitEntry.entry_time,
  };
};

// Records that a human has seen an escalation alert — distinct from
// confirmPermit/resolvePermit, both of which change the permit's actual
// safety status. Acknowledging never touches `status`: an escalated permit
// stays exactly as escalated after someone taps this link, because seeing
// the alert is not the same fact as the worker being safe. `level` selects
// which of the two independent token pairs (L1/supervisor vs. L2/nodal) to
// check, since each is generated and sent separately.
const acknowledgeEscalation = async (level, token) => {
  if (!['l1', 'l2'].includes(level)) {
    throw new Error('Invalid escalation level.');
  }
  if (!token || typeof token !== 'string') {
    throw new Error('Invalid acknowledgement link.');
  }

  const tokenField = `${level}_ack_token`;
  const usedField = `${level}_ack_used`;
  const ackedByField = `${level}_acked_by`;
  const ackedAtField = `${level}_acked_at`;
  // No login on this link (tapped straight from an SMS, same reasoning as
  // the worker confirmation link), so "who" is only as specific as which
  // token was used, not an authenticated identity.
  const ackedByLabel = level === 'l1' ? 'Supervisor' : 'Nodal officer';

  const permitEntry = await prisma.permitEntry.findFirst({ where: { [tokenField]: token } });

  if (!permitEntry) {
    // Same deliberately-generic message as findPermitByToken above — don't
    // give an attacker a way to distinguish malformed from merely-unknown.
    throw new Error('Invalid acknowledgement link.');
  }

  if (permitEntry[usedField]) {
    const err = new Error('This alert has already been acknowledged.');
    err.alreadyAcked = true;
    err.ackedAt = permitEntry[ackedAtField];
    err.ackedBy = permitEntry[ackedByField];
    throw err;
  }

  const now = new Date();
  await prisma.permitEntry.update({
    where: { id: permitEntry.id },
    data: {
      [usedField]: true,
      [ackedByField]: ackedByLabel,
      [ackedAtField]: now,
    },
  });

  return {
    success: true,
    message: 'Acknowledged. This does not close the permit — please continue to resolve the underlying issue.',
    data: { permit_id: permitEntry.id, acked_by: ackedByLabel, acked_at: now },
  };
};

module.exports = {
  confirmPermit,
  getPermitPreview,
  acknowledgeEscalation,
};
