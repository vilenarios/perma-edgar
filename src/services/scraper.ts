import { EdgarClient, Filing, CompanySubmissions } from '../clients/edgar';
import { DuckDBService, ProcessedFiling } from './duckdb-database';
import { config } from '../config';
import { logger } from '../utils/logger';
import fs from 'fs/promises';
import path from 'path';
import { createReadStream } from 'fs';
import { Extract } from 'unzipper';

export class ScraperService {
  private edgar: EdgarClient;
  private db: DuckDBService;
  private isRunning: boolean = false;
  private stats = {
    processed: 0,
    downloaded: 0,
    failed: 0,
    skipped: 0,
    startTime: new Date(),
  };

  constructor() {
    this.edgar = new EdgarClient();
    this.db = new DuckDBService();
  }

  async scrapeBulk(limit?: number): Promise<void> {
    logger.info(`Starting bulk scrape of EDGAR database${limit ? ` (limited to ${limit} companies)` : ''}`);
    this.isRunning = true;
    this.resetStats();

    try {
      const bulkPath = path.join(config.storage.tempDir, 'submissions.zip');
      await fs.mkdir(config.storage.tempDir, { recursive: true });

      const exists = await fs.stat(bulkPath).catch(() => null);
      if (!exists) {
        logger.info('Downloading bulk submissions archive...');
        await this.edgar.downloadBulkSubmissions(bulkPath);
      } else {
        logger.info('Using existing bulk submissions archive');
      }

      logger.info('Extracting submissions archive...');
      const extractPath = path.join(config.storage.tempDir, 'submissions');
      await this.extractZip(bulkPath, extractPath);

      const files = await fs.readdir(extractPath);
      const jsonFiles = files.filter(f => f.endsWith('.json'));

      logger.info(`Found ${jsonFiles.length} company submission files`);

      const filesToProcess = limit ? Math.min(limit, jsonFiles.length) : jsonFiles.length;
      logger.info(`Processing ${filesToProcess} companies...`);

      for (let i = 0; i < filesToProcess; i++) {
        if (!this.isRunning) break;

        if (i % 100 === 0) {
          logger.info(`Progress: ${i}/${jsonFiles.length} companies processed`);
          this.logStats();
        }

        const filePath = path.join(extractPath, jsonFiles[i]);
        const data = await fs.readFile(filePath, 'utf-8');
        const submissions: CompanySubmissions = JSON.parse(data);

        await this.processCompanySubmissions(submissions);
      }

      logger.info('Bulk scrape completed');
      this.logStats();
    } catch (error) {
      logger.error('Bulk scrape failed:', error);
      throw error;
    } finally {
      this.isRunning = false;
    }
  }

  async scrapeIncremental(days: number = 7): Promise<void> {
    logger.info(`Starting incremental scrape for last ${days} days`);
    this.isRunning = true;
    this.resetStats();

    try {
      const startDate = new Date();
      startDate.setDate(startDate.getDate() - days);

      for (let d = 0; d < days; d++) {
        if (!this.isRunning) break;

        const date = new Date(startDate);
        date.setDate(date.getDate() + d);

        logger.info(`Processing ${date.toISOString().split('T')[0]}`);

        try {
          const index = await this.edgar.getDailyIndex(date);
          await this.processDailyIndex(index);
        } catch (error: any) {
          if (error.response?.status === 404) {
            logger.debug(`No index for ${date.toISOString().split('T')[0]} (weekend/holiday)`);
          } else {
            const errorMsg = error.message || error.toString();
            logger.error(`Failed to process ${date.toISOString().split('T')[0]}: ${errorMsg}`);
          }
        }
      }

      this.db.updateSyncDate(new Date());
      logger.info('Incremental scrape completed');
      this.logStats();
    } catch (error) {
      logger.error('Incremental scrape failed:', error);
      throw error;
    } finally {
      this.isRunning = false;
    }
  }

  async scrapeCompany(cik: string): Promise<void> {
    logger.info(`Scraping filings for CIK ${cik}`);
    this.isRunning = true;
    this.resetStats();

    try {
      const submissions = await this.edgar.getCompanySubmissions(cik);
      await this.processCompanySubmissions(submissions);

      logger.info(`Company scrape completed for ${submissions.name}`);
      this.logStats();
    } catch (error) {
      logger.error(`Failed to scrape company ${cik}:`, error);
      throw error;
    } finally {
      this.isRunning = false;
    }
  }

  private async processCompanySubmissions(submissions: CompanySubmissions): Promise<void> {
    this.db.saveCompany(submissions);

    const recent = submissions.filings.recent;
    const filingCount = recent.accessionNumber.length;

    for (let i = 0; i < filingCount; i++) {
      if (!this.isRunning) break;

      const filing: Filing = {
        cik: submissions.cik,
        companyName: submissions.name,
        formType: recent.form[i],
        filingDate: recent.filingDate[i],
        accessionNumber: recent.accessionNumber[i],
        primaryDocument: recent.primaryDocument[i],
        primaryDocDescription: recent.primaryDocDescription[i],
        reportDate: recent.reportDate?.[i],
        fileNumber: recent.fileNumber?.[i],
        items: recent.items?.[i],
        size: recent.size?.[i],
      };

      // Always try to get the full submission TXT file first
      const txtFiling = { ...filing };
      txtFiling.primaryDocument = filing.accessionNumber + '.txt';
      await this.processFiling(txtFiling);
    }
  }

