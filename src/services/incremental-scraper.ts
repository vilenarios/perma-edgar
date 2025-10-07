import { EdgarClient, CompanySubmissions } from '../clients/edgar';
import { DuckDBService, ProcessedFiling } from './duckdb-database';
import { config } from '../config';
import { logger } from '../utils/logger';
import fs from 'fs/promises';
import path from 'path';

export class IncrementalScraper {
  private edgar: EdgarClient;
  private db: DuckDBService;

  constructor() {
    this.edgar = new EdgarClient();
    this.db = new DuckDBService();
  }

  /**
   * Use the bulk submissions.zip file to find recent filings
   * This avoids the 403 errors from daily index files
   */
  async scrapeRecentFilings(days: number = 7): Promise<void> {
    logger.info(`Starting incremental scrape for last ${days} days`);

    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - days);
    const cutoffStr = cutoffDate.toISOString().split('T')[0];

    try {
      // Download the bulk submissions file
      const bulkPath = path.join(config.storage.tempDir, 'submissions.zip');
      await fs.mkdir(config.storage.tempDir, { recursive: true });

      const exists = await fs.stat(bulkPath).catch(() => null);
      const fileAge = exists ? (Date.now() - exists.mtime.getTime()) / (1000 * 60 * 60) : Infinity;

      // Re-download if file is older than 24 hours
      if (!exists || fileAge > 24) {
        logger.info('Downloading fresh bulk submissions archive...');
        await this.edgar.downloadBulkSubmissions(bulkPath);
      } else {
        logger.info('Using cached bulk submissions archive');
      }

      // Extract and process
      logger.info('Processing recent filings...');
      const extractPath = path.join(config.storage.tempDir, 'submissions');

      // Use streaming to process files without extracting all
      const { Extract } = await import('unzipper');
      const { createReadStream } = await import('fs');

      let processedCount = 0;
      let downloadedCount = 0;

      await new Promise((resolve, reject) => {
        createReadStream(bulkPath)
          .pipe(Extract({ path: extractPath }))
          .on('entry', async (entry: any) => {
            if (entry.path.endsWith('.json')) {
              try {
                const data = await entry.buffer();
                const submissions: CompanySubmissions = JSON.parse(data.toString());

                // Process only recent filings
                const recentCount = await this.processRecentSubmissions(submissions, cutoffStr);
                if (recentCount > 0) {
                  processedCount++;
                  downloadedCount += recentCount;

                  if (processedCount % 100 === 0) {
                    logger.info(`Progress: ${processedCount} companies, ${downloadedCount} filings downloaded`);
                  }
                }
              } catch (error) {
                logger.error(`Failed to process ${entry.path}:`, error);
              }
            }
            entry.autodrain();
          })
          .on('close', resolve)
          .on('error', reject);
      });

      this.db.updateSyncDate(new Date());
      logger.info(`Incremental scrape completed: ${downloadedCount} new filings downloaded`);

      // Export to Parquet
      const parquetPath = this.db.exportDateRangeToParquet(cutoffStr, new Date().toISOString().split('T')[0]);
      logger.info(`Exported recent filings to: ${parquetPath}`);

    } catch (error) {
      logger.error('Incremental scrape failed:', error);
      throw error;
    } finally {
      this.db.close();
      await this.edgar.close();
    }
  }

  private async processRecentSubmissions(submissions: CompanySubmissions, cutoffDate: string): Promise<number> {
    const recent = submissions.filings.recent;
    let downloadedCount = 0;

    for (let i = 0; i < recent.filingDate.length; i++) {
      const filingDate = recent.filingDate[i];

      // Skip if older than cutoff
      if (filingDate < cutoffDate) continue;

      // Skip if not a target filing type
      if (!config.scraper.filingTypes.includes(recent.form[i])) continue;

      const accessionNumber = recent.accessionNumber[i];

      // Skip if already processed
      if (this.db.isProcessed(accessionNumber)) continue;

      try {
        // Convert HTML filename to TXT
        let primaryDoc = recent.primaryDocument[i];
        if (primaryDoc.endsWith('.htm') || primaryDoc.endsWith('.html')) {
          primaryDoc = primaryDoc.replace(/\.(htm|html)$/i, '.txt');
        }

        const localPath = await this.edgar.downloadFiling(
          submissions.cik,
          accessionNumber,
          primaryDoc
        );

        const stat = await fs.stat(localPath);

        const filing: ProcessedFiling = {
          accessionNumber,
          cik: submissions.cik,
          companyName: submissions.name,
          filingType: recent.form[i],
          filingDate: filingDate,
          reportDate: recent.reportDate?.[i],
          primaryDocument: primaryDoc,
          localPath,
          fileSize: stat.size,
          downloadedAt: new Date().toISOString(),
          processedAt: new Date().toISOString(),
          status: 'downloaded',
        };

        this.db.markProcessed(filing);
        downloadedCount++;

        logger.debug(`Downloaded: ${recent.form[i]} - ${submissions.name} - ${filingDate}`);
      } catch (error: any) {
        logger.error(`Failed to download ${accessionNumber}: ${error.message}`);

        const filing: ProcessedFiling = {
          accessionNumber,
          cik: submissions.cik,
          companyName: submissions.name,
          filingType: recent.form[i],
          filingDate: filingDate,
          reportDate: recent.reportDate?.[i],
          primaryDocument: recent.primaryDocument[i],
          processedAt: new Date().toISOString(),
          status: 'failed',
          errorMessage: error.message,
        };

        this.db.markProcessed(filing);
      }
    }

    return downloadedCount;
  }

  /**
   * Alternative: Scrape specific companies for recent updates
   */
  async scrapeCompanyList(ciks: string[], days: number = 30): Promise<void> {
    logger.info(`Scraping ${ciks.length} companies for last ${days} days`);

    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - days);
    const cutoffStr = cutoffDate.toISOString().split('T')[0];

    for (const cik of ciks) {
      try {
        logger.info(`Fetching submissions for ${cik}`);
        const submissions = await this.edgar.getCompanySubmissions(cik);
        await this.processRecentSubmissions(submissions, cutoffStr);
      } catch (error) {
        logger.error(`Failed to scrape company ${cik}:`, error);
      }
    }

    this.db.close();
    await this.edgar.close();
  }
}