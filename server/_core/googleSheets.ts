// Google Sheets export — pushes qualified leads straight into the master
// tracker sheet, routed by state into each state's tab. Zero external deps:
// the service-account JWT is signed with Node's crypto and the Sheets REST API
// is called with fetch.
import crypto from "node:crypto";
import { ENV } from "./env";
import {
  type LeadRecord,
  leadCompany,
  leadPhone,
  leadWebsite,
  leadCity,
  leadState,
  findField,
  formatPhoneExport,
} from "@shared/qualify";

const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";
const TOKEN_URI = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/spreadsheets";

type Creds = { client_email: string; private_key: string };

function creds(): Creds | null {
  const raw = ENV.googleServiceAccountJson;
  if (!raw) return null;
  try {
    const j = JSON.parse(raw);
    if (j.client_email && j.private_key) return { client_email: j.client_email, private_key: j.private_key };
  } catch {
    // fall through — treated as not configured
  }
  return null;
}

export function sheetsConfigured(): boolean {
  return Boolean(creds() && ENV.googleSheetId);
}

// fetch() throws a bare "fetch failed" on network-level errors (DNS, VPN, IPv6,
// TLS) with the real reason buried in err.cause. Retry a few times (transient
// blips are common on home/hotspot networks) and, if it still won't connect,
// unwrap the real reason so the toast says what actually broke.
async function apiFetch(url: string, init?: RequestInit): Promise<Response> {
  let lastErr: any;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await fetch(url, init);
    } catch (err: any) {
      lastErr = err;
      // small backoff before retrying the connection
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  const code =
    lastErr?.cause?.code || lastErr?.code || lastErr?.cause?.message || lastErr?.message || "";
  throw new Error(
    `Could not reach Google${code ? ` (${code})` : ""} after 3 tries. ` +
      `Check your internet connection / VPN / firewall and try again.`,
  );
}

