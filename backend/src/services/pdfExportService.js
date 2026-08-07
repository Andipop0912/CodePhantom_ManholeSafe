const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const PDFDocument = require('pdfkit');
const prisma = require('../config/db');
const logger = require('../config/logger');
const { calculateDistance } = require('../utils/gps');

const LOCATION_THRESHOLD = parseInt(process.env.LOCATION_THRESHOLD_METERS) || 40;
const UPLOADS_DIR = path.join(__dirname, '../../uploads');
// Separate from UPLOADS_DIR (which is served, authenticated, at /uploads —
// see app.js) since evidence packages are deliberately served from their
// own unauthenticated public route (/api/public/evidence/:token) by
// unguessable token, not by anyone with an admin/supervisor session.
const EVIDENCE_DIR = path.join(__dirname, '../../uploads/evidence');

const fmt = (d) => (d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : 'Not recorded');
const pct = (v) => (v == null ? 'Not recorded' : `${Math.round(v * 100)}%`);

// A permit whose PPE check was skipped because NODE_ENV=production (see
// ppeDetectionService.detectPpe) reads identically to a genuine "not
// verified" here otherwise: both leave ppe_verified false with no score. On
// a compliance/audit document specifically, that ambiguity is worse than on
// the live dashboard — "Not verified" on the official record reads as a
// finding, when the true fact is that no check was ever attempted.
// ppe_detection_result is still the raw JSON string at this point (nothing
// in this file parses it otherwise), so this parses defensively rather than
// assuming it's well-formed.
const isPpeSkippedInProduction = (detectionResultJson) => {
  if (!detectionResultJson) return false;
  try {
    return JSON.parse(detectionResultJson)?.model === 'skipped-in-production';
  } catch {
    return false;
  }
};

// Resolves an entry_photo_path/exit_photo_path ("/uploads/<file>") to the
// real file on disk, the same way app.js's static /uploads mount does.
// Returns null (rather than throwing) if the file is missing, since a
// permit whose photo was later deleted from disk should still export —
// just without that one image — rather than fail the whole document.
const resolvePhotoPath = (storedPath) => {
  if (!storedPath) return null;
  const abs = path.join(UPLOADS_DIR, path.basename(storedPath));
  return fs.existsSync(abs) ? abs : null;
};

// Everything the export needs, in one query, keyed by permit id (not work
// order id, unlike getPermitByWorkOrder) since the export route is a
// permit-detail action reached from the admin ledger's already-open detail
// view, which already has the permit id.
const loadPermitForExport = async (permitId) => {
  const permit = await prisma.permitEntry.findUnique({
    where: { id: parseInt(permitId, 10) },
    include: {
      smsLogs: { orderBy: { sent_at: 'asc' } },
      resolvedByAdmin: { select: { username: true } },
      workOrder: {
        include: {
          manhole: true,
          contractor: true,
          // claimedBy, not the legacy `supervisor` relation — see
          // WorkOrder.claimed_by_supervisor_id. Every exportable permit has
          // one: opening a permit is what claims the work order.
          claimedBy: { select: { name: true, phone: true } },
        },
      },
    },
  });

  if (!permit) {
    throw new Error('Permit not found.');
  }

  return permit;
};

