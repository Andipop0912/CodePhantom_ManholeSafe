require('dotenv').config();

const app = require('./src/app');
const logger = require('./src/config/logger');
const { startBackgroundJobs } = require('./src/jobs/timerJob');

const PORT = process.env.PORT || 5000;
const PPE_SERVICE_URL = process.env.PPE_SERVICE_URL || 'http://localhost:8000';

// One-shot, non-blocking check so "the PPE service isn't running" shows up
// as a loud line in the backend's own startup log instead of only as a
// per-permit warn buried in request logs (previously the only signal was
// ppe_verified silently coming back false on every single permit).
const checkPpeService = async () => {
  try {
    const res = await fetch(`${PPE_SERVICE_URL}/health`, { signal: AbortSignal.timeout(3000) });
    if (res.ok) {
      logger.info(`PPE detection service reachable at ${PPE_SERVICE_URL}`);
    } else {
      logger.warn(`PPE detection service at ${PPE_SERVICE_URL} responded with HTTP ${res.status}. PPE checks will fail until this is fixed.`);
    }
  } catch (error) {
    logger.warn(`PPE detection service unreachable at ${PPE_SERVICE_URL} (${error.message}). Every permit will show "PPE check failed" until ppe-service is started — see ppe-service/README.md.`);
  }
};

const server = app.listen(PORT, () => {
  logger.info(`Server listening on port ${PORT}`);
  startBackgroundJobs();

  if (process.env.NODE_ENV === 'production') {
    // PPE detection short-circuits before ever calling out to ppe-service
    // in production (see ppeDetectionService.detectPpe) — probing /health
    // here would just log a misleading "unreachable, every permit will
    // show PPE check failed" warning for a service production was never
    // going to call in the first place.
    logger.info('PPE detection disabled for production');
  } else {
    checkPpeService();
  }
});

const exitHandler = () => {
  if (server) {
    server.close(() => {
      logger.info('Server closed');
      process.exit(1);
    });
  } else {
    process.exit(1);
  }
};

const unexpectedErrorHandler = (error) => {
  logger.error(error);
  exitHandler();
};

process.on('uncaughtException', unexpectedErrorHandler);
process.on('unhandledRejection', unexpectedErrorHandler);

process.on('SIGTERM', () => {
  logger.info('SIGTERM received');
  if (server) {
    server.close();
  }
});
