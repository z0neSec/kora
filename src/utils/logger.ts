import winston from 'winston';
import chalk from 'chalk';
import path from 'path';
import fs from 'fs';

// Ensure logs directory exists
const logsDir = path.join(process.cwd(), 'logs');
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true });
}

/**
 * Custom format for console output with colors
 */
const consoleFormat = winston.format.printf(({ level, message, timestamp, ...meta }) => {
  const ts = chalk.gray(timestamp);
  let levelStr: string;
  
  switch (level) {
    case 'error':
      levelStr = chalk.red.bold('ERROR');
      break;
    case 'warn':
      levelStr = chalk.yellow.bold('WARN ');
      break;
    case 'info':
      levelStr = chalk.blue.bold('INFO ');
      break;
    case 'debug':
      levelStr = chalk.gray('DEBUG');
      break;
    default:
      levelStr = level.toUpperCase().padEnd(5);
  }
  
  const metaStr = Object.keys(meta).length > 0 
    ? chalk.gray(` ${JSON.stringify(meta)}`) 
    : '';
  
  return `${ts} ${levelStr} ${message}${metaStr}`;
});

/**
 * Create the logger instance
 */
export const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    winston.format.errors({ stack: true })
  ),
  transports: [
    // Console output with colors
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.timestamp({ format: 'HH:mm:ss' }),
        consoleFormat
      ),
    }),
    // File output for all logs
    new winston.transports.File({
      filename: path.join(logsDir, 'combined.log'),
      format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.json()
      ),
    }),
    // Separate file for errors
    new winston.transports.File({
      filename: path.join(logsDir, 'error.log'),
      level: 'error',
      format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.json()
      ),
    }),
  ],
});

/**
 * Log a rent reclaim event (for audit trail)
 */
export function logReclaimEvent(event: {
  action: 'scan' | 'reclaim' | 'skip';
  account: string;
  amount?: number;
  reason?: string;
  txSignature?: string;
}) {
  const reclaimLogger = winston.createLogger({
    format: winston.format.combine(
      winston.format.timestamp(),
      winston.format.json()
    ),
    transports: [
      new winston.transports.File({
        filename: path.join(logsDir, 'reclaim-audit.log'),
      }),
    ],
  });
  
  reclaimLogger.info('Reclaim Event', event);
}

/**
 * Utility to format SOL amounts
 */
export function formatSol(lamports: number): string {
  return (lamports / 1_000_000_000).toFixed(9) + ' SOL';
}

/**
 * Utility to format short addresses
 */
export function shortAddress(address: string): string {
  if (address.length <= 12) return address;
  return `${address.slice(0, 4)}...${address.slice(-4)}`;
}
