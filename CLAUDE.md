# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

SEC EDGAR database scraper that downloads public company filings and stores them permanently on Arweave. Downloads the full submission text files (`.txt` format containing complete filing packages) for major filing types (10-K, 10-Q, 8-K, etc.).

## Key Commands

### Development
- `npm run build` - Compile TypeScript to dist/
- `npm run dev` - Run CLI in development mode with tsx
- `npm run typecheck` - Type check without building
- `npm run lint` - Run ESLint on src/

### Scraping
- `npm run scrape` - Base scrape command with options
- `npm run scrape:full` - Download bulk submissions archive (all companies)
- `npm run scrape:incremental` - Fetch new filings from last 7 days
- `tsx src/cli.ts scrape --company <cik>` - Scrape specific company by CIK
- `tsx src/cli.ts scrape --companies sp500-companies.txt` - Scrape list of companies
- `tsx src/cli.ts scrape --limit 100` - Limit bulk scrape to N companies
- `tsx src/cli.ts scrape --from YYYY-MM-DD --to YYYY-MM-DD` - Date range scrape

### Database Operations
- `npm run stats` - Display comprehensive database statistics
- `npm run search` - Search downloaded filings with filters
  - `tsx src/cli.ts search --cik 0000320193` - Search by CIK
  - `tsx src/cli.ts search --type 10-K` - Search by filing type
  - `tsx src/cli.ts search --from YYYY-MM-DD --to YYYY-MM-DD` - Date range
- `npm run retry` - Retry all failed downloads
- `tsx src/cli.ts export` - Export processed_filings to Parquet
- `tsx src/cli.ts export --from YYYY-MM-DD --to YYYY-MM-DD` - Export date range

### Configuration
- `tsx src/cli.ts config` - Display current configuration

## Architecture

### Core Pattern: SQLite → DuckDB → Parquet Pipeline

**Key Design Principle**: DuckDB is the operational database (single source of truth). Parquet files are read-only exports for analytics and archival.

Workflow:
```
SEC EDGAR API → EdgarClient (rate limited) → ScraperService → DuckDBService → Parquet Export
```

### Critical Components

**EdgarClient** (`src/clients/edgar.ts`):
- Axios-based HTTP client with PQueue for rate limiting
- Enforces SEC's 10 req/sec limit (configured to 8 req/sec for safety)
- Automatic retry with exponential backoff (403, 503, ECONNRESET)
- Downloads full submission `.txt` files: `{accession-number}.txt`
- These files contain the complete filing package including all exhibits

**ScraperService** (`src/services/scraper.ts`):
- Orchestrates three scraping modes:
  1. **Bulk**: Downloads `submissions.zip` (~5GB) containing all historical filings
  2. **Incremental**: Uses daily index files to get recent filings (default: 7 days)
  3. **Company**: Fetches specific company by CIK using `/submissions/CIK{cik}.json`
- Always downloads the full submission TXT file (line 166-167, 191-193)
- Filters by `config.scraper.filingTypes` before processing
- Updates DuckDB after each filing (fault tolerant)

**DuckDBService** (`src/services/duckdb-database.ts`):
- Uses DuckDB (not SQLite despite filename) for OLAP capabilities
- Three tables: `processed_filings`, `sync_state`, `companies`
- Tracks download status: 'pending' | 'downloaded' | 'failed' | 'skipped'
- Auto-exports to Parquet on close (lines 347-352)
- Parquet files use ZSTD compression for optimal web delivery

**IncrementalScraper** (`src/services/incremental-scraper.ts`):
- Used by `npm run scrape:incremental`
- Checks database for last sync date
- Only processes filings newer than last sync
- Prevents duplicate downloads

### Configuration System

Uses Zod schema validation (`src/config/index.ts`):

**Environment Variables** (`.env`):
```env
# REQUIRED
EDGAR_USER_AGENT=CompanyName contact@email.com

# Optional (has defaults)
EDGAR_RATE_LIMIT=8                    # Max 10, we use 8 for safety
PROCESSING_CONCURRENCY=5              # Concurrent downloads
PROCESSING_BATCH_SIZE=100
DATABASE_PATH=./data/edgar.db         # Actually creates .duckdb file
DOWNLOAD_DIR=./data/filings
FILING_TYPES=10-K,10-Q,8-K,DEF 14A,20-F,S-1
LOG_LEVEL=info
```

