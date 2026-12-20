# job-feed

A zero-dependency Agent / Cursor Plugin (MCP stdio server + skill) that searches public, no-auth job feeds and returns clean, normalized listings.

## Sources

- **[Remote OK](https://remoteok.com)** — remote jobs (please link back to and credit Remote OK)
- **[Remotive](https://remotive.com)** — curated remote jobs (please credit and link back to Remotive)
- **[We Work Remotely](https://weworkremotely.com)** — remote jobs via public RSS
- **[Arbeitnow](https://www.arbeitnow.com)** — Germany/EU remote & on-site jobs, including *Ausbildung* / apprenticeship postings (free for non-commercial use with attribution)

## Data shape

Every listing returned by `search_jobs` follows one strict shape:

```json
{
  "id": "remoteok:1139258",
  "title": "Enterprise Account Executive - United Kingdom",
  "company": "ClickHouse",
  "source": "remoteok",
  "url": "https://remoteok.com/remote-jobs/...",
  "location": "UK Only",
  "remote": true,
  "salary": null,
  "tags": ["sales"],
  "postedAt": "2026-12-19T04:20:00.000Z"
}
```

## Tools

- **`search_jobs`** — Search across one or more feeds (`query`, `sources`, `remoteOnly`, `limit` 1–50). Results are deduplicated and sorted newest first, with per-source status.
- **`list_sources`** — List all supported job sources, feed URLs, and attribution notes.

## Install locally in Cursor

1. Clone or download this repo into `~/.cursor/plugins/local/job-feed` (as a real directory, not a symlink).
2. Run **Reload Window** in Cursor.

Requires Node.js 18+ (uses built-in `fetch`, zero npm dependencies).

## Support

This plugin is completely free and open to use. If it saves you time or helps you land work, tips are always appreciated on **[Ko-fi](https://ko-fi.com/xkuroge)**!
