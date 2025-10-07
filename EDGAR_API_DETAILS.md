# SEC EDGAR API Implementation Details

## Key Findings

### ✅ NO API KEY REQUIRED
The public EDGAR data APIs at data.sec.gov do NOT require authentication or API keys. This greatly simplifies our implementation.

## API Endpoints We'll Use

### 1. Bulk Downloads (Primary Method)
For initial full database scrape, use bulk archives:

```
https://www.sec.gov/Archives/edgar/daily-index/bulkdata/submissions.zip
```
- Contains ALL public EDGAR filing history for all filers
- Updated nightly
- Single download for complete dataset

### 2. Submissions API (For Updates)
For incremental updates of specific companies:

```
https://data.sec.gov/submissions/CIK{cik}.json
```
- Replace `{cik}` with 10-digit CIK (with leading zeros)
- Returns metadata and recent filings (up to 1000)
- Real-time updates (< 1 second delay)

### 3. Daily Index Files
For daily incremental updates:

```
https://www.sec.gov/Archives/edgar/daily-index/{year}/QTR{quarter}/
```
- Available in JSON format
- Lists all filings for that day/quarter
- Good for catching new filings

### 4. Individual Filing Access
To download actual filing documents:

```
https://www.sec.gov/Archives/edgar/data/{cik}/{accession_number}/{file_name}
```

## Rate Limiting Rules

### Official Limits
- **Maximum**: 10 requests per second
- **Per IP**: Rate limiting is applied per IP address
- **Enforcement**: Temporary blocking if exceeded
- **User-Agent**: Required format: `CompanyName contact@email.com`

### Our Implementation Strategy
```typescript
// Configure axios with rate limiting
const rateLimiter = new PQueue({
  concurrency: 5,        // 5 concurrent requests
  interval: 1000,        // per 1 second
  intervalCap: 8         // max 8 requests per second (stay under 10)
});
```

## Data Access Strategy

### Phase 1: Initial Bulk Load
1. Download `submissions.zip` (all historical data)
2. Extract and process each company's filing history
3. Filter for text-based filings (10-K, 10-Q, 8-K, etc.)
4. Download individual filing documents
5. Upload to Arweave with tags

### Phase 2: Incremental Updates
1. Use daily index files to identify new filings
2. Cross-reference with our database
3. Download only new filings
4. Process and upload to Arweave

### Phase 3: Real-time Monitoring (Future)
1. Poll recent filings endpoint
2. Use RSS feeds for specific companies
3. Implement webhook notifications

## Filing Types to Process

### Primary Forms (Text-heavy)
- **10-K**: Annual report
- **10-Q**: Quarterly report
- **8-K**: Current report (material events)
- **DEF 14A**: Proxy statement
- **20-F**: Foreign private issuer annual report
- **S-1**: Registration statement

### Secondary Forms
- **424B**: Prospectus
- **SC 13G/D**: Beneficial ownership reports
- **Form 4**: Insider trading

## Example API Responses

### Submissions API Response Structure
```json
{
  "cik": "320193",
  "entityType": "operating",
  "sic": "3571",
  "name": "Apple Inc.",
  "tickers": ["AAPL"],
  "exchanges": ["Nasdaq"],
  "filings": {
    "recent": {
      "accessionNumber": [...],
      "filingDate": [...],
      "reportDate": [...],
      "form": [...],
      "primaryDocument": [...],
      "primaryDocDescription": [...]
    }
  }
}
```

### Daily Index JSON Structure
```json
{
  "directory": {
    "item": [
      {
        "name": "0001193125-24-123456.txt",
        "type": "file",
        "size": 12345,
        "lastModified": "2024-01-15T10:30:00"
      }
    ]
  }
}
```

## Headers Configuration

```typescript
const headers = {
  'User-Agent': 'YourCompany your.email@example.com',
  'Accept': 'application/json',
  'Accept-Encoding': 'gzip, deflate',
  'Host': 'data.sec.gov'
};
```

## Error Handling

### Common HTTP Status Codes
- `200`: Success
- `403`: Rate limit exceeded or invalid User-Agent
- `404`: Filing not found
- `503`: Service temporarily unavailable

### Retry Strategy
```typescript
const retryConfig = {
  retries: 3,
  retryDelay: (retryCount) => retryCount * 2000, // exponential backoff
  retryCondition: (error) => {
    return error.response?.status === 503 ||
           error.response?.status === 429 ||
           error.code === 'ECONNRESET';
  }
};
```

## Compliance Requirements

1. **User-Agent**: Must include company name and email
2. **Rate Limiting**: Stay under 10 requests/second
3. **Caching**: Implement local caching to reduce requests
4. **Robots.txt**: Respect robots.txt directives
5. **Terms of Use**: Follow SEC's terms of service

## Optimization Tips

1. **Use Bulk Downloads**: For initial load, always use bulk ZIP files
2. **Cache Aggressively**: Store downloaded filings locally
3. **Batch Requests**: Group requests when possible
4. **Compression**: Accept gzip encoding to reduce bandwidth
5. **Parallel Processing**: Process downloads while fetching more data
6. **Database Indexes**: Index by CIK, accession number, and filing date

## Monitoring & Metrics

Track these metrics:
- Request rate (must stay < 10/sec)
- Response times
- Error rates by status code
- Download throughput (MB/sec)
- Processing queue depth
- Arweave upload success rate