// Renders the compliance PDF and pipes it directly to `res` — same
// streaming-response pattern qrController.js already uses for the QR ZIP
// export, rather than buffering the whole document in memory first.
//
// Layout: every row is a single doc.text() call (one label:value string,
// not two side-by-side column calls) and every advance uses doc.moveDown()
// off pdfkit's own cursor rather than hand-computed y coordinates. An
// earlier version wrote label and value as two separate positioned .text()
// calls per row, which does not reliably advance doc.y by the same amount
// across both calls, produced heavily overlapping/truncated output, and
// left trailing blank pages — caught only by rendering and visually
// inspecting a real PDF, not by the HTTP status code alone.
const streamPermitPdf = async (permitId, res) => {
  const permit = await loadPermitForExport(permitId);
  const { manhole, contractor, claimedBy } = permit.workOrder;

  const entryDistance =
    permit.entry_lat != null && permit.entry_lng != null
      ? calculateDistance(manhole.lat, manhole.lng, permit.entry_lat, permit.entry_lng)
      : null;
  const exitDistance =
    permit.exit_lat != null && permit.exit_lng != null
      ? calculateDistance(manhole.lat, manhole.lng, permit.exit_lat, permit.exit_lng)
      : null;

  const doc = new PDFDocument({ size: 'A4', margin: 50 });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="permit-${permit.id}-audit-trail.pdf"`);
  doc.pipe(res);

  // --- Header ---
  doc.fontSize(18).font('Helvetica-Bold').fillColor('#111').text('ManholeSafe — Permit Audit Trail');
  doc.fontSize(10).font('Helvetica').fillColor('#555').text(`Generated ${fmt(new Date())}`);
  doc.moveDown(0.8);
  rule(doc);

  // --- Work order / parties ---
  heading(doc, 'Work order');
  row(doc, 'Permit ID', String(permit.id));
  row(doc, 'Manhole', `${manhole.qr_code_id} (Ward ${manhole.ward || 'N/A'})`);
  row(
    doc,
    'Contractor',
    contractor.sub_contractor_name ? `${contractor.name} / ${contractor.sub_contractor_name}` : contractor.name
  );
  row(doc, 'Claimed by', claimedBy ? `${claimedBy.name} (${claimedBy.phone})` : 'Unclaimed');
  // Unmasked deliberately: the dashboard masks this for day-to-day viewing,
  // but this document IS the compliance record, and a masked phone number
  // in an audit export defeats the purpose of the export.
  row(doc, 'Worker phone', permit.worker_phone || 'Not recorded');
  row(doc, 'Emergency contact', permit.emergency_contact_phone || 'Not recorded');
  row(doc, 'Status', permit.status);

  // --- Entry ---
  heading(doc, 'Entry');
  row(doc, 'Entry time', fmt(permit.entry_time));
  row(doc, 'Entry GPS', permit.entry_lat != null ? `${permit.entry_lat.toFixed(5)}, ${permit.entry_lng.toFixed(5)}` : 'Missing');
  if (permit.entry_lat != null) {
    row(doc, 'Distance from manhole', `${Math.round(entryDistance)} m${entryDistance > LOCATION_THRESHOLD ? '  [MISMATCH]' : ''}`);
  }
  row(
    doc,
    'Entry PPE check',
    isPpeSkippedInProduction(permit.ppe_detection_result)
      ? 'Disabled in production deployment'
      : `${permit.ppe_verified ? 'Verified' : 'Not verified'} (${pct(permit.ppe_max_confidence)})`
  );
  embedPhoto(doc, resolvePhotoPath(permit.entry_photo_path), 'Entry photo');

  // --- Exit ---
  heading(doc, 'Exit');
  row(doc, 'Exit time', fmt(permit.exit_time));
  row(doc, 'Exit GPS', permit.exit_lat != null ? `${permit.exit_lat.toFixed(5)}, ${permit.exit_lng.toFixed(5)}` : 'Missing');
  if (permit.exit_lat != null) {
    row(doc, 'Distance from manhole', `${Math.round(exitDistance)} m${exitDistance > LOCATION_THRESHOLD ? '  [MISMATCH]' : ''}`);
  }
  if (permit.exit_time) {
    row(
      doc,
      'Exit PPE check',
      isPpeSkippedInProduction(permit.exit_ppe_detection_result)
        ? 'Disabled in production deployment'
        : `${permit.exit_ppe_verified ? 'Verified' : 'Not verified'} (${pct(permit.exit_ppe_max_confidence)})`
    );
  }
  row(doc, 'Worker confirmed exit', fmt(permit.worker_confirmed_time));
  embedPhoto(doc, resolvePhotoPath(permit.exit_photo_path), 'Exit photo');

  // --- Resolution (if manually closed by an admin) ---
  if (permit.resolved_by_admin_id) {
    heading(doc, 'Manual resolution');
    row(doc, 'Resolved by', permit.resolvedByAdmin?.username || `Admin #${permit.resolved_by_admin_id}`);
    row(doc, 'Resolved at', fmt(permit.resolved_at));
    row(doc, 'Note', permit.admin_resolution_note || '—');
  }

  // --- SMS log ---
  heading(doc, 'SMS log');
  if (permit.smsLogs.length === 0) {
    doc.fontSize(10).font('Helvetica').fillColor('#000').text('No messages sent.');
  } else {
    permit.smsLogs.forEach((log) => {
      row(doc, log.message_type, `${log.delivery_status} — ${fmt(log.sent_at)}`);
    });
  }

  doc.end();

  // Resolves once the stream has actually finished writing to `res`, so
  // callers (and tests) can await full delivery rather than just the
  // synchronous doc.end() call returning.
  return new Promise((resolve, reject) => {
    doc.on('end', resolve);
    doc.on('error', reject);
  });
};

