import axios, { AxiosInstance } from 'axios';
import PQueue from 'p-queue';
import { config } from '../config';
import fs from 'fs/promises';
import path from 'path';
import { createWriteStream } from 'fs';
import { pipeline } from 'stream/promises';
import { logger } from '../utils/logger';

export interface Filing {
  cik: string;
  companyName: string;
  formType: string;
  filingDate: string;
  accessionNumber: string;
  primaryDocument: string;
  primaryDocDescription: string;
  reportDate?: string;
  fileNumber?: string;
  items?: string;
  size?: number;
}

export interface CompanySubmissions {
  cik: string;
  entityType: string;
  sic?: string;
  sicDescription?: string;
  name: string;
  tickers?: string[];
  exchanges?: string[];
  ein?: string;
  description?: string;
  website?: string;
  filings: {
    recent: {
      accessionNumber: string[];
      filingDate: string[];
      reportDate: string[];
      acceptanceDateTime: string[];
      act: string[];
      form: string[];
      fileNumber: string[];
      filmNumber: string[];
      items: string[];
      size: number[];
      isXBRL: number[];
      isInlineXBRL: number[];
      primaryDocument: string[];
      primaryDocDescription: string[];
    };
    files?: Array<{
      name: string;
      filingCount: number;
      filingFrom: string;
      filingTo: string;
    }>;
  };
}

export class EdgarClient {
  private client: AxiosInstance;
  private queue: PQueue;

  constructor() {
    this.client = axios.create({
      baseURL: config.edgar.baseUrl,
      timeout: config.edgar.requestTimeout,
      headers: {
        'User-Agent': config.edgar.userAgent,
        'Accept': 'application/json, text/html, application/xml',
        'Accept-Encoding': 'gzip, deflate',
      },
    });

    this.queue = new PQueue({
      concurrency: config.processing.concurrency,
      interval: 1000,
      intervalCap: config.edgar.rateLimit,
    });

    this.setupInterceptors();
  }

  private setupInterceptors(): void {
    this.client.interceptors.response.use(
      response => response,
      async error => {
        const { response, config: reqConfig } = error;

        if (!reqConfig || !reqConfig.retry) {
          reqConfig.retry = 0;
        }

        if (reqConfig.retry >= config.processing.retryAttempts) {
          return Promise.reject(error);
        }

        if (response?.status === 403) {
          logger.warn('Rate limit hit, backing off...');
          await this.delay(10000);
        } else if (response?.status === 503 || error.code === 'ECONNRESET') {
          await this.delay(reqConfig.retry * 2000);
        } else {
          return Promise.reject(error);
        }

        reqConfig.retry++;
        return this.client(reqConfig);
      }
    );
  }

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async getCompanySubmissions(cik: string): Promise<CompanySubmissions> {
    return this.queue.add(async () => {
      const paddedCik = cik.padStart(10, '0');
      const url = `${config.edgar.dataUrl}/submissions/CIK${paddedCik}.json`;

      logger.debug(`Fetching submissions for CIK ${paddedCik}`);
      const response = await this.client.get<CompanySubmissions>(url);
      return response.data;
    }) as Promise<CompanySubmissions>;
  }

  async downloadBulkSubmissions(outputPath: string): Promise<void> {
    await this.queue.add(async () => {
      const url = `${config.edgar.baseUrl}/Archives/edgar/daily-index/bulkdata/submissions.zip`;

      logger.info('Downloading bulk submissions archive...');
      const response = await this.client.get(url, {
        responseType: 'stream',
        timeout: 0,
      });

      await fs.mkdir(path.dirname(outputPath), { recursive: true });
      const writer = createWriteStream(outputPath);
      await pipeline(response.data, writer);

      logger.info(`Bulk submissions saved to ${outputPath}`);
    });
  }

  async getDailyIndex(date: Date): Promise<any> {
    return this.queue.add(async () => {
      const year = date.getFullYear();
      const quarter = Math.ceil((date.getMonth() + 1) / 3);
      const dateStr = date.toISOString().split('T')[0].replace(/-/g, '');

      // Try JSON format first, then fall back to idx format
      const jsonUrl = `${config.edgar.baseUrl}/Archives/edgar/daily-index/${year}/QTR${quarter}/master.${dateStr}.json`;
      const idxUrl = `${config.edgar.baseUrl}/Archives/edgar/daily-index/${year}/QTR${quarter}/master.${dateStr}.idx`;

      logger.debug(`Fetching daily index for ${dateStr}`);

      try {
        const response = await this.client.get(jsonUrl);
        return response.data;
      } catch (error: any) {
        if (error.response?.status === 404) {
          // Try the .idx format and parse it
          const idxResponse = await this.client.get(idxUrl, { responseType: 'text' });
          return this.parseIdxFile(idxResponse.data);
        }
        throw error;
      }
    });
  }

