import dotenv from 'dotenv';
import { z } from 'zod';
import path from 'path';

dotenv.config();

const configSchema = z.object({
  edgar: z.object({
    baseUrl: z.string().default('https://www.sec.gov'),
    dataUrl: z.string().default('https://data.sec.gov'),
    userAgent: z.string().min(1),
    rateLimit: z.number().default(8),
    requestTimeout: z.number().default(30000),
  }),
  storage: z.object({
    databasePath: z.string().default('./data/edgar.db'),
    downloadDir: z.string().default('./data/filings'),
    tempDir: z.string().default('./data/temp'),
  }),
  processing: z.object({
    concurrency: z.number().default(5),
    batchSize: z.number().default(100),
    retryAttempts: z.number().default(3),
    retryDelay: z.number().default(1000),
  }),
  scraper: z.object({
    mode: z.enum(['local', 'arweave']).default('local'),
    filingTypes: z.array(z.string()).default(['10-K', '10-Q', '8-K', 'DEF 14A', '20-F', 'S-1']),
    startDate: z.string().optional(),
    endDate: z.string().optional(),
  }),
  logging: z.object({
    level: z.enum(['error', 'warn', 'info', 'debug']).default('info'),
    dir: z.string().default('./logs'),
  }),
});

export type Config = z.infer<typeof configSchema>;

const rawConfig = {
  edgar: {
    baseUrl: process.env.EDGAR_BASE_URL,
    dataUrl: process.env.EDGAR_DATA_URL,
    userAgent: process.env.EDGAR_USER_AGENT || 'DefaultCompany admin@example.com',
    rateLimit: parseInt(process.env.EDGAR_RATE_LIMIT || '8'),
    requestTimeout: parseInt(process.env.EDGAR_REQUEST_TIMEOUT || '30000'),
  },
  storage: {
    databasePath: process.env.DATABASE_PATH || './data/edgar.db',
    downloadDir: process.env.DOWNLOAD_DIR || './data/filings',
    tempDir: process.env.TEMP_DIR || './data/temp',
  },
  processing: {
    concurrency: parseInt(process.env.PROCESSING_CONCURRENCY || '5'),
    batchSize: parseInt(process.env.PROCESSING_BATCH_SIZE || '100'),
    retryAttempts: parseInt(process.env.PROCESSING_RETRY_ATTEMPTS || '3'),
    retryDelay: parseInt(process.env.PROCESSING_RETRY_DELAY || '1000'),
  },
  scraper: {
    mode: (process.env.SCRAPER_MODE || 'local') as 'local' | 'arweave',
    filingTypes: process.env.FILING_TYPES?.split(',') || ['10-K', '10-Q', '8-K', 'DEF 14A', '20-F', 'S-1'],
    startDate: process.env.START_DATE,
    endDate: process.env.END_DATE,
  },
  logging: {
    level: (process.env.LOG_LEVEL || 'info') as 'error' | 'warn' | 'info' | 'debug',
    dir: process.env.LOG_DIR || './logs',
  },
};

export const config = configSchema.parse(rawConfig);

export const getFilingPath = (cik: string, accessionNumber: string, fileName: string): string => {
  const cikPadded = cik.padStart(10, '0');
  const accessionFlat = accessionNumber.replace(/-/g, '');
  return path.join(config.storage.downloadDir, cikPadded, accessionFlat, fileName);
};