import * as duckdb from 'duckdb';
import { config } from '../config';
import { logger } from '../utils/logger';
import path from 'path';
import fs from 'fs';

export interface ProcessedFiling {
  accessionNumber: string;
  cik: string;
  companyName: string;
  filingType: string;
  filingDate: string;
  reportDate?: string;
  primaryDocument: string;
  localPath?: string;
  fileSize?: number;
  downloadedAt?: string;
  processedAt: string;
  status: 'pending' | 'downloaded' | 'failed' | 'skipped';
  errorMessage?: string;
}

export interface SyncState {
  lastSyncDate: string;
  lastCheckpoint?: string;
  totalProcessed: number;
  totalFailed: number;
  updatedAt: string;
}

export class DuckDBService {
  private db: duckdb.Database;
  private conn: duckdb.Connection;
  private parquetDir: string;

  constructor(dbPath: string = config.storage.databasePath.replace('.db', '.duckdb')) {
    // Ensure directory exists before creating database
    const dir = path.dirname(dbPath);
    this.parquetDir = path.join(dir, 'parquet');

    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    if (!fs.existsSync(this.parquetDir)) {
      fs.mkdirSync(this.parquetDir, { recursive: true });
    }

    this.db = new duckdb.Database(dbPath);
    this.conn = this.db.connect();
    this.init();
  }

  private init(): void {
    // Create tables
    this.conn.exec(`
      CREATE TABLE IF NOT EXISTS processed_filings (
        accession_number VARCHAR PRIMARY KEY,
        cik VARCHAR NOT NULL,
        company_name VARCHAR NOT NULL,
        filing_type VARCHAR NOT NULL,
        filing_date DATE NOT NULL,
        report_date DATE,
        primary_document VARCHAR NOT NULL,
        local_path VARCHAR,
        file_size BIGINT,
        downloaded_at TIMESTAMP,
        processed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        status VARCHAR CHECK(status IN ('pending', 'downloaded', 'failed', 'skipped')) DEFAULT 'pending',
        error_message VARCHAR
      );

      CREATE TABLE IF NOT EXISTS sync_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        last_sync_date DATE,
        last_checkpoint VARCHAR,
        total_processed INTEGER DEFAULT 0,
        total_failed INTEGER DEFAULT 0,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS companies (
        cik VARCHAR PRIMARY KEY,
        name VARCHAR NOT NULL,
        entity_type VARCHAR,
        sic VARCHAR,
        sic_description VARCHAR,
        tickers VARCHAR,
        exchanges VARCHAR,
        ein VARCHAR,
        website VARCHAR,
        last_updated TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      INSERT OR IGNORE INTO sync_state (id, last_sync_date, total_processed, total_failed)
      VALUES (1, CURRENT_DATE - INTERVAL 7 DAY, 0, 0);
    `);

    logger.info('DuckDB database initialized');
  }

  isProcessed(accessionNumber: string): boolean {
    const result = this.conn.prepare(
      `SELECT 1 FROM processed_filings WHERE accession_number = ? AND status = 'downloaded'`
    ).all(accessionNumber) as unknown as any[];
    return result.length > 0;
  }