  private parseIdxFile(idxContent: string): any {
    const lines = idxContent.split('\n');
    const filings: any[] = [];

    // Skip header lines until we find the data separator
    let dataStartIndex = lines.findIndex(line => line.includes('--------'));
    if (dataStartIndex === -1) return { directory: { item: [] } };

    for (let i = dataStartIndex + 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;

      // IDX format: CIK|Company Name|Form Type|Date Filed|Filename
      const parts = line.split('|');
      if (parts.length >= 5) {
        const filename = parts[4].trim();
        const accessionNumber = filename.split('/').pop()?.replace('.txt', '') || '';

        filings.push({
          type: 'file',
          name: accessionNumber + '.txt',
          cik: parts[0].trim(),
          companyName: parts[1].trim(),
          formType: parts[2].trim(),
          filingDate: parts[3].trim(),
          filename: filename
        });
      }
    }

    return { directory: { item: filings } };
  }

  async downloadFiling(cik: string, accessionNumber: string, fileName: string): Promise<string> {
    return this.queue.add(async () => {
      const paddedCik = cik.padStart(10, '0');
      const accessionFlat = accessionNumber.replace(/-/g, '');
      const url = `${config.edgar.baseUrl}/Archives/edgar/data/${paddedCik.replace(/^0+/, '')}/${accessionFlat}/${fileName}`;

      const outputPath = path.join(
        config.storage.downloadDir,
        paddedCik,
        accessionFlat,
        fileName
      );

      await fs.mkdir(path.dirname(outputPath), { recursive: true });

      const existingFile = await fs.stat(outputPath).catch(() => null);
      if (existingFile) {
        logger.debug(`Filing already exists: ${outputPath}`);
        return outputPath;
      }

      logger.debug(`Downloading filing: ${fileName}`);
      const response = await this.client.get(url, {
        responseType: 'stream',
      });

      const writer = createWriteStream(outputPath);
      await pipeline(response.data, writer);

      logger.info(`Filing saved: ${outputPath}`);
      return outputPath;
    }) as Promise<string>;
  }

  async downloadFilingWithFormats(cik: string, accessionNumber: string, fileName: string): Promise<string[]> {
    const paths: string[] = [];

    // Download original HTML
    const htmlPath = await this.downloadFiling(cik, accessionNumber, fileName);
    paths.push(htmlPath);

    // Try to download TXT version (usually available)
    try {
      const txtFileName = fileName.replace(/\.(htm|html)$/i, '.txt');
      const txtPath = await this.downloadFiling(cik, accessionNumber, txtFileName);
      paths.push(txtPath);
    } catch (error) {
      logger.debug(`No TXT version available for ${fileName}`);
    }

    // Try to download the full submission TXT file (contains all documents)
    try {
      const fullSubmission = accessionNumber + '.txt';
      const fullPath = await this.downloadFiling(cik, accessionNumber, fullSubmission);
      paths.push(fullPath);
    } catch (error) {
      logger.debug(`No full submission file for ${accessionNumber}`);
    }

    return paths;
  }

  async searchFilings(params: {
    cik?: string;
    formType?: string;
    startDate?: string;
    endDate?: string;
  }): Promise<Filing[]> {
    return this.queue.add(async () => {
      const searchParams = new URLSearchParams();

      if (params.cik) searchParams.append('CIK', params.cik.padStart(10, '0'));
      if (params.formType) searchParams.append('type', params.formType);
      if (params.startDate) searchParams.append('datea', params.startDate.replace(/-/g, ''));
      if (params.endDate) searchParams.append('dateb', params.endDate.replace(/-/g, ''));

      const url = `${config.edgar.baseUrl}/cgi-bin/browse-edgar?${searchParams.toString()}&output=json`;

      logger.debug(`Searching filings with params: ${searchParams.toString()}`);
      const response = await this.client.get(url);

      return this.parseSearchResults(response.data);
    }) as Promise<Filing[]>;
  }

  private parseSearchResults(data: any): Filing[] {
    const filings: Filing[] = [];

    if (data.filings?.recent) {
      const recent = data.filings.recent;
      for (let i = 0; i < recent.accessionNumber.length; i++) {
        filings.push({
          cik: data.cik,
          companyName: data.name,
          formType: recent.form[i],
          filingDate: recent.filingDate[i],
          accessionNumber: recent.accessionNumber[i],
          primaryDocument: recent.primaryDocument[i],
          primaryDocDescription: recent.primaryDocDescription[i],
          reportDate: recent.reportDate[i],
          fileNumber: recent.fileNumber[i],
          items: recent.items[i],
          size: recent.size[i],
        });
      }
    }

    return filings;
  }

  getQueueStats() {
    return {
      size: this.queue.size,
      pending: this.queue.pending,
      isPaused: this.queue.isPaused,
    };
  }

  pause(): void {
    this.queue.pause();
    logger.info('Edgar client queue paused');
  }

  resume(): void {
    this.queue.start();
    logger.info('Edgar client queue resumed');
  }

  async close(): Promise<void> {
    await this.queue.onIdle();
    this.queue.clear();
    logger.info('Edgar client closed');
  }
}