#!/usr/bin/env node

import { Command } from 'commander';
import { ScraperService } from './services/scraper';
import { DuckDBService } from './services/duckdb-database';
import { logger } from './utils/logger';
import { config } from './config';
import chalk from 'chalk';
import path from 'path';
import fs from 'fs';

const program = new Command();

program
  .name('edgar-scraper')
  .description('SEC EDGAR filing scraper')
  .version('1.0.0');

program
  .command('scrape')
  .description('Scrape EDGAR filings')
  .option('-f, --full', 'Download full bulk archive')
  .option('-i, --incremental [days]', 'Incremental scrape for N days')
  .option('-c, --company <cik>', 'Scrape specific company by CIK')
  .option('--companies <file>', 'Scrape list of companies from file')
  .option('--limit <number>', 'Limit number of companies for full scrape', '100')
  .option('--from <date>', 'Start date (YYYY-MM-DD)')
  .option('--to <date>', 'End date (YYYY-MM-DD)')
  .option('--types <types>', 'Comma-separated filing types', '10-K,10-Q,8-K')
  .action(async (options) => {
    const scraper = new ScraperService();

    process.on('SIGINT', () => {
      logger.info('Received SIGINT, shutting down gracefully...');
      scraper.stop();
      process.exit(0);
    });

    try {
      if (options.full) {
        const limit = parseInt(options.limit);
        console.log(chalk.blue(`Starting bulk scrape (limited to ${limit} companies)...`));
        console.log(chalk.yellow('This may take several hours. Press Ctrl+C to stop.'));
        await scraper.scrapeBulk(limit);
      } else if (options.company) {
        console.log(chalk.blue(`Scraping company CIK: ${options.company}`));
        await scraper.scrapeCompany(options.company);
      } else if (options.companies) {
        const ciks = fs.readFileSync(options.companies, 'utf-8')
          .split('\n')
          .map(line => line.trim())
          .filter(line => line && !line.startsWith('#'));
        console.log(chalk.blue(`Scraping ${ciks.length} companies from file`));
        for (const cik of ciks) {
          console.log(chalk.cyan(`Scraping ${cik}...`));
          await scraper.scrapeCompany(cik);
        }
      } else {
        const days = parseInt(options.incremental) || 7;
        console.log(chalk.blue(`Starting incremental scrape for last ${days} days`));

        // Use the new incremental scraper that uses bulk data
        const { IncrementalScraper } = await import('./services/incremental-scraper');
        const incrementalScraper = new IncrementalScraper();
        await incrementalScraper.scrapeRecentFilings(days);
      }

      console.log(chalk.green('✓ Scraping completed successfully'));
    } catch (error) {
      console.error(chalk.red('✗ Scraping failed:'), error);
      process.exit(1);
    } finally {
      await scraper.close();
    }
  });

program
  .command('stats')
  .description('Display database statistics')
  .action(() => {
    const db = new DuckDBService();
    const stats = db.getStats();

    console.log(chalk.cyan('\n📊 EDGAR Scraper Statistics'));
    console.log(chalk.cyan('═══════════════════════════════════════'));
    console.log(chalk.white(`Total Filings: ${stats.total_filings}`));
    console.log(chalk.green(`Downloaded: ${stats.downloaded}`));
    console.log(chalk.red(`Failed: ${stats.failed}`));
    console.log(chalk.yellow(`Pending: ${stats.pending}`));
    console.log(chalk.gray(`Skipped: ${stats.skipped}`));

    if (stats.total_size) {
      const sizeGB = (stats.total_size / (1024 * 1024 * 1024)).toFixed(2);
      console.log(chalk.white(`\nTotal Size: ${sizeGB} GB`));
    }

    if (stats.earliest_filing) {
      console.log(chalk.white(`\nDate Range: ${stats.earliest_filing} to ${stats.latest_filing}`));
    }

    if (stats.byType?.length > 0) {
      console.log(chalk.cyan('\n📁 Filings by Type:'));
      stats.byType.slice(0, 10).forEach((type: any) => {
        console.log(`  ${type.filing_type}: ${type.count}`);
      });
    }

    if (stats.topCompanies?.length > 0) {
      console.log(chalk.cyan('\n🏢 Top Companies:'));
      stats.topCompanies.forEach((company: any) => {
        console.log(`  ${company.company_name} (${company.cik}): ${company.filing_count} filings`);
      });
    }

    if (stats.syncState) {
      console.log(chalk.cyan('\n🔄 Sync State:'));
      console.log(`  Last Sync: ${stats.syncState.last_sync_date}`);
      console.log(`  Total Processed: ${stats.syncState.total_processed}`);
      console.log(`  Total Failed: ${stats.syncState.total_failed}`);
    }

    db.close();
  });