function b64url(input: crypto.BinaryLike): string {
  return Buffer.from(input as Buffer | string)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

let _token: { value: string; exp: number } | null = null;

async function getAccessToken(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (_token && _token.exp > now + 60) return _token.value;
  const c = creds();
  if (!c) throw new Error("Google service account is not configured.");
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(
    JSON.stringify({ iss: c.client_email, scope: SCOPE, aud: TOKEN_URI, iat: now, exp: now + 3600 }),
  );
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(`${header}.${claim}`);
  const jwt = `${header}.${claim}.${b64url(signer.sign(c.private_key))}`;
  const res = await apiFetch(TOKEN_URI, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Google auth failed: ${j.error_description || j.error || res.status}`);
  }
  _token = { value: j.access_token, exp: now + (j.expires_in || 3600) };
  return _token.value;
}

// --- US state normalization: leads may carry "TX" or "Texas"; tabs are full names ---
const STATE_BY_ABBR: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California",
  CO: "Colorado", CT: "Connecticut", DE: "Delaware", FL: "Florida", GA: "Georgia",
  HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa",
  KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri",
  MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio",
  OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina",
  SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont",
  VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
  DC: "District of Columbia",
};
const STATE_NAMES = new Set(Object.values(STATE_BY_ABBR).map((n) => n.toLowerCase()));

function fullStateName(value: string): string | null {
  const s = String(value || "").trim();
  if (!s) return null;
  if (s.length === 2 && STATE_BY_ABBR[s.toUpperCase()]) return STATE_BY_ABBR[s.toUpperCase()];
  if (STATE_NAMES.has(s.toLowerCase())) {
    // normalize casing to the canonical tab name
    return Object.values(STATE_BY_ABBR).find((n) => n.toLowerCase() === s.toLowerCase()) || null;
  }
  return null;
}

// Strip trailing entity suffixes: "Ace Waterproofing LLC" -> "Ace Waterproofing".
function stripCompanySuffix(name: string): string {
  return String(name || "")
    .replace(/[\s,]+(?:llc|l\.l\.c\.?|inc\.?|incorporated|corp\.?|corporation|co\.?|company|ltd\.?)\b\.?$/i, "")
    .replace(/[\s,]+$/g, "")
    .trim();
}

const leadEmail = (l: LeadRecord) => findField(l, ["Email", "Email Address", "E-mail"]);
const leadJobCategory = (l: LeadRecord) =>
  findField(l, ["Job Category", "Category", "Specialty", "Trade", "Category / Specialty"]);

// One row in the exact column order of the master sheet's state tabs.
function sheetRow(l: LeadRecord): string[] {
  return [
    stripCompanySuffix(leadCompany(l)),
    formatPhoneExport(leadPhone(l)),
    leadEmail(l),
    leadWebsite(l),
    leadCity(l),
    leadState(l),
    leadJobCategory(l),
  ];
}

// --- SMS / Call scope (mirrors client csv.ts) ---
export function isSmsLead(lead: LeadRecord): boolean {
  if (lead.qa.removed) return false;
  if (lead.qa.smsTag || lead.qa.callTag) return lead.qa.smsTag;
  return Boolean(leadPhone(lead)) && lead.qa.phoneValid !== "No" && lead.qa.phoneType === "Mobile";
}
export function isCallLead(lead: LeadRecord): boolean {
  if (lead.qa.removed) return false;
  if (lead.qa.smsTag || lead.qa.callTag) return lead.qa.callTag;
  return Boolean(leadPhone(lead)) && lead.qa.phoneValid !== "No" && lead.qa.phoneType !== "Mobile";
}

async function getTabTitles(token: string, sheetId: string): Promise<Set<string>> {
  const res = await apiFetch(`${SHEETS_API}/${sheetId}?fields=sheets.properties.title`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error?.message || `Could not read the master sheet (${res.status}).`);
  return new Set<string>((j.sheets || []).map((s: any) => s.properties.title));
}

async function appendRows(token: string, sheetId: string, tab: string, rows: string[][]): Promise<void> {
  const range = `${tab}!A:G`;
  const url =
    `${SHEETS_API}/${sheetId}/values/${encodeURIComponent(range)}:append` +
    `?valueInputOption=RAW&insertDataOption=INSERT_ROWS`;
  const res = await apiFetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ values: rows }),
  });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error?.message || `Writing to "${tab}" failed (${res.status}).`);
}

export type SheetExportResult = {
  pushed: number;
  byState: { state: string; count: number }[];
  skipped: { state: string; count: number }[];
};

// Group leads by state and append each group to its state tab. States whose
// tab doesn't exist (or blank/foreign state values) are reported as skipped.
export async function exportLeadsToSheet(leads: LeadRecord[]): Promise<SheetExportResult> {
  if (!sheetsConfigured()) throw new Error("Google Sheet export is not configured.");
  const sheetId = ENV.googleSheetId;
  const token = await getAccessToken();
  const tabs = await getTabTitles(token, sheetId);

  const groups = new Map<string, string[][]>();
  const skipped = new Map<string, number>();
  for (const lead of leads) {
    const full = fullStateName(leadState(lead));
    if (!full || !tabs.has(full)) {
      const key = leadState(lead).trim() || "(no state)";
      skipped.set(key, (skipped.get(key) || 0) + 1);
      continue;
    }
    if (!groups.has(full)) groups.set(full, []);
    groups.get(full)!.push(sheetRow(lead));
  }

  const byState: { state: string; count: number }[] = [];
  let pushed = 0;
  // Sequential so we never trip the per-user write rate limit on a big export.
  for (const [state, rows] of groups) {
    await appendRows(token, sheetId, state, rows);
    pushed += rows.length;
    byState.push({ state, count: rows.length });
  }
  return {
    pushed,
    byState,
    skipped: [...skipped].map(([state, count]) => ({ state, count })),
  };
}