  markProcessed(filing: ProcessedFiling): void {
    const stmt = this.conn.prepare(`
      INSERT OR REPLACE INTO processed_filings (
        accession_number, cik, company_name, filing_type, filing_date,
        report_date, primary_document, local_path, file_size,
        downloaded_at, processed_at, status, error_message
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      filing.accessionNumber,
      filing.cik,
      filing.companyName,
      filing.filingType,
      filing.filingDate,
      filing.reportDate || null,
      filing.primaryDocument,
      filing.localPath || null,
      filing.fileSize || null,
      filing.downloadedAt || new Date().toISOString(),
      filing.processedAt || new Date().toISOString(),
      filing.status,
      filing.errorMessage || null
    );

    this.updateSyncState(filing.status === 'downloaded' ? 1 : 0, filing.status === 'failed' ? 1 : 0);
  }

  getLastSyncDate(): Date {
    const results = this.conn.prepare(`SELECT last_sync_date FROM sync_state WHERE id = 1`).all() as unknown as any[];
    return results.length > 0 ? new Date(results[0].last_sync_date) : new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  }

  updateSyncDate(date: Date): void {
    this.conn.prepare(`
      UPDATE sync_state SET last_sync_date = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1
    `).run(date.toISOString().split('T')[0]);
  }

  saveCheckpoint(checkpoint: string): void {
    this.conn.prepare(`
      UPDATE sync_state SET last_checkpoint = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1
    `).run(checkpoint);
  }

  getCheckpoint(): string | null {
    const results = this.conn.prepare(`SELECT last_checkpoint FROM sync_state WHERE id = 1`).all() as unknown as any[];
    return results.length > 0 ? results[0].last_checkpoint : null;
  }

  private updateSyncState(processed: number, failed: number): void {
    this.conn.prepare(`
      UPDATE sync_state
      SET total_processed = total_processed + ?,
          total_failed = total_failed + ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = 1
    `).run(processed, failed);
  }

  exportToParquet(tableName: string = 'processed_filings'): string {
    const timestamp = new Date().toISOString().split('T')[0].replace(/-/g, '');
    const parquetPath = path.join(this.parquetDir, `${tableName}_${timestamp}.parquet`);

    this.conn.exec(`
      COPY ${tableName} TO '${parquetPath.replace(/\\/g, '/')}' (FORMAT PARQUET, COMPRESSION ZSTD);
    `);

    logger.info(`Exported ${tableName} to ${parquetPath}`);
    return parquetPath;
  }

  importFromParquet(parquetPath: string, tableName: string = 'processed_filings'): void {
    this.conn.exec(`
      INSERT INTO ${tableName} SELECT * FROM read_parquet('${parquetPath.replace(/\\/g, '/')}');
    `);

    logger.info(`Imported data from ${parquetPath} to ${tableName}`);
  }

  // Export all filings for a specific date range to Parquet
  exportDateRangeToParquet(startDate: string, endDate: string): string {
    const timestamp = new Date().toISOString().split('T')[0].replace(/-/g, '');
    const parquetPath = path.join(this.parquetDir, `filings_${startDate}_to_${endDate}_${timestamp}.parquet`);

    this.conn.exec(`
      COPY (
        SELECT * FROM processed_filings
        WHERE filing_date >= '${startDate}'
        AND filing_date <= '${endDate}'
        AND status = 'downloaded'
      ) TO '${parquetPath.replace(/\\/g, '/')}' (FORMAT PARQUET, COMPRESSION ZSTD);
    `);

    logger.info(`Exported date range ${startDate} to ${endDate} to ${parquetPath}`);
    return parquetPath;
  }

  getStats(): any {
    const statsResults = this.conn.prepare(`
      SELECT
        COUNT(*) as total_filings,
        COUNT(CASE WHEN status = 'downloaded' THEN 1 END) as downloaded,
        COUNT(CASE WHEN status = 'failed' THEN 1 END) as failed,
        COUNT(CASE WHEN status = 'pending' THEN 1 END) as pending,
        COUNT(CASE WHEN status = 'skipped' THEN 1 END) as skipped,
        SUM(file_size) as total_size,
        MIN(filing_date) as earliest_filing,
        MAX(filing_date) as latest_filing
      FROM processed_filings
    `).all() as unknown as any[];
    const stats = statsResults.length > 0 ? statsResults[0] : {};

    const syncStateResults = this.conn.prepare(`
      SELECT * FROM sync_state WHERE id = 1
    `).all() as unknown as any[];
    const syncState = syncStateResults.length > 0 ? syncStateResults[0] : null;

    const byType = this.conn.prepare(`
      SELECT filing_type, COUNT(*) as count
      FROM processed_filings
      WHERE status = 'downloaded'
      GROUP BY filing_type
      ORDER BY count DESC
    `).all();

    const topCompanies = this.conn.prepare(`
      SELECT company_name, cik, COUNT(*) as filing_count
      FROM processed_filings
      WHERE status = 'downloaded'
      GROUP BY cik, company_name
      ORDER BY filing_count DESC
      LIMIT 10
    `).all();

    // List available Parquet files
    const parquetFiles = fs.existsSync(this.parquetDir)
      ? fs.readdirSync(this.parquetDir).filter(f => f.endsWith('.parquet'))
      : [];

    return {
      ...stats,
      syncState,
      byType,
      topCompanies,
      parquetFiles,
      parquetDir: this.parquetDir
    };
  }

  getFailedFilings(limit: number = 100): ProcessedFiling[] {
    return this.conn.prepare(`
      SELECT * FROM processed_filings
      WHERE status = 'failed'
      ORDER BY processed_at DESC
      LIMIT ?
    `).all(limit) as unknown as ProcessedFiling[];
  }

  retryFailed(): void {
    this.conn.prepare(`
      UPDATE processed_filings
      SET status = 'pending', error_message = NULL
      WHERE status = 'failed'
    `).run();
    logger.info(`Reset failed filings for retry`);
  }

  saveCompany(company: any): void {
    this.conn.prepare(`
      INSERT OR REPLACE INTO companies (
        cik, name, entity_type, sic, sic_description,
        tickers, exchanges, ein, website, last_updated
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    `).run(
      company.cik,
      company.name,
      company.entityType || null,
      company.sic || null,
      company.sicDescription || null,
      JSON.stringify(company.tickers || []),
      JSON.stringify(company.exchanges || []),
      company.ein || null,
      company.website || null
    );
  }

  getRecentFilings(days: number = 7): ProcessedFiling[] {
    return this.conn.prepare(`
      SELECT * FROM processed_filings
      WHERE filing_date >= CURRENT_DATE - INTERVAL '${days} days'
      AND status = 'downloaded'
      ORDER BY filing_date DESC
    `).all() as unknown as ProcessedFiling[];
  }

  searchFilings(params: {
    cik?: string;
    filingType?: string;
    startDate?: string;
    endDate?: string;
    status?: string;
  }): ProcessedFiling[] {
    let query = 'SELECT * FROM processed_filings WHERE 1=1';
    const bindings: any[] = [];

    if (params.cik) {
      query += ' AND cik = ?';
      bindings.push(params.cik);
    }
    if (params.filingType) {
      query += ' AND filing_type = ?';
      bindings.push(params.filingType);
    }
    if (params.startDate) {
      query += ' AND filing_date >= ?';
      bindings.push(params.startDate);
    }
    if (params.endDate) {
      query += ' AND filing_date <= ?';
      bindings.push(params.endDate);
    }
    if (params.status) {
      query += ' AND status = ?';
      bindings.push(params.status);
    }

    query += ' ORDER BY filing_date DESC LIMIT 1000';

    return this.conn.prepare(query).all(...bindings) as unknown as ProcessedFiling[];
  }

  // Direct query execution for analytics
  query(sql: string): any[] {
    return this.conn.prepare(sql).all() as unknown as any[];
  }

  close(): void {
    // Export current data to Parquet before closing
    try {
      this.exportToParquet('processed_filings');
      this.exportToParquet('companies');
    } catch (error) {
      logger.error('Failed to export to Parquet on close:', error);
    }

    this.conn.close();
    this.db.close();
    logger.info('DuckDB connection closed');
  }
}