function heading(doc, text) {
  doc.moveDown(0.6);
  doc.fontSize(13).font('Helvetica-Bold').fillColor('#111').text(text);
  rule(doc, 0.4);
}

function rule(doc, moveDownAfter = 0.8) {
  const y = doc.y + 2;
  doc.moveTo(50, y).lineTo(545, y).strokeColor('#ccc').lineWidth(0.5).stroke();
  doc.moveDown(moveDownAfter);
}

// One row = one text call with the label bolded inline via pdfkit's
// multi-segment .text() — this is what keeps doc.y advancing correctly,
// since pdfkit only tracks cursor position reliably across calls that don't
// each specify their own x/y.
function row(doc, label, value) {
  doc.fontSize(10).font('Helvetica-Bold').fillColor('#333');
  doc.text(`${label}:  `, { continued: true });
  doc.font('Helvetica').fillColor('#000').text(String(value));
  doc.moveDown(0.25);
}

function embedPhoto(doc, absPath, caption) {
  doc.fontSize(9).font('Helvetica-Oblique').fillColor('#888').text(caption);
  if (!absPath) {
    doc.fontSize(9).font('Helvetica-Oblique').fillColor('#888').text('(not available)');
    doc.moveDown(0.4);
    return;
  }
  try {
    // No explicit x/y: passing coordinates tells pdfkit "draw here, outside
    // the normal flow" and it does NOT advance doc.y to account for the
    // image's rendered height, which is what produced overlapping
    // text/images the first time this was written (a made-up moveDown()
    // guess doesn't match the image's real height). Omitting x/y lets
    // image() draw at the current cursor AND correctly advance doc.y by
    // the image's actual rendered height afterward — confirmed by probing
    // doc.y before/after in isolation.
    doc.image(absPath, { fit: [220, 160] });
    doc.moveDown(0.5);
  } catch (error) {
    // Corrupt/unreadable image file — same "degrade, don't fail the whole
    // export" principle as a missing file.
    doc.fontSize(9).font('Helvetica-Oblique').fillColor('#888').text(`(could not be embedded: ${error.message})`);
    doc.moveDown(0.4);
  }
}

// ============================================================================
// Digital Evidence Package (L2 escalation only)
//
// Generated exactly once per permit, on the L2 escalation event, and never
// regenerated/overwritten/modified afterward — a legal/emergency-response
// record has to mean "this is what the system knew at the moment things
// went wrong," not "whatever the system's state happens to be right now."
// ============================================================================

function ensureEvidenceDir() {
  if (!fs.existsSync(EVIDENCE_DIR)) {
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  }
}

