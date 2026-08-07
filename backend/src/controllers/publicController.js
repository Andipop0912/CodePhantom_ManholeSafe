const publicService = require('../services/publicService');
const pdfExportService = require('../services/pdfExportService');

const confirmPermit = async (req, res, next) => {
  try {
    const { token } = req.params;
    // Optional worker-device coordinates. Absent body / absent coords is a
    // normal case (worker denied location), not an error — the service records
    // it as worker_confirm_location_missing and still confirms.
    const { lat, lng } = req.body || {};
    const result = await publicService.confirmPermit(token, { lat, lng });
    res.json(result);
  } catch (error) {
    if (error.message.includes('Invalid or expired')) {
      res.status(401).json({ message: error.message });
    } else if (error.message.includes('already been confirmed')) {
      res.status(409).json({ message: error.message });
    } else if (error.message.includes('not found')) {
      res.status(404).json({ message: error.message });
    } else {
      res.status(400).json({ message: error.message });
    }
  }
};

const getPermitPreview = async (req, res, next) => {
  try {
    const { token } = req.params;
    const result = await publicService.getPermitPreview(token);
    res.json(result);
  } catch (error) {
    if (error.alreadyConfirmed) {
      res.status(409).json({
        message: error.message,
        confirmed_at: error.confirmedAt,
      });
    } else if (
      error.message.includes('Invalid or expired') ||
      error.message.includes('Invalid confirmation token')
    ) {
      res.status(401).json({ message: error.message });
    } else if (error.message.includes('not found')) {
      res.status(404).json({ message: error.message });
    } else {
      res.status(400).json({ message: error.message });
    }
  }
};

const acknowledgeEscalation = async (req, res, next) => {
  try {
    const { level, token } = req.params;
    const result = await publicService.acknowledgeEscalation(level, token);
    res.json(result);
  } catch (error) {
    if (error.alreadyAcked) {
      res.status(409).json({
        message: error.message,
        acked_at: error.ackedAt,
        acked_by: error.ackedBy,
      });
    } else if (
      error.message.includes('Invalid acknowledgement link') ||
      error.message.includes('Invalid escalation level')
    ) {
      res.status(401).json({ message: error.message });
    } else {
      res.status(400).json({ message: error.message });
    }
  }
};

const triggerSos = async (req, res, next) => {
  try {
    const { token } = req.params;
    const result = await publicService.triggerSos(token);
    res.json(result);
  } catch (error) {
    if (error.message.includes('Invalid SOS link')) {
      res.status(401).json({ message: error.message });
    } else if (error.message.includes('no longer active')) {
      res.status(409).json({ message: error.message });
    } else {
      res.status(400).json({ message: error.message });
    }
  }
};

// Public Evidence PDF endpoint
const getEvidencePdf = async (req, res, next) => {
  try {
    const { token } = req.params;

    const evidence = await pdfExportService.resolveEvidenceByToken(token);

    if (!evidence) {
      return res.status(404).json({
        message: 'Evidence report not found.',
      });
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      'inline; filename="evidence-of-work.pdf"'
    );

    res.sendFile(evidence.filePath, (err) => {
      if (err) {
        return next(err);
      }
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  confirmPermit,
  getPermitPreview,
  acknowledgeEscalation,
  triggerSos,
  getEvidencePdf,
};