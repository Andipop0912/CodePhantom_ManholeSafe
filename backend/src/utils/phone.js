// Phone numbers enter this system from several places that don't agree on
// format: a supervisor's seeded login number is stored E.164 ("+919321814739"),
// while a worker number is typed on-device by a supervisor in a hurry and may
// arrive as "9321814739", "09321814739", or "+91 93218 14739". Comparing those
// as raw strings silently fails — which matters, because two safety rules are
// built on phone equality (a supervisor must not sign a worker in under their
// own number, and one worker must not hold two open permits at once). Both
// rules are only as good as this comparison.
//
// Deliberately not a full E.164 parser (no libphonenumber dependency): this
// reduces a number to its last 10 significant digits, which is the subscriber
// number for India (the only region this deployment serves) and is stable
// across the +91 / 0 / bare-10-digit variants above.
const normalizePhone = (phone) => {
  if (phone == null) return null;
  const digits = String(phone).replace(/\D/g, '');
  if (digits.length < 10) return null;
  return digits.slice(-10);
};

// True only when both numbers are parseable AND identical. A null (unparseable)
// input never compares equal — including to another null — so a malformed
// number can't accidentally satisfy an equality check that gates a safety rule.
const isSamePhone = (a, b) => {
  const normA = normalizePhone(a);
  const normB = normalizePhone(b);
  return normA !== null && normB !== null && normA === normB;
};

module.exports = { normalizePhone, isSamePhone };
