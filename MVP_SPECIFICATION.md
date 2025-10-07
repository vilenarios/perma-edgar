# SEC EDGAR to Arweave Scraper - MVP Specification

## Overview
A robust, incremental scraper that downloads SEC EDGAR filings and uploads them to Arweave for permanent, decentralized storage with searchable metadata tags.

## Core Requirements
1. **Complete EDGAR Coverage**: Scrape all publicly available filings
2. **Incremental Updates**: Track processed filings to enable weekly/daily updates
3. **Fault Tolerance**: Automatic retry logic, resume from interruptions
4. **Arweave Integration**: Upload with comprehensive tagging for discoverability
5. **Performance**: Efficient parallel processing with rate limiting

## Technical Stack

### Core Technologies
- **Runtime**: Node.js 20+
- **Language**: TypeScript 5.x
- **Package Manager**: npm/yarn

### Key Dependencies
- **axios**: HTTP client with retry interceptors
- **p-queue**: Concurrent queue for rate limiting
- **sqlite3/better-sqlite3**: Local state management
- **arweave**: Official Arweave SDK
- **cheerio**: HTML parsing for EDGAR pages
- **winston**: Structured logging
- **node-cron**: Schedule periodic runs
- **dotenv**: Configuration management

## Architecture Components

### 1. EDGAR API Client
```typescript
interface EdgarClient {
  getRecentFilings(since: Date): AsyncIterator<Filing>
  getCompanyFilings(cik: string): AsyncIterator<Filing>
  downloadDocument(url: string): Promise<Buffer>
}
```

**Implementation Details:**
- Use EDGAR's RSS feeds and JSON APIs
- Respect rate limits (10 requests/second)
- Handle different filing types (10-K, 10-Q, 8-K, etc.)

### 2. State Manager
```typescript
interface StateManager {
  markProcessed(accessionNumber: string): Promise<void>
  isProcessed(accessionNumber: string): Promise<boolean>
  getLastSyncDate(): Promise<Date>
  saveCheckpoint(state: CheckpointState): Promise<void>
}
```

**Database Schema:**
```sql
CREATE TABLE processed_filings (
  accession_number TEXT PRIMARY KEY,
  cik TEXT NOT NULL,
  filing_type TEXT NOT NULL,
  filing_date DATE NOT NULL,
  arweave_tx_id TEXT,
  processed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_filing_date (filing_date)
);

CREATE TABLE sync_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_sync_date DATE,
  last_checkpoint TEXT,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
```

### 3. Arweave Uploader
```typescript
interface ArweaveUploader {
  upload(data: Buffer, tags: Tag[]): Promise<string>
  verify(txId: string): Promise<boolean>
  buildTags(filing: Filing): Tag[]
}
```

**Tagging Strategy:**
```typescript
tags = [
  { name: 'App-Name', value: 'EDGAR-Archive' },
  { name: 'Content-Type', value: 'text/html' },
  { name: 'Filing-Type', value: filing.type },
  { name: 'CIK', value: filing.cik },
  { name: 'Accession-Number', value: filing.accessionNumber },
  { name: 'Company-Name', value: filing.companyName },
  { name: 'Filing-Date', value: filing.date },
  { name: 'Year', value: filing.year },
  { name: 'Quarter', value: filing.quarter }
]
```

### 4. Queue Processor
```typescript
interface QueueProcessor {
  addJob(filing: Filing): Promise<void>
  process(): Promise<void>
  pause(): void
  resume(): void
  getStats(): QueueStats
}
```

**Processing Pipeline:**
1. Fetch filing metadata from EDGAR
2. Check if already processed (via State Manager)
3. Download filing content
4. Validate content integrity
5. Upload to Arweave with tags
6. Verify transaction
7. Mark as processed in database

### 5. Error Handler
```typescript
interface ErrorHandler {
  retry<T>(fn: () => Promise<T>, options: RetryOptions): Promise<T>
  handleError(error: Error, context: ErrorContext): void
  shouldRetry(error: Error): boolean
}
```

**Error Categories:**
- **Transient**: Network timeouts, rate limits → Retry with backoff
- **Permanent**: Invalid filing, parsing errors → Log and skip
- **Critical**: Database corruption, Arweave wallet issues → Alert and halt

## Data Flow