// Generates the package if (and only if) this call is the one that wins the
// atomic claim below; otherwise returns the token a prior call already
// created. Idempotent by construction — the same pattern
// workOrderService.attemptClaim uses for the work-order claim race: the
// conditional updateMany (WHERE evidence_token IS NULL) is the only thing
// that decides who generates, so two overlapping timer-job polls for the
// same permit can never both render a file or both mint a token.
//
// escalationTime is passed in (rather than read from a DB row written a
// moment later) because this is called *before* the L2 nodal SMS goes out —
// the escalation_nodal SmsLog row this data would otherwise come from
// doesn't exist yet at generation time.
const generateEvidencePackage = async (permitId, { escalationTime } = {}) => {
  const token = crypto.randomBytes(24).toString('hex');

  const claim = await prisma.permitEntry.updateMany({
    where: { id: permitId, evidence_token: null },
    data: { evidence_token: token, evidence_generated_at: new Date() },
  });

  if (claim.count === 0) {
    // Someone else already generated this (or won the race just now) —
    // reuse it. Never regenerate, never re-render.
    const existing = await prisma.permitEntry.findUnique({
      where: { id: permitId },
      select: { evidence_token: true },
    });
    return { token: existing?.evidence_token || null, alreadyExisted: true };
  }

  logger.info(`Evidence Token Created for Permit ${permitId} at ${new Date().toISOString()}`);

  const permit = await loadPermitForExport(permitId);
  ensureEvidenceDir();
  const filePath = path.join(EVIDENCE_DIR, `${token}.pdf`);

  await renderEvidencePackagePdf(permit, filePath, token, escalationTime || new Date());

  logger.info(`Evidence Package Generated for Permit ${permitId} (report ${reportId(token)})`);

  return { token, alreadyExisted: false };
};

// Human-facing "Report ID" shown inside the PDF — deliberately derived from
// the secure token, not from permit.id, so this identifier never doubles as
// a way to guess/enumerate internal database ids (see the SECURITY
// requirements this feature was built against).
function reportId(token) {
  return `MHS-EVD-${token.slice(0, 12).toUpperCase()}`;
}

