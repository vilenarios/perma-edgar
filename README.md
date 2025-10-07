# EDGAR to Arweave Scraper

A robust, incremental scraper that archives SEC EDGAR filings to Arweave for permanent, decentralized storage.

## Features

- 🚀 **No API Key Required**: Uses public SEC EDGAR APIs
- 📦 **Bulk Download Support**: Efficient initial data loading
- 🔄 **Incremental Updates**: Smart syncing of new filings only
- 🏷️ **Rich Tagging**: Comprehensive metadata for easy discovery on Arweave
- 🛡️ **Fault Tolerant**: Automatic retries and resume from interruptions
- ⚡ **Rate Limited**: Respects SEC's 10 requests/second limit
- 📊 **Progress Tracking**: SQLite database for state management

## Prerequisites

- Node.js 20+
- npm or yarn
- Arweave wallet with AR tokens
- ~100GB disk space for initial bulk download
- Stable internet connection

## Quick Start

### 1. Clone and Install

```bash
git clone https://github.com/yourusername/edgar-scraper.git
cd edgar-scraper
npm install
```

### 2. Configure Environment

Copy `.env.example` to `.env` and configure:

```bash
cp .env.example .env
```

Key settings:
```env
# Your company info (REQUIRED by SEC)
EDGAR_USER_AGENT=YourCompany yourname@example.com

# Path to your Arweave wallet JSON file
ARWEAVE_WALLET_PATH=./wallet.json

# Database location
DATABASE_PATH=./data/edgar.db
```

### 3. Set Up Arweave Wallet

Place your Arweave wallet JSON file in the project root:
```bash
cp /path/to/your/wallet.json ./wallet.json
```

Ensure your wallet has sufficient AR tokens for uploads (~$10 per GB).

### 4. Build the Project

```bash
npm run build
```

## Usage

### Initial Full Scrape

Download and process all historical EDGAR filings:

```bash
npm run scrape -- --full
```

This will:
1. Download the bulk submissions archive (~5GB compressed)
2. Process each company's filing history
3. Download individual filing documents
4. Upload to Arweave with metadata tags
5. Track progress in SQLite database

**Note**: Initial scrape may take several days depending on your connection and processing power.

### Incremental Updates

Run weekly to get new filings:

```bash
npm run scrape:incremental
```

This only processes filings added since the last run.

### Specific Date Range

```bash
npm run scrape -- --from 2024-01-01 --to 2024-01-31
```

### Resume Interrupted Scrape

```bash
npm run scrape:resume
```

### Verify Uploads

Check that filings were successfully uploaded to Arweave:

```bash
npm run verify -- --from 2024-01-01
```

### View Statistics

```bash
npm run stats
```

Output:
```
📊 EDGAR Scraper Statistics
═══════════════════════════
Total Filings Processed: 1,234,567
Successfully Uploaded: 1,234,500
Failed Uploads: 67
Last Sync: 2024-01-15 10:30:00
Database Size: 2.3 GB
Arweave Storage Used: 145 GB
```

## Scheduling Automatic Updates

### Using cron (Linux/Mac)

Add to your crontab:
```bash
# Run every Sunday at midnight
0 0 * * 0 cd /path/to/edgar-scraper && npm run scrape:incremental
```

### Using Task Scheduler (Windows)

Create a scheduled task that runs:
```
C:\path\to\node.exe C:\path\to\edgar-scraper\dist\cli.js --incremental
```

### Using PM2 (Recommended)

```bash
npm install -g pm2
pm2 start ecosystem.config.js
pm2 save
pm2 startup
```

## Data Structure on Arweave

Each filing is tagged with:

```json
{
  "App-Name": "EDGAR-Archive",
  "Content-Type": "text/html",
  "Filing-Type": "10-K",
  "CIK": "0000320193",
  "Accession-Number": "0000320193-24-000001",
  "Company-Name": "Apple Inc",
  "Filing-Date": "2024-01-15",
  "Year": "2024",
  "Quarter": "Q1"
}
```

Query using ArQL:
```javascript
{
  op: "and",
  expr1: { op: "equals", expr1: "App-Name", expr2: "EDGAR-Archive" },
  expr2: { op: "equals", expr1: "Company-Name", expr2: "Apple Inc" }
}
```

## Architecture

```
┌─────────────┐     ┌─────────────┐     ┌──────────────┐
│   SEC EDGAR │────▶│   Scraper   │────▶│   Arweave    │
└─────────────┘     └─────────────┘     └──────────────┘
                           │
                           ▼
                    ┌─────────────┐
                    │   SQLite    │
                    │   Database  │
                    └─────────────┘
```

## Performance

- **Download Speed**: ~50-100 filings/second (rate limited)
- **Processing**: ~500 filings/second
- **Arweave Upload**: ~10 filings/second
- **Storage**: ~100KB average per filing
- **Memory Usage**: ~500MB constant

## Monitoring

### Logs

Logs are written to `./logs/` directory:
- `error.log`: Errors only
- `combined.log`: All logs
- `arweave.log`: Upload transactions

### Health Check Endpoint

When running as a service:
```bash
curl http://localhost:3000/health
```

Response:
```json
{
  "status": "healthy",
  "database": true,
  "edgarApi": true,
  "arweaveNetwork": true,
  "walletBalance": 12.5,
  "lastProcessedTime": "2024-01-15T10:30:00Z",
  "queueDepth": 0
}
```

## Troubleshooting

### Rate Limit Errors

If you see `403 Forbidden` errors:
1. Check your User-Agent header includes email
2. Reduce `PROCESSING_CONCURRENCY` in `.env`
3. Increase `PROCESSING_RETRY_DELAY`

### Arweave Upload Failures

1. Check wallet balance: `npm run wallet:balance`
2. Verify network connectivity to arweave.net
3. Increase `ARWEAVE_CONFIRMATIONS` for reliability

### Database Locked Errors

1. Ensure only one instance is running
2. Run `npm run db:unlock` to clear locks
3. Check disk space availability

### Memory Issues

For large bulk downloads:
1. Reduce `PROCESSING_BATCH_SIZE`
2. Enable swap space
3. Process in smaller date ranges

## Cost Estimates

- **Arweave Storage**: ~$10 per GB (one-time fee)
- **Initial Load**: ~500GB = ~$5,000
- **Monthly Updates**: ~10GB = ~$100
- **Total Year 1**: ~$6,200
- **Subsequent Years**: ~$1,200/year

## Development

### Run Tests

```bash
npm test
```

### Run in Development Mode

```bash
npm run dev
```

### Type Checking

```bash
npm run typecheck
```

### Linting

```bash
npm run lint
```

## API Rate Limits

SEC EDGAR enforces:
- Maximum 10 requests per second
- Per IP address limiting
- Required User-Agent with email

Our implementation stays well under limits:
- 8 requests/second maximum
- Exponential backoff on errors
- Request queuing and batching

## Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Add tests
5. Submit a pull request

## License

MIT

## Disclaimer

This tool is for educational and archival purposes. Users are responsible for complying with SEC terms of service and Arweave network policies. Always respect rate limits and terms of use.

## Support

- Issues: [GitHub Issues](https://github.com/yourusername/edgar-scraper/issues)
- Discussions: [GitHub Discussions](https://github.com/yourusername/edgar-scraper/discussions)
- Email: support@yourcompany.com

## Acknowledgments

- SEC EDGAR for providing public access to filings
- Arweave for permanent decentralized storage
- The open source community for the excellent libraries used