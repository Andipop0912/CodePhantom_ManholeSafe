const PDFDocument = require('pdfkit');
const prisma = require('../config/db');
const { getContractorComplianceScore } = require('./complianceScoreService');

const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { dateStyle: 'medium' }) : 'N/A');
const fmtDateTime = (d) => new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

// Renders and pipes the certificate directly to `res` — same
// streaming-response pattern pdfExportService.js uses for the permit audit
// PDF, and the same row()/heading()/rule() layout helpers (one doc.text()
// call per row, advancing off pdfkit's own cursor via moveDown() rather than
// hand-computed y coordinates — see pdfExportService.js's comment on why a
// two-call-per-row layout produced overlapping/truncated output).
const streamComplianceCertificate = async (contractorId, res) => {
  const contractor = await prisma.contractor.findUnique({ where: { id: contractorId } });
  if (!contractor) {
    throw new Error('Contractor not found.');
  }

  const { score, counts } = await getContractorComplianceScore(contractorId);

  // Date range = the span of work orders the score was actually computed
  // over, so the certificate is honest about what period it covers rather
  // than implying "all time" with no anchor.
  const dateRange = await prisma.workOrder.aggregate({
    where: { contractor_id: contractorId },
    _min: { created_at: true },
    _max: { created_at: true },
  });

  const doc = new PDFDocument({ size: 'A4', margin: 50 });

  const safeName = contractor.name.replace(/[^a-z0-9]+/gi, '-');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="compliance-certificate-${safeName}.pdf"`);
  doc.pipe(res);

  doc.fontSize(18).font('Helvetica-Bold').fillColor('#111').text('ManholeSafe — Contractor Compliance Certificate');
  doc.fontSize(10).font('Helvetica').fillColor('#555').text(`Generated ${fmtDateTime(new Date())}`);
  doc.moveDown(0.8);
  rule(doc);

  heading(doc, 'Contractor');
  row(doc, 'Name', contractor.sub_contractor_name ? `${contractor.name} / ${contractor.sub_contractor_name}` : contractor.name);
  row(
    doc,
    'Date range',
    dateRange._min.created_at
      ? `${fmtDate(dateRange._min.created_at)} – ${fmtDate(dateRange._max.created_at)}`
      : 'No work orders on file'
  );

  heading(doc, 'Compliance score');
  const scoreColor = score == null ? '#888' : score >= 80 ? '#0a7d1f' : score >= 50 ? '#c98500' : '#c1473f';
  doc.fontSize(32).font('Helvetica-Bold').fillColor(scoreColor).text(score == null ? 'No data yet' : `${score}%`);
  doc.moveDown(0.5);

  heading(doc, 'Component counts');
  row(doc, 'Clean (closed, never escalated)', String(counts.clean));
  row(doc, 'Escalated (L1/L2 alert sent, any time)', String(counts.escalated));
  row(doc, 'Unconfirmed (worker never confirmed exit)', String(counts.unconfirmed));
  row(doc, 'Never entered (no permit ever opened)', String(counts.never_entered));
  row(doc, 'Total counted toward score', String(counts.total));

  heading(doc, 'Formula');
  doc.fontSize(10).font('Helvetica').fillColor('#000').text(
    'score = clean / (clean + escalated + unconfirmed + never_entered) x 100.',
    { lineGap: 2 }
  );
  doc.moveDown(0.3);
  doc.fontSize(9).font('Helvetica').fillColor('#333').text(
    'A permit counts as "clean" only if it closed with no Level 1 (supervisor) or ' +
      'Level 2 (nodal officer) escalation SMS ever sent for it — including permits later ' +
      'closed manually by an admin after an escalation, which still count as escalated, ' +
      'not clean. Permits still in progress or awaiting worker confirmation are excluded ' +
      'entirely, since their outcome is not yet known.',
    { lineGap: 2 }
  );

  doc.end();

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

function row(doc, label, value) {
  doc.fontSize(10).font('Helvetica-Bold').fillColor('#333');
  doc.text(`${label}:  `, { continued: true });
  doc.font('Helvetica').fillColor('#000').text(String(value));
  doc.moveDown(0.25);
}

module.exports = { streamComplianceCertificate };
