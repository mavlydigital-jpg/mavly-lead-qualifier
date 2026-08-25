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
function csvCell(value: unknown, excelSafePhone = false): string {
  const s = String(value ?? "");
  if (excelSafePhone && /^\+?\d[\d\s().-]+$/.test(s) && s.replace(/\D/g, "").length >= 7) {
    // Excel-safe phone wrapper — emit `="+1555..."` so spreadsheet apps keep the
    // number as literal text (matches the sheet's "phone stays as text" rule).
    return `="${s}"`;
  }
  if (/[",\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function toCSV(
  headers: string[],
  rows: Record<string, unknown>[],
  opts: { excelSafePhones?: boolean } = {},
): string {
  const lines = [headers.map((h) => csvCell(h)).join(",")];
  for (const row of rows) {
    lines.push(
      headers
        .map((h) => {
          const isPhone = /phone/i.test(h);
          return csvCell(row[h], opts.excelSafePhones && isPhone);
        })
        .join(","),
    );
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
  findField(l, ["Job Category", "Category", "Specialty", "Trade", "Category / Specialty"]);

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
] as const;

export function buildSheetRows(leads: LeadRecord[]) {
  return leads.map((lead) => ({
    "Business Name": stripCompanySuffix(leadCompany(lead)),
    Phone: leadPhone(lead),
    Email: leadEmail(lead),
    Website: leadWebsite(lead),
    City: leadCity(lead),
    State: leadState(lead),
    "Job Category": leadJobCategory(lead),
  }));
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
