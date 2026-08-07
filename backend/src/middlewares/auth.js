const jwt = require('jsonwebtoken');
const logger = require('../config/logger');

const auth = (roles = []) => {
  return (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const token = authHeader.split(' ')[1];

    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      req.user = decoded;

      if (roles.length && !roles.includes(req.user.role)) {
        // A verified, non-expired token was rejected purely on role — the
        // token itself is fine, it's just not the role this route needs.
        // Previously this returned a bare "Forbidden" with no trace of why,
        // which is exactly what made this class of bug (wrong/stale session
        // token presented to a role-gated route) unprovable after the fact.
        // Log-only: response status/body are unchanged.
        logger.warn(
          `auth: 403 on ${req.method} ${req.originalUrl} — required role(s) [${roles.join(', ')}], got "${req.user.role}" (user id ${req.user.id})`
        );
        return res.status(403).json({ message: 'Forbidden' });
      }

      next();
    } catch (err) {
      return res.status(401).json({ message: 'Unauthorized' });
    }
  };
};

module.exports = auth;