async function renderEvidencePackagePdf(permit, filePath, token, escalationTime) {
  const { manhole, contractor, claimedBy } = permit.workOrder;
  const doc = new PDFDocument({ size: 'A4', margin: 50 });
  const writeStream = fs.createWriteStream(filePath);
  doc.pipe(writeStream);

  const l1Log = permit.smsLogs.find((log) => log.message_type === 'escalation_supervisor');

  // --- Title block ---
  doc.fontSize(20).font('Helvetica-Bold').fillColor('#111').text('Evidence of Work');
  doc.fontSize(13).font('Helvetica').fillColor('#333').text('Digital Permit To Work Record');
  doc.fontSize(9).font('Helvetica-Oblique').fillColor('#888').text('Generated by ManholeSafe');
  doc.moveDown(0.8);
  rule(doc);

  // --- 1. Incident details ---
  heading(doc, '1. Incident Details');
  row(doc, 'Report ID', reportId(token));
  row(doc, 'Permit ID', String(permit.id));
  row(doc, 'Work Order ID', String(permit.work_order_id));
  row(doc, 'Manhole ID', manhole.qr_code_id);
  row(doc, 'Ward', manhole.ward || 'Not recorded');
  if (permit.entry_lat != null) {
    row(doc, 'GPS Coordinates', `${permit.entry_lat.toFixed(5)}, ${permit.entry_lng.toFixed(5)} (worker entry location)`);
  } else {
    row(doc, 'GPS Coordinates', `${manhole.lat.toFixed(5)}, ${manhole.lng.toFixed(5)} (registered manhole location — entry GPS was missing)`);
  }
  row(doc, 'Current Status', permit.status);
  row(doc, 'Escalation Level', 'L2 — Nodal Officer and emergency contact alerted');

  // --- 2. Timeline ---
  heading(doc, '2. Timeline');
  row(doc, 'Permit Open Time', fmt(permit.entry_time));
  row(doc, 'Worker Entry Time', fmt(permit.entry_time));
  row(doc, 'Expected Exit Time', permit.workOrder.estimated_end_time ? fmt(permit.workOrder.estimated_end_time) : 'Not specified for this work order');
  row(doc, 'L1 Escalation Time', l1Log ? fmt(l1Log.sent_at) : 'Not recorded');
  row(doc, 'L2 Escalation Time', fmt(escalationTime));

  // --- 3. Worker details ---
  heading(doc, '3. Worker Details');
  // This system captures a worker's phone number as their identifier, not a
  // name — stating that plainly rather than leaving the field blank or
  // inventing a value.
  row(doc, 'Worker Name', 'Not recorded (this system identifies workers by phone number only)');
  row(doc, 'Worker Phone', permit.worker_phone || 'Not recorded');

  // --- 4. Emergency contact ---
  heading(doc, '4. Emergency Contact');
  row(doc, 'Name', 'Not recorded (only a phone number is captured for the emergency contact)');
  row(doc, 'Phone Number', permit.emergency_contact_phone || 'Not recorded');

  // --- 5. Supervisor details ---
  heading(doc, '5. Supervisor Details');
  row(doc, 'Supervisor Name', claimedBy?.name || 'Not recorded');
  row(doc, 'Supervisor Phone', claimedBy?.phone || 'Not recorded');
  row(doc, 'Employee ID', 'Not recorded (not captured in this system)');

  // --- 6. Contractor details ---
  heading(doc, '6. Contractor Details');
  row(doc, 'Contractor Name', contractor.sub_contractor_name ? `${contractor.name} / ${contractor.sub_contractor_name}` : contractor.name);
  row(doc, 'Contractor Contact Number', 'Not recorded (not captured in this system)');
  row(doc, 'Contractor Address', 'Not recorded (not captured in this system)');

  // --- 7. Safety compliance ---
  heading(doc, '7. Safety Compliance');
  row(doc, 'PPE Verification Result', `${permit.ppe_verified ? 'Verified' : 'Not verified'} (${pct(permit.ppe_max_confidence)})`);
  const ppePhotoPath = resolvePhotoPath(permit.entry_photo_path);
  if (ppePhotoPath) {
    try {
      doc.image(ppePhotoPath, { fit: [220, 160] });
      doc.moveDown(0.5);
    } catch (error) {
      doc.fontSize(9).font('Helvetica-Oblique').fillColor('#888').text('PPE image unavailable.');
      doc.moveDown(0.4);
    }
  } else {
    doc.fontSize(9).font('Helvetica-Oblique').fillColor('#888').text('PPE image unavailable.');
    doc.moveDown(0.4);
  }

  // --- 8. Audit summary ---
  heading(doc, '8. Audit Summary');
  if (permit.smsLogs.length === 0) {
    doc.fontSize(10).font('Helvetica').fillColor('#000').text('No system-generated events recorded.');
  } else {
    permit.smsLogs.forEach((log) => {
      row(doc, log.message_type, `${log.delivery_status} — ${fmt(log.sent_at)}`);
    });
  }

  // --- 9. Legal notice ---
  heading(doc, '9. Legal Notice');
  doc.fontSize(9).font('Helvetica').fillColor('#333').text(
    'This document was automatically generated by ManholeSafe during a Level-2 confined-space emergency ' +
      'escalation. It is intended to assist emergency responders, municipal authorities, contractors and ' +
      'judicial investigations. All timestamps are system generated.',
    { align: 'left' }
  );

  doc.end();

  return new Promise((resolve, reject) => {
    writeStream.on('finish', resolve);
    writeStream.on('error', reject);
    doc.on('error', reject);
  });
}

// Looks up a permit by its public evidence token — never by internal id —
// and returns the already-rendered file's path, or null for an unknown/
// not-yet-generated token. The controller only ever streams what this
// returns; it never renders on request (the file was rendered once, at L2).
const resolveEvidenceByToken = async (token) => {
  const permit = await prisma.permitEntry.findUnique({ where: { evidence_token: token } });
  if (!permit) return null;

  const filePath = path.join(EVIDENCE_DIR, `${token}.pdf`);
  if (!fs.existsSync(filePath)) return null;

  return { filePath, permitId: permit.id };
};

module.exports = { streamPermitPdf, generateEvidencePackage, resolveEvidenceByToken };
