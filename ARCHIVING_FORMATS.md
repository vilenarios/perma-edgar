# EDGAR Filing Formats for Archiving

## Current Downloads (HTML/HTM)
Your scraper currently downloads the primary document in HTML format. For example:
- `aapl-20250628.htm` - The main filing document

## Available Formats from SEC

### 1. **HTML (.htm/.html)**
- **What it is**: Formatted filing with tables and styling
- **Best for**: Human reading, legal authenticity
- **File size**: 50-500KB typically

### 2. **Plain Text (.txt)**
- **What it is**: Plain text version, no formatting
- **Best for**: Text analysis, smaller size, long-term preservation
- **File size**: 30-300KB typically
- **Access**: Replace `.htm` with `.txt` in the URL

### 3. **Full Submission File**
- **What it is**: Complete filing package including all exhibits
- **Filename**: `{accession-number}.txt` (e.g., `0000320193-24-000001.txt`)
- **Contains**: Main document + all exhibits and attachments
- **File size**: Can be 1-50MB for complex filings

### 4. **XBRL Files** (for financial data)
- **What it is**: Structured financial data in XML format
- **Best for**: Financial analysis, data extraction
- **Files**: `{ticker}-{date}.xml`, `{ticker}-{date}.xsd`

## Recommendations for Permanent Archiving

### Option 1: Minimal Archive (Recommended for most use cases)
Download both HTML and TXT versions:
```
filings/
├── 0000320193/
│   └── 000032019324000001/
│       ├── aapl-20240101.htm  (for viewing)
│       └── aapl-20240101.txt  (for long-term storage)
```

### Option 2: Complete Archive
Download everything:
```
filings/
├── 0000320193/
│   └── 000032019324000001/
│       ├── aapl-20240101.htm           (main document HTML)
│       ├── aapl-20240101.txt           (main document text)
│       ├── 0000320193-24-000001.txt    (full submission)
│       └── *.xml                        (XBRL files if available)
```

### Option 3: Text-Only (Smallest)
Just download `.txt` versions:
- 60-70% smaller than HTML
- Perfect for text analysis
- Loses formatting but preserves all content

## For Arweave Storage

For permanent blockchain storage, I recommend:
1. **Convert to TXT**: Smaller, cleaner, no HTML dependencies
2. **Compress before upload**: Use gzip to reduce by ~80%
3. **Include metadata**: Store filing type, date, CIK in Arweave tags
4. **Consider PDF**: Some filings have official PDF versions that are better for archiving

## How to Enable Multi-Format Downloads

To download multiple formats, update the config:

```typescript
// In .env
DOWNLOAD_FORMATS=htm,txt,full

// Or in src/services/scraper.ts, use:
await this.edgar.downloadFilingWithFormats(cik, accessionNumber, fileName);
```

## Storage Estimates

For the entire EDGAR database:
- **HTML only**: ~500GB
- **TXT only**: ~200GB
- **Both HTML+TXT**: ~700GB
- **Everything (with exhibits)**: ~2-3TB

For Arweave (with compression):
- **TXT + gzip**: ~40GB = ~$400 one-time cost
- **HTML + gzip**: ~100GB = ~$1,000 one-time cost

## Legal Considerations

- **HTML files**: Exact representation as filed with SEC
- **TXT files**: SEC-provided alternative format, legally equivalent
- **Modified formats**: Converting to PDF/markdown yourself may affect legal authenticity

For permanent archiving, I recommend downloading both HTML (for authenticity) and TXT (for long-term preservation and analysis).