// Client-side CSV parsing + export builders for the Lead Qualifier.
// Export matches the "verified leads" state-tab layout of the master tracker
// sheet: Business Name · Phone · Email · Website · City · State · Job Category.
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

// --- CSV parsing ---
export function parseCSV(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const records: string[][] = [];
  let field = "";
  let row: string[] = [];
  let inQuotes = false;
  const src = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ",") {
        row.push(field);
        field = "";
      } else if (c === "\n") {
        row.push(field);
        records.push(row);
        row = [];
        field = "";
      } else {
        field += c;
      }
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    records.push(row);
  }

  const nonEmpty = records.filter((r) => r.some((cell) => cell.trim() !== ""));
  if (!nonEmpty.length) return { headers: [], rows: [] };

  const headers = nonEmpty[0].map((h) => h.trim());
  const rows = nonEmpty.slice(1).map((r) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = (r[idx] ?? "").trim();
    });
    return obj;
  });
  return { headers, rows };
}

// --- CSV serialization ---
function csvCell(value: unknown): string {
  const s = String(value ?? "");
  if (/[",\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function toCSV(headers: string[], rows: Record<string, unknown>[]): string {
  const lines = [headers.map((h) => csvCell(h)).join(",")];
  for (const row of rows) {
    lines.push(headers.map((h) => csvCell(row[h])).join(","));
  }
  return lines.join("\n");
}

export function download(filename: string, content: string) {
  const blob = new Blob([content], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// --- Field accessors specific to the sheet export ---
const leadEmail = (l: LeadRecord) => findField(l, ["Email", "Email Address", "E-mail"]);
const leadJobCategory = (l: LeadRecord) =>
  findField(l, ["Job Category", "Category", "Specialty", "Trade", "Category / Specialty", "Niche"]);

// The scraped "Niche" (e.g. "Mold Remediation") — fills the GHL
// Service / Trade / job_1 / search_term fields below.
const leadNiche = (l: LeadRecord) =>
  findField(l, ["Niche", "Service", "Trade", "Category", "Job Category", "Specialty"]);

// PLACEHOLDER average-ticket ranges by niche. David: confirm / edit these numbers.
// Matched on a lowercased substring of the lead's niche.
export const TICKET_RANGES: Record<string, string> = {
  "foundation repair": "$5,000-$30,000",
  foundation: "$5,000-$30,000",
  waterproofing: "$3,000-$15,000",
  "crawl space": "$5,000-$15,000",
  crawl: "$5,000-$15,000",
  mold: "$2,000-$6,000",
};
function ticketRange(niche: string): string {
  const n = String(niche || "").toLowerCase();
  for (const key of Object.keys(TICKET_RANGES)) if (n.includes(key)) return TICKET_RANGES[key];
  return "";
}
// GHL "Phone Type": only emit a real classification, never "Unknown"/blank noise.
function phoneTypeExport(l: LeadRecord): string {
  const t = l.qa.phoneType;
  return t === "Mobile" || t === "VoIP" || t === "Landline" || t === "Toll-free" ? t : "";
}

// Strip trailing entity suffixes so "Ace Waterproofing LLC" -> "Ace Waterproofing",
// matching the sheet's Business Name rule.
export function stripCompanySuffix(name: string): string {
  return String(name || "")
    .replace(/[\s,]+(?:llc|l\.l\.c\.?|inc\.?|incorporated|corp\.?|corporation|co\.?|company|ltd\.?)\b\.?$/i, "")
    .replace(/[\s,]+$/g, "")
    .trim();
}

// --- Sheet export ---
// Exactly the columns used on each state tab of the master tracker sheet.
export const SHEET_HEADERS = [
  "Business Name",
  "Phone",
  "Email",
  "Website",
  "City",
  "State",
  "Job Category",
  // GoHighLevel cold-outreach custom fields (headers match the GHL field names).
  "Service",
  "Phone Type",
  "Trade",
  "job_1",
  "job_2",
  "ticket_range",
  "search_term",
] as const;

export function buildSheetRows(leads: LeadRecord[]) {
  return leads.map((lead) => {
    const niche = leadNiche(lead);
    return {
      "Business Name": stripCompanySuffix(leadCompany(lead)),
      Phone: formatPhoneExport(leadPhone(lead)),
      Email: leadEmail(lead),
      Website: leadWebsite(lead),
      City: leadCity(lead),
      State: leadState(lead),
      "Job Category": leadJobCategory(lead),
      // GHL cold-outreach fields. Service/Trade/job_1/search_term all come from
      // the lead's niche (the only service data on a scraped lead); job_2 is
      // left blank; ticket_range is looked up from TICKET_RANGES above.
      Service: niche,
      "Phone Type": phoneTypeExport(lead),
      Trade: niche,
      job_1: niche,
      job_2: "",
      ticket_range: ticketRange(niche),
      search_term: niche,
    };
  });
}

// --- SMS / Call split ---
// Mirrors the auto-tag rule used on import + bulk phone check: Mobile is SMS,
// everything else valid is Call. A manual smsTag/callTag on the lead overrides.
function autoSmsEligible(lead: LeadRecord): boolean {
  return (
    !lead.qa.removed &&
    Boolean(leadPhone(lead)) &&
    lead.qa.phoneValid !== "No" &&
    lead.qa.phoneType === "Mobile"
  );
}
function autoCallEligible(lead: LeadRecord): boolean {
  // Mobile is strictly SMS — never route a mobile number into the call list.
  return (
    !lead.qa.removed &&
    Boolean(leadPhone(lead)) &&
    lead.qa.phoneValid !== "No" &&
    lead.qa.phoneType !== "Mobile"
  );
}

export function isSmsLead(lead: LeadRecord): boolean {
  if (lead.qa.removed) return false;
  if (lead.qa.smsTag || lead.qa.callTag) return lead.qa.smsTag;
  return autoSmsEligible(lead);
}

export function isCallLead(lead: LeadRecord): boolean {
  if (lead.qa.removed) return false;
  if (lead.qa.smsTag || lead.qa.callTag) return lead.qa.callTag;
  return autoCallEligible(lead);
}

export function sanitizeBase(name: string): string {
  return (name || "leads").replace(/\.csv$/i, "").replace(/[^a-z0-9-_]+/gi, "_");
}

export function stamp(): string {
  return new Date().toISOString().slice(0, 10);
}