program
  .command('search')
  .description('Search downloaded filings')
  .option('-c, --cik <cik>', 'Company CIK')
  .option('-t, --type <type>', 'Filing type')
  .option('--from <date>', 'Start date')
  .option('--to <date>', 'End date')
  .option('-s, --status <status>', 'Status (downloaded, failed, pending)')
  .action((options) => {
    const db = new DuckDBService();

    const results = db.searchFilings({
      cik: options.cik,
      filingType: options.type,
      startDate: options.from,
      endDate: options.to,
      status: options.status || 'downloaded',
    });

    console.log(chalk.cyan(`\nFound ${results.length} filings\n`));

    results.slice(0, 50).forEach(filing => {
      const status = filing.status === 'downloaded' ? chalk.green('✓') :
                    filing.status === 'failed' ? chalk.red('✗') :
                    chalk.yellow('⋯');

      console.log(`${status} ${filing.filingDate} | ${filing.filingType} | ${filing.companyName} (${filing.cik})`);

      if (filing.localPath) {
        console.log(chalk.gray(`   ${filing.localPath}`));
      }
      if (filing.errorMessage) {
        console.log(chalk.red(`   Error: ${filing.errorMessage}`));
      }
    });

    if (results.length > 50) {
      console.log(chalk.yellow(`\n... and ${results.length - 50} more`));
    }

    db.close();
  });

program
  .command('retry')
  .description('Retry failed downloads')
  .action(async () => {
    const scraper = new ScraperService();

    try {
      console.log(chalk.blue('Retrying failed downloads...'));
      await scraper.retryFailed();
      console.log(chalk.green('✓ Retry completed'));
    } catch (error) {
      console.error(chalk.red('✗ Retry failed:'), error);
      process.exit(1);
    } finally {
      await scraper.close();
    }
  });

program
  .command('export')
  .description('Export data to Parquet files')
  .option('--table <table>', 'Table to export', 'processed_filings')
  .option('--from <date>', 'Start date for range export')
  .option('--to <date>', 'End date for range export')
  .action((options) => {
    const db = new DuckDBService();

    try {
      if (options.from && options.to) {
        const parquetPath = db.exportDateRangeToParquet(options.from, options.to);
        console.log(chalk.green(`✓ Exported date range to: ${parquetPath}`));
      } else {
        const parquetPath = db.exportToParquet(options.table);
        console.log(chalk.green(`✓ Exported ${options.table} to: ${parquetPath}`));
      }

      const stats = db.getStats();
      console.log(chalk.cyan('\n📦 Available Parquet Files:'));
      stats.parquetFiles.forEach((file: string) => {
        const filePath = path.join(stats.parquetDir, file);
        const size = fs.statSync(filePath).size / (1024 * 1024);
        console.log(`  ${file} (${size.toFixed(2)} MB)`);
      });
    } catch (error) {
      console.error(chalk.red('✗ Export failed:'), error);
    } finally {
      db.close();
    }
  });

program
  .command('config')
  .description('Display current configuration')
  .action(() => {
    console.log(chalk.cyan('\n⚙️  Current Configuration'));
    console.log(chalk.cyan('═══════════════════════════════════════'));

    console.log(chalk.yellow('\nEDGAR Settings:'));
    console.log(`  Base URL: ${config.edgar.baseUrl}`);
    console.log(`  User Agent: ${config.edgar.userAgent}`);
    console.log(`  Rate Limit: ${config.edgar.rateLimit} req/sec`);

    console.log(chalk.yellow('\nStorage:'));
    console.log(`  Database: ${config.storage.databasePath}`);
    console.log(`  Downloads: ${config.storage.downloadDir}`);
    console.log(`  Temp: ${config.storage.tempDir}`);

    console.log(chalk.yellow('\nProcessing:'));
    console.log(`  Concurrency: ${config.processing.concurrency}`);
    console.log(`  Batch Size: ${config.processing.batchSize}`);
    console.log(`  Retry Attempts: ${config.processing.retryAttempts}`);

    console.log(chalk.yellow('\nScraper:'));
    console.log(`  Mode: ${config.scraper.mode}`);
    console.log(`  Filing Types: ${config.scraper.filingTypes.join(', ')}`);

    console.log(chalk.yellow('\nLogging:'));
    console.log(`  Level: ${config.logging.level}`);
    console.log(`  Directory: ${config.logging.dir}`);
  });

program.parse();