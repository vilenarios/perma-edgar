import winston from 'winston';
import path from 'path';
import fs from 'fs';
import { config } from '../config';

if (!fs.existsSync(config.logging.dir)) {
  fs.mkdirSync(config.logging.dir, { recursive: true });
}

const logFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  winston.format.errors({ stack: true }),
  winston.format.printf(({ timestamp, level, message, stack, ...meta }) => {
    let log = `${timestamp} [${level.toUpperCase()}]: ${message}`;
    if (stack) {
      log += `\n${stack}`;
    } else if (Object.keys(meta).length > 0) {
      try {
        // Safely stringify, avoiding circular references
        const safeStringify = (obj: any) => {
          const cache = new Set();
          return JSON.stringify(obj, (_key, value) => {
            if (typeof value === 'object' && value !== null) {
              if (cache.has(value)) return '[Circular]';
              cache.add(value);
            }
            return value;
          });
        };
        log += ` ${safeStringify(meta)}`;
      } catch (e) {
        log += ` [Could not serialize metadata]`;
      }
    }
    return log;
  })
);

export const logger = winston.createLogger({
  level: config.logging.level,
  format: logFormat,
  transports: [
    new winston.transports.File({
      filename: path.join(config.logging.dir, 'error.log'),
      level: 'error',
    }),
    new winston.transports.File({
      filename: path.join(config.logging.dir, 'combined.log'),
    }),
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.simple()
      ),
    }),
  ],
});

export const scraperLogger = logger.child({ module: 'scraper' });
export const dbLogger = logger.child({ module: 'database' });
export const apiLogger = logger.child({ module: 'api' });