#!/usr/bin/env node
// job-feed MCP server: zero-dependency stdio JSON-RPC 2.0 (newline-delimited JSON).
import { createInterface } from "node:readline";

const SERVER = { name: "job-feed", version: "0.1.0" };
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const UA = "job-feed-plugin/0.1.0 (+MCP stdio)";
const TIMEOUT_MS = 20000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_ARBEITNOW_PAGES = 30;

// ---------------------------------------------------------------------------
// Normalization helpers -> canonical JobListing
// JobListing = { id, title, company, source, url, location, remote, salary, tags, postedAt }
// ---------------------------------------------------------------------------
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const cp = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}
function cleanText(v) {
  if (v === null || v === undefined) return "";
  return decodeEntities(String(v)).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}
const orNull = (s) => (s ? s : null);

function cleanUrl(v) {
  const s = cleanText(v);
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  for (const k of [...u.searchParams.keys()]) if (k.toLowerCase().startsWith("utm_")) u.searchParams.delete(k);
  return u.toString().replace(/\?$/, "");
}

function cleanTags(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const t of list) {
    const s = cleanText(t);
    if (s && !out.some((x) => x.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out;
}

function toIso(v) {
  if (v === null || v === undefined || v === "") return null;
  let d;
  if (typeof v === "number") d = new Date(v * 1000);
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(v)) d = new Date(v + "Z"); // no zone given -> UTC
  else d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function listing({ id, title, company, source, url, location, remote, salary, tags, postedAt }) {
  const t = cleanText(title);
  const u = cleanUrl(url);
  if (!t || !u || id === null || id === undefined || id === "") return null; // drop unusable rows
  return {
    id: `${source}:${id}`,
    title: t,
    company: cleanText(company),
    source,
    url: u,
    location: orNull(cleanText(location)),
    remote: typeof remote === "boolean" ? remote : null,
    salary: orNull(cleanText(salary)),
    tags: cleanTags(tags),
    postedAt: postedAt ?? null,
  };
}

// Minimal RSS <item> reader (flat child elements; handles CDATA).
function xmlValue(block, tag) {
  const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`));
  if (!m) return "";
  const c = m[1].match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  return c ? c[1] : m[1];
}

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Retries 429 / 5xx with backoff, honoring Retry-After when present.
async function get(url, as) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      headers: { "user-agent": UA, accept: as === "xml" ? "application/rss+xml, application/xml" : "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) return as === "xml" ? res.text() : res.json();
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      const ra = Number(res.headers.get("retry-after"));
      await sleep(ra > 0 ? Math.min(ra * 1000, 30000) : 2000 * 2 ** attempt);
      continue;
    }
    throw new Error(`HTTP ${res.status}`);
  }
}

const SOURCES = {
  remoteok: {
    name: "Remote OK",
    homepage: "https://remoteok.com",
    feed: "https://remoteok.com/api",
    remoteOnly: true,
    note: "Remote jobs. Terms ask that results link back to and credit Remote OK.",
    async load() {
      const rows = await get(this.feed, "json");
      if (!Array.isArray(rows)) throw new Error("unexpected payload");
      return rows.filter((r) => r && r.id).map((r) => {
        const min = Number(r.salary_min) || 0, max = Number(r.salary_max) || 0;
        const salary = min && max ? `$${min.toLocaleString("en-US")} - $${max.toLocaleString("en-US")}`
          : min || max ? `$${(min || max).toLocaleString("en-US")}` : null;
        return listing({
          id: r.id, title: r.position, company: r.company, source: "remoteok", url: r.url,
          location: r.location, remote: true, salary, tags: r.tags, postedAt: toIso(r.date ?? r.epoch),
        });
      });
    },
  },
  remotive: {
    name: "Remotive",
    homepage: "https://remotive.com",
    feed: "https://remotive.com/api/remote-jobs",
    remoteOnly: true,
    note: "Remote jobs (small feed, ~tens of listings). Terms ask for attribution and a link back to Remotive.",
    async load() {
      const body = await get(this.feed, "json");
      if (!Array.isArray(body?.jobs)) throw new Error("unexpected payload");
      return body.jobs.map((r) => listing({
        id: r.id, title: r.title, company: r.company_name, source: "remotive", url: r.url,
        location: r.candidate_required_location, remote: true, salary: r.salary,
        tags: [r.category, r.job_type, ...(Array.isArray(r.tags) ? r.tags : [])],
        postedAt: toIso(r.publication_date),
      }));
    },
  },
  weworkremotely: {
    name: "We Work Remotely",
    homepage: "https://weworkremotely.com",
    feed: "https://weworkremotely.com/remote-jobs.rss",
    remoteOnly: true,
    note: "Remote jobs via public RSS. Item titles are 'Company: Title'.",
    async load() {
      const xml = await get(this.feed, "xml");
      const items = xml.split("<item>").slice(1).map((s) => s.split("</item>")[0]);
      if (!items.length) throw new Error("no <item> elements");
      return items.map((it) => {
        const raw = cleanText(xmlValue(it, "title"));
        const i = raw.indexOf(": ");
        const company = i > 0 ? raw.slice(0, i) : "";
        const title = i > 0 ? raw.slice(i + 2) : raw;
        const link = xmlValue(it, "link") || xmlValue(it, "guid");
        const id = cleanUrl(xmlValue(it, "guid") || link)?.split("/remote-jobs/")[1] ?? cleanUrl(link);
        const skills = cleanText(xmlValue(it, "skills")).split(",").map((s) => s.trim());
        return listing({
          id, title, company, source: "weworkremotely", url: link,
          location: xmlValue(it, "region"), remote: true, salary: null,
          tags: [xmlValue(it, "category"), xmlValue(it, "type"), ...skills],
          postedAt: toIso(cleanText(xmlValue(it, "pubDate"))),
        });
      });
    },
  },
  arbeitnow: {
    name: "Arbeitnow",
    homepage: "https://www.arbeitnow.com",
    feed: "https://www.arbeitnow.com/api/job-board-api",
    remoteOnly: false,
    note: "Mostly Germany/EU jobs, on-site and remote, includes Ausbildung/apprenticeship-type postings when present. Free for non-commercial use with attribution.",
    async load() {
      // Arbeitnow paginates (~25 pages today); follow links.next so older postings, including Ausbildung, are searchable.
      const rows = [];
      for (let page = 1, next = this.feed; next && page <= MAX_ARBEITNOW_PAGES; page++) {
        let body;
        try { body = await get(next, "json"); }
        catch (e) { if (rows.length) break; throw e; } // keep earlier pages if a later page fails
        if (!Array.isArray(body?.data)) throw new Error("unexpected payload");
        if (!body.data.length) break;
        rows.push(...body.data);
        await sleep(250); // stay well under Arbeitnow's rate limit
        next = typeof body.links?.next === "string" && body.links.next.startsWith(this.feed) ? body.links.next : null;
      }
      return rows.map((r) => listing({
        id: r.slug, title: r.title, company: r.company_name, source: "arbeitnow", url: r.url,
        location: r.location, remote: typeof r.remote === "boolean" ? r.remote : null, salary: null,
        tags: [...(Array.isArray(r.tags) ? r.tags : []), ...(Array.isArray(r.job_types) ? r.job_types : [])],
        postedAt: toIso(r.created_at),
      }));
    },
  },
};
const SOURCE_IDS = Object.keys(SOURCES);

const cache = new Map();
async function loadSource(id) {
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.jobs;
  const jobs = (await SOURCES[id].load()).filter(Boolean);
  cache.set(id, { at: Date.now(), jobs });
  return jobs;
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------
class InvalidParams extends Error {}

function checkKeys(args, allowed) {
  for (const k of Object.keys(args)) if (!allowed.includes(k)) throw new InvalidParams(`Unknown argument "${k}". Allowed: ${allowed.join(", ") || "(none)"}`);
}
function optString(args, k, max) {
  if (args[k] === undefined) return undefined;
  if (typeof args[k] !== "string") throw new InvalidParams(`"${k}" must be a string`);
  const v = args[k].trim();
  if (v.length > max) throw new InvalidParams(`"${k}" must be at most ${max} characters`);
  return v;
}
function optBool(args, k, dflt) {
  if (args[k] === undefined) return dflt;
  if (typeof args[k] !== "boolean") throw new InvalidParams(`"${k}" must be a boolean`);
  return args[k];
}
function optLimit(args, dflt, max) {
  if (args.limit === undefined) return dflt;
  if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > max) throw new InvalidParams(`"limit" must be an integer from 1 to ${max}`);
  return args.limit;
}
function optSources(args) {
  if (args.sources === undefined) return SOURCE_IDS;
  const s = args.sources;
  if (!Array.isArray(s) || s.length === 0) throw new InvalidParams(`"sources" must be a non-empty array of: ${SOURCE_IDS.join(", ")}`);
  for (const x of s) if (!SOURCE_IDS.includes(x)) throw new InvalidParams(`Unknown source ${JSON.stringify(x)}. Valid sources: ${SOURCE_IDS.join(", ")}`);
  return [...new Set(s)];
}
function asArgs(a) {
  if (a === undefined || a === null) return {};
  if (typeof a !== "object" || Array.isArray(a)) throw new InvalidParams("arguments must be an object");
  return a;
}

const LISTING_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" }, title: { type: "string" }, company: { type: "string" },
    source: { type: "string", enum: SOURCE_IDS }, url: { type: "string" },
    location: { anyOf: [{ type: "string" }, { type: "null" }] }, remote: { anyOf: [{ type: "boolean" }, { type: "null" }] },
    salary: { anyOf: [{ type: "string" }, { type: "null" }] }, tags: { type: "array", items: { type: "string" } },
    postedAt: { anyOf: [{ type: "string" }, { type: "null" }], description: "ISO 8601 UTC" },
  },
  required: ["id", "title", "company", "source", "url", "location", "remote", "salary", "tags", "postedAt"],
  additionalProperties: false,
};

const TOOLS = [
  {
    name: "search_jobs",
    description: "Search public job listings (Remote OK, Remotive, We Work Remotely, Arbeitnow) and return normalized JobListing objects, newest first. All words in query must match title, company, tags, or location. Omit query to get the most recent listings.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 200, description: "Keywords, e.g. 'electrician apprentice' or 'python'. Case-insensitive; every word must match." },
        sources: { type: "array", minItems: 1, uniqueItems: true, items: { type: "string", enum: SOURCE_IDS }, description: "Restrict to these sources. Default: all." },
        remoteOnly: { type: "boolean", default: false, description: "Only listings marked remote." },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        query: { anyOf: [{ type: "string" }, { type: "null" }] },
        sources: { type: "array", items: { type: "object", properties: { id: { type: "string" }, status: { type: "string", enum: ["ok", "error"] }, count: { type: "integer" }, error: { type: "string" } } } },
        totalMatches: { type: "integer" },
        count: { type: "integer" },
        jobs: { type: "array", items: LISTING_SCHEMA },
      },
      required: ["query", "sources", "totalMatches", "count", "jobs"],
    },
  },
  {
    name: "list_sources",
    description: "List the job sources this server reads, with homepage, feed URL, and whether the source is remote-only.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

async function searchJobs(rawArgs) {
  const args = asArgs(rawArgs);
  checkKeys(args, ["query", "sources", "remoteOnly", "limit"]);
  const query = optString(args, "query", 200) ?? "";
  const sources = optSources(args);
  const remoteOnly = optBool(args, "remoteOnly", false);
  const limit = optLimit(args, 20, 50);

  const settled = await Promise.allSettled(sources.map(loadSource));
  const status = [];
  let jobs = [];
  settled.forEach((r, i) => {
    const id = sources[i];
    if (r.status === "fulfilled") { status.push({ id, status: "ok", count: r.value.length }); jobs.push(...r.value); }
    else status.push({ id, status: "error", count: 0, error: String(r.reason?.message ?? r.reason) });
  });
  if (status.every((s) => s.status === "error")) {
    const e = new Error(`All requested sources failed: ${status.map((s) => `${s.id}: ${s.error}`).join("; ")}`);
    e.allSourcesFailed = true;
    throw e;
  }

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  jobs = jobs.filter((j) => {
    if (remoteOnly && j.remote !== true) return false;
    if (!words.length) return true;
    const hay = `${j.title} ${j.company} ${j.tags.join(" ")} ${j.location ?? ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  const seen = new Set();
  jobs = jobs.filter((j) => (seen.has(j.url) ? false : (seen.add(j.url), true)));
  jobs.sort((a, b) => (b.postedAt ?? "").localeCompare(a.postedAt ?? ""));
  return { query: query || null, sources: status, totalMatches: jobs.length, count: Math.min(limit, jobs.length), jobs: jobs.slice(0, limit) };
}

function listSources(rawArgs) {
  const args = asArgs(rawArgs);
  checkKeys(args, []);
  return { sources: SOURCE_IDS.map((id) => ({ id, name: SOURCES[id].name, homepage: SOURCES[id].homepage, feed: SOURCES[id].feed, remoteOnly: SOURCES[id].remoteOnly, note: SOURCES[id].note })) };
}

// ---------------------------------------------------------------------------
// JSON-RPC 2.0 over stdio
// ---------------------------------------------------------------------------
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, code, message, data) => send({ jsonrpc: "2.0", id, error: data === undefined ? { code, message } : { code, message, data } });
const toolResult = (obj, isError = false) => ({ content: [{ type: "text", text: JSON.stringify(obj, null, 2) }], structuredContent: obj, ...(isError ? { isError: true } : {}) });

async function handle(msg) {
  if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return fail(msg && !Array.isArray(msg) && (typeof msg.id === "string" || typeof msg.id === "number") ? msg.id : null, -32600, "Invalid Request");
  }
  if (!("id" in msg)) return; // notifications (initialized, cancelled, ...)
  const { id, method, params } = msg;
  switch (method) {
    case "initialize": {
      const want = params?.protocolVersion;
      return reply(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(want) ? want : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER,
        instructions: "Public job listings normalized to JobListing {id,title,company,source,url,location,remote,salary,tags,postedAt}. Use search_jobs and list_sources.",
      });
    }
    case "ping": return reply(id, {});
    case "tools/list": return reply(id, { tools: TOOLS.map(({ name, description, inputSchema, outputSchema }) => ({ name, description, inputSchema, ...(outputSchema ? { outputSchema } : {}) })) });
    case "tools/call": {
      const name = params?.name;
      try {
        if (name === "search_jobs") return reply(id, toolResult(await searchJobs(params?.arguments)));
        if (name === "list_sources") return reply(id, toolResult(listSources(params?.arguments)));
        return fail(id, -32602, `Unknown tool: ${JSON.stringify(name)}`);
      } catch (e) {
        if (e instanceof InvalidParams) return fail(id, -32602, `Invalid params: ${e.message}`);
        if (e.allSourcesFailed) return reply(id, toolResult({ error: e.message }, true));
        return fail(id, -32603, `Internal error: ${e.message}`);
      }
    }
    default: return fail(id, -32601, `Method not found: ${method}`);
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
let pending = 0, closed = false;
const maybeExit = () => { if (closed && pending === 0) process.exit(0); };
rl.on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  let msg;
  try { msg = JSON.parse(text); } catch { return fail(null, -32700, "Parse error"); }
  pending++;
  Promise.resolve(handle(msg)).catch((e) => { if (msg && "id" in msg) fail(msg.id, -32603, `Internal error: ${e.message}`); })
    .finally(() => { pending--; maybeExit(); });
});
rl.on("close", () => { closed = true; maybeExit(); });
