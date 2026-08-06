const path = require('path');
const fs = require('fs');
const winston = require('winston');

const enumerateErrorFormat = winston.format((info) => {
  if (info instanceof Error) {
    Object.assign(info, { message: info.stack });
  }
  return info;
});

// backend/logs/app.log — a real, project-local file (not a tool-managed
// scratch path) so it can be opened/tailed directly from a normal terminal
// or editor, independent of however the server process happens to be
// started. Colorized in the console (dev UX), plain text in the file (ANSI
// codes in a log file are just noise once you're not in a live terminal).
const logsDir = path.join(__dirname, '..', '..', 'logs');
if (!fs.existsSync(logsDir)) fs.mkdirSync(logsDir, { recursive: true });

const logger = winston.createLogger({
  level: process.env.NODE_ENV === 'development' ? 'debug' : 'info',
  format: winston.format.combine(
    enumerateErrorFormat(),
    winston.format.timestamp({ format: 'HH:mm:ss' }),
    winston.format.splat(),
    winston.format.printf(({ level, message, timestamp }) => `${timestamp} ${level}: ${message}`)
  ),
  transports: [
    new winston.transports.Console({
      stderrLevels: ['error'],
      format: winston.format.combine(
        process.env.NODE_ENV === 'development' ? winston.format.colorize() : winston.format.uncolorize(),
        winston.format.printf(({ level, message }) => `${level}: ${message}`)
      ),
    }),
    new winston.transports.File({
      filename: path.join(logsDir, 'app.log'),
      maxsize: 5 * 1024 * 1024, // 5MB — rotates rather than growing unbounded across a long dev session
      maxFiles: 3,
    }),
  ],
});

module.exports = logger;
