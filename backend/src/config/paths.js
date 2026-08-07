const path = require('path');

// Single source of truth for where uploaded photos and Digital Evidence
// Package PDFs live on disk. Previously each of upload.js, app.js, and
// pdfExportService.js independently hardcoded `path.join(__dirname,
// '../../uploads')` — three copies of the same assumption that "uploads"
// always sits inside the deployed source tree.
//
// That assumption breaks on Render: its web services have an ephemeral
// filesystem — anything written inside the app's own directory is wiped on
// every restart/redeploy/scale event. Render's persistent disk feature
// mounts a volume at an operator-chosen absolute path instead (e.g.
// /var/data), which is *not* inside the source tree. UPLOADS_DIR lets that
// absolute path be supplied via env without touching any code — unset (the
// default, correct for local dev and for Vercel-only/no-disk deployments),
// it falls back to the exact previous behavior.
const UPLOADS_DIR = process.env.UPLOADS_DIR
  ? path.resolve(process.env.UPLOADS_DIR)
  : path.join(__dirname, '../../uploads');

const EVIDENCE_DIR = path.join(UPLOADS_DIR, 'evidence');

module.exports = { UPLOADS_DIR, EVIDENCE_DIR };