```mermaid
graph TD
    A[EDGAR RSS/API] -->|Fetch Latest| B[Filing Queue]
    B --> C{Already Processed?}
    C -->|No| D[Download Filing]
    C -->|Yes| B
    D --> E[Validate Content]
    E --> F[Generate Tags]
    F --> G[Upload to Arweave]
    G --> H[Verify TX]
    H --> I[Update State DB]
    I --> B
    E -->|Error| J[Error Handler]
    G -->|Error| J
    J -->|Retry| D
    J -->|Skip| B
```

## Configuration

```typescript
interface Config {
  edgar: {
    baseUrl: string
    rateLimit: number
    userAgent: string
  }
  arweave: {
    host: string
    port: number
    protocol: string
    walletPath: string
    confirmations: number
  }
  processing: {
    concurrency: number
    batchSize: number
    retryAttempts: number
    retryDelay: number
  }
  storage: {
    databasePath: string
    tempDir: string
  }
  sync: {
    cronExpression: string
    lookbackDays: number
  }
}
```

## File Structure
```
edgar-scraper/
├── src/
│   ├── clients/
│   │   ├── edgar.ts
│   │   └── arweave.ts
│   ├── services/
│   │   ├── stateManager.ts
│   │   ├── queueProcessor.ts
│   │   └── errorHandler.ts
│   ├── models/
│   │   └── filing.ts
│   ├── utils/
│   │   ├── logger.ts
│   │   └── retry.ts
│   ├── config/
│   │   └── index.ts
│   └── index.ts
├── data/
│   ├── edgar.db
│   └── temp/
├── logs/
├── .env
├── package.json
├── tsconfig.json
└── README.md
```

## MVP Milestones

### Phase 1: Foundation (Week 1)
- [ ] Set up TypeScript project structure
- [ ] Implement EDGAR client with rate limiting
- [ ] Create SQLite state management
- [ ] Basic logging infrastructure

### Phase 2: Core Processing (Week 2)
- [ ] Build queue processor with concurrency control
- [ ] Implement retry logic with exponential backoff
- [ ] Add filing download and validation
- [ ] Create checkpoint/resume functionality

### Phase 3: Arweave Integration (Week 3)
- [ ] Set up Arweave wallet and client
- [ ] Implement tagging strategy
- [ ] Add upload with verification
- [ ] Handle upload failures gracefully

### Phase 4: Production Ready (Week 4)
- [ ] Add comprehensive error handling
- [ ] Implement monitoring and alerts
- [ ] Create Docker container
- [ ] Write deployment documentation
- [ ] Add performance metrics

## CLI Interface
```bash
# Manual run
npm run scrape -- --from 2024-01-01 --to 2024-01-31

# Incremental update (uses last sync date)
npm run scrape:incremental

# Resume from checkpoint
npm run scrape:resume

# Verify uploads
npm run verify -- --from 2024-01-01

# Stats
npm run stats
```

## Monitoring & Observability

### Metrics to Track
- Filings processed per hour
- Upload success rate
- Average processing time
- Queue depth
- Error rate by type
- Arweave transaction costs

### Health Checks
```typescript
interface HealthCheck {
  database: boolean
  edgarApi: boolean
  arweaveNetwork: boolean
  walletBalance: number
  lastProcessedTime: Date
}
```

## Security Considerations
- Store Arweave wallet securely (use env variables)
- Implement request signing for EDGAR API
- Sanitize filing content before upload
- Rate limit protection
- Input validation on all external data

## Testing Strategy
- Unit tests for each component
- Integration tests with mock EDGAR/Arweave
- Load testing with concurrent processing
- Failure scenario testing (network, disk, etc.)

## Deployment Options
1. **AWS EC2**: Persistent instance with cron
2. **Docker + Kubernetes**: For scaling
3. **GitHub Actions**: For scheduled runs
4. **Local Server**: Development/testing

## Cost Estimates
- **Arweave Storage**: ~$10 per GB (one-time)
- **Compute**: ~$50/month (t3.medium)
- **Network**: Minimal (compressed transfers)
- **Total Monthly**: ~$100-200 depending on volume

## Future Enhancements
1. GraphQL API for querying uploaded data
2. Real-time filing notifications
3. Advanced parsing (XBRL, financial tables)
4. Multi-chain support (IPFS, Filecoin)
5. Web dashboard for monitoring
6. Machine learning for filing classification