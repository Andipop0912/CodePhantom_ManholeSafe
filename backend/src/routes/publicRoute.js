const express = require('express');
const rateLimit = require('express-rate-limit');
const publicController = require('../controllers/publicController');

const router = express.Router();

// Apply rate limiting to public routes
const confirmLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // Limit each IP to 10 requests per `window` (here, per 15 minutes)
  message: { message: 'Too many confirmation attempts from this IP, please try again after 15 minutes' }
});

router.get('/permit/confirm/:token', confirmLimiter, publicController.getPermitPreview);
router.post('/permit/confirm/:token', confirmLimiter, publicController.confirmPermit);

// Escalation acknowledgement — :level is 'l1' or 'l2', matching which
// escalation tier's SMS the tapped link came from.
router.post('/escalation/:level/ack/:token', confirmLimiter, publicController.acknowledgeEscalation);

// Digital Evidence Package (L2 escalation) — a family member or emergency
// responder opens this straight from the family-alert SMS, unauthenticated.
// A separate, more generous limiter than confirmLimiter: this is a GET a
// person may reasonably reopen several times (checking back, re-sharing
// with someone else responding), not a one-shot confirm action.
const evidenceLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { message: 'Too many evidence report requests from this IP, please try again after 15 minutes' },
});
router.get('/evidence/:token', evidenceLimiter, publicController.getEvidencePdf);

module.exports = router;