**Filing Types**:
- 10-K: Annual report
- 10-Q: Quarterly report
- 8-K: Current report (material events)
- DEF 14A: Proxy statement
- 20-F: Foreign private issuer annual report
- S-1: Registration statement

### File Structure & Download Locations

Downloaded filings:
```
./data/filings/
  {cik_padded}/              # e.g., 0000320193/
    {accession_flat}/        # e.g., 000032019324000001/
      {accession}.txt        # Full submission file (ALWAYS downloaded)
```

Database & exports:
```
./data/
  edgar.duckdb              # DuckDB database (operational)
  parquet/
    processed_filings_{date}.parquet
    companies_{date}.parquet
    filings_{from}_to_{to}_{date}.parquet
```

## SEC EDGAR API Details

**Base URLs**:
- `https://www.sec.gov` - Main site, bulk downloads
- `https://data.sec.gov` - JSON APIs

**Key Endpoints**:
1. Bulk: `/Archives/edgar/daily-index/bulkdata/submissions.zip`
2. Company: `/submissions/CIK{cik_padded}.json`
3. Daily Index: `/Archives/edgar/daily-index/{year}/QTR{q}/master.{date}.idx`
4. Filing: `/Archives/edgar/data/{cik}/{accession_flat}/{filename}`

**Rate Limiting**:
- Official: 10 requests/second per IP
- Implementation: 8 req/sec with PQueue
- User-Agent MUST include company name and email
- 403 errors trigger 10-second backoff

## Common Development Tasks

### Adding a New Filing Type
1. Add to `FILING_TYPES` in `.env` or use default in `src/config/index.ts:28`
2. Run scraper - filtering happens in `ScraperService.shouldProcessFiling()` (line 266)

### Debugging Download Failures
1. Check logs in `./logs/` directory
2. Run `npm run search -- --status failed` to see failed filings
3. Check error_message column in DuckDB
4. Use `npm run retry` to retry all failed downloads

### Querying the Database Directly
```typescript
const db = new DuckDBService();
const results = db.query('SELECT * FROM processed_filings WHERE filing_type = "10-K" LIMIT 10');
db.close();
```

### Understanding File Downloads
- The scraper ALWAYS downloads the full submission `.txt` file (see lines 165-167 in scraper.ts)
- This file contains the complete filing package, not just the primary HTML document
- Format: `{accession-number}.txt` (e.g., `0000320193-24-000001.txt`)
- See `ARCHIVING_FORMATS.md` for details on different filing formats

## Important Implementation Notes

### Rate Limiting Architecture
Two-layer approach in EdgarClient:
1. **PQueue**: Controls concurrent requests (default: 5 concurrent)
2. **intervalCap**: Enforces max requests per second (default: 8/sec)
3. **Retry interceptor**: Handles 403/503 with exponential backoff

### Error Handling Strategy
- **Batch-level**: ScraperService logs errors but continues processing
- **Request-level**: EdgarClient retries up to 3 times with backoff
- **Database**: Failed filings stored with error_message, can be retried
- Never crashes entire job due to single filing failure

### DuckDB vs Parquet
- **DuckDB**: Operational database, supports INSERT/UPDATE/DELETE
- **Parquet**: Read-only snapshots for analytics and archival
- **Workflow**: Make changes in DuckDB → re-export to Parquet
- **Auto-export**: DuckDB exports to Parquet on close (see DuckDBService.close())

### Incremental Sync Implementation
- Tracks `last_sync_date` in `sync_state` table
- `IncrementalScraper` queries for filings newer than last sync
- Updates sync date after successful completion
- Prevents re-downloading existing filings via `isProcessed()` check

## Testing & Validation

### Test with Limited Scope
```bash
# Test with single company
tsx src/cli.ts scrape --company 0000320193

# Test with small company list
tsx src/cli.ts scrape --companies test-list.txt

# Test bulk with limit
tsx src/cli.ts scrape --full --limit 10
```

### Verify Downloads
```bash
# Check stats
npm run stats

# Search for specific filings
tsx src/cli.ts search --cik 0000320193 --type 10-K

# Export and check Parquet
tsx src/cli.ts export
```

## Arweave Integration (Future)

Currently in 'local' mode. Arweave upload capability exists in architecture (see `config.scraper.mode`) but not yet implemented. When implemented:
- Upload Parquet files to Arweave with tags
- Use Turbo SDK for uploads (`@ardrive/turbo-sdk`)
- Create browser viewer with DuckDB WASM
- See `PATTERN_GUIDE.md` for detailed Arweave implementation patterns