  private async processDailyIndex(index: any): Promise<void> {
    const filings = index.directory?.item || [];

    for (const item of filings) {
      if (!this.isRunning) break;

      if (item.type === 'file' && item.name.endsWith('.txt')) {
        const parts = item.name.replace('.txt', '').split('-');
        if (parts.length === 3) {
          const filing: Filing = {
            cik: parts[0],
            companyName: '',
            formType: '',
            filingDate: new Date().toISOString().split('T')[0],
            accessionNumber: item.name.replace('.txt', ''),
            primaryDocument: item.name,
            primaryDocDescription: '',
          };

          // Always try to get the full submission TXT file first
      const txtFiling = { ...filing };
      txtFiling.primaryDocument = filing.accessionNumber + '.txt';
      await this.processFiling(txtFiling);
        }
      }
    }
  }

  private async processFiling(filing: Filing): Promise<void> {
    this.stats.processed++;

    if (!this.shouldProcessFiling(filing)) {
      this.stats.skipped++;
      return;
    }

    if (this.db.isProcessed(filing.accessionNumber)) {
      logger.debug(`Already processed: ${filing.accessionNumber}`);
      this.stats.skipped++;
      return;
    }

    try {
      let localPath: string;
      let primaryDocument = filing.primaryDocument;

      // Download the requested document (should be the full submission TXT)
      localPath = await this.edgar.downloadFiling(
        filing.cik,
        filing.accessionNumber,
        primaryDocument
      );

      const stat = await fs.stat(localPath);

      const processedFiling: ProcessedFiling = {
        accessionNumber: filing.accessionNumber,
        cik: filing.cik,
        companyName: filing.companyName,
        filingType: filing.formType,
        filingDate: filing.filingDate,
        reportDate: filing.reportDate,
        primaryDocument: primaryDocument,  // Use the actual downloaded document name
        localPath,
        fileSize: stat.size,
        downloadedAt: new Date().toISOString(),
        processedAt: new Date().toISOString(),
        status: 'downloaded',
      };

      this.db.markProcessed(processedFiling);
      this.stats.downloaded++;

      logger.debug(`Downloaded: ${filing.formType} - ${filing.companyName} - ${filing.filingDate}`);
    } catch (error: any) {
      logger.error(`Failed to process ${filing.accessionNumber}:`, error.message);

      const processedFiling: ProcessedFiling = {
        accessionNumber: filing.accessionNumber,
        cik: filing.cik,
        companyName: filing.companyName,
        filingType: filing.formType,
        filingDate: filing.filingDate,
        reportDate: filing.reportDate,
        primaryDocument: filing.primaryDocument,
        processedAt: new Date().toISOString(),
        status: 'failed',
        errorMessage: error.message,
      };

      this.db.markProcessed(processedFiling);
      this.stats.failed++;
    }
  }

  private shouldProcessFiling(filing: Filing): boolean {
    if (!config.scraper.filingTypes.includes(filing.formType)) {
      return false;
    }

    if (config.scraper.startDate) {
      const startDate = new Date(config.scraper.startDate);
      const filingDate = new Date(filing.filingDate);
      if (filingDate < startDate) return false;
    }

    if (config.scraper.endDate) {
      const endDate = new Date(config.scraper.endDate);
      const filingDate = new Date(filing.filingDate);
      if (filingDate > endDate) return false;
    }

    return true;
  }

  private async extractZip(zipPath: string, outputPath: string): Promise<void> {
    await fs.mkdir(outputPath, { recursive: true });

    return new Promise((resolve, reject) => {
      createReadStream(zipPath)
        .pipe(Extract({ path: outputPath }))
        .on('close', resolve)
        .on('error', reject);
    });
  }

  private resetStats(): void {
    this.stats = {
      processed: 0,
      downloaded: 0,
      failed: 0,
      skipped: 0,
      startTime: new Date(),
    };
  }

  private logStats(): void {
    const elapsed = (new Date().getTime() - this.stats.startTime.getTime()) / 1000;
    const rate = this.stats.processed / elapsed || 0;

    logger.info(`Stats: Processed=${this.stats.processed}, Downloaded=${this.stats.downloaded}, Failed=${this.stats.failed}, Skipped=${this.stats.skipped}, Rate=${rate.toFixed(2)}/sec`);
  }

  async retryFailed(): Promise<void> {
    logger.info('Retrying failed filings');
    this.db.retryFailed();

    const failed = this.db.getFailedFilings(1000);
    logger.info(`Found ${failed.length} failed filings to retry`);

    for (const filing of failed) {
      await this.processFiling({
        cik: filing.cik,
        companyName: filing.companyName,
        formType: filing.filingType,
        filingDate: filing.filingDate,
        accessionNumber: filing.accessionNumber,
        primaryDocument: filing.primaryDocument,
        primaryDocDescription: '',
        reportDate: filing.reportDate,
      });
    }
  }

  stop(): void {
    logger.info('Stopping scraper...');
    this.isRunning = false;
    this.edgar.pause();
  }

  async close(): Promise<void> {
    await this.edgar.close();
    this.db.close();
  }
}