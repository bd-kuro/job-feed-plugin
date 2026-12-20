---
name: job-feed
description: Find current job listings from public job boards (Remote OK, Remotive, We Work Remotely, Arbeitnow) through the job-feed MCP tools. Use when the user asks for job, gig, remote-work, or Germany/EU openings, including apprenticeship-style (Ausbildung) roles.
---

# Job feed

Use the `job-feed` MCP server when the user wants current job or gig listings.

## Tools

- `search_jobs`: returns listings newest first. Arguments (all optional):
  - `query`: keywords; every word must appear in the title, company, tags, or location.
  - `sources`: any of `remoteok`, `remotive`, `weworkremotely`, `arbeitnow`. Default is all.
  - `remoteOnly`: `true` keeps only listings marked remote.
  - `limit`: 1 to 50, default 20.
  - Leave out `query` to get the most recent listings.
- `list_sources`: lists the sources, their feed URLs, and notes.

## Sources

- `remoteok`, `remotive`, `weworkremotely`: remote jobs.
- `arbeitnow`: mostly Germany/EU jobs, both on-site and remote. Search terms like `ausbildung` or `azubi` can surface apprenticeship-type postings.

There is no dedicated apprenticeship feed. Apprenticeship.gov and USAJOBS have no public feed that works without a key, so they are not included. If the user wants Upwork, Fiverr, or Ko-fi gigs, those sites need a login and are not covered; say so instead of guessing.

## Results

Each listing has this shape: `{ id, title, company, source, url, location, remote, salary, tags, postedAt }`. `location`, `salary`, and `postedAt` can be null, and `remote` can be null when the source doesn't say.
The `sources` array in the response shows whether each source loaded (`ok`) or failed (`error`).

Only report listings the tool actually returned, with their URLs. If nothing matches, say so. When you show results, credit the source site and link to it, because Remote OK, Remotive, and Arbeitnow ask for attribution.
