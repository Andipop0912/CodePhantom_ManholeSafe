const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const prisma = require('../config/db');
const { calculateDistance } = require('../utils/gps');

const LOCATION_THRESHOLD = parseInt(process.env.LOCATION_THRESHOLD_METERS) || 40;
const UPLOADS_DIR = path.join(__dirname, '../../uploads');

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

module.exports = { streamPermitPdf };
