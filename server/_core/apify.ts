import { ENV } from "./env";
import { stripHtml } from "@shared/qualify";

// BBB listings scraper: takes a keyword + location and returns business
// listings with phone (often the owner's number), address, rating, and
// accreditation. Actor: https://apify.com/piotrv1001/bbb-advanced-scraper
const BBB_ACTOR = "piotrv1001~bbb-advanced-scraper";
const API = "https://api.apify.com/v2";

export function apifyConfigured(): boolean {
  return Boolean(ENV.apifyToken);
}

// fetch() throws a bare "fetch failed" on network-level errors (DNS, VPN,
// firewall, TLS) with the real reason buried in err.cause. Unwrap it so the
// toast tells the user what actually broke instead of "fetch failed".
async function apiFetch(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err: any) {
    const code = err?.cause?.code || err?.code || "";
    throw new Error(
      `Could not reach Apify${code ? ` (${code})` : ""}. ` +
        `Check your internet connection / VPN / firewall and try again.`,
    );
  }
}

export type ApifyRunRef = { runId: string; datasetId: string; status: string };

export async function startBbbRun(input: {
  search: string;
  location: string;
  distance?: number;
}): Promise<ApifyRunRef> {
  const res = await apiFetch(`${API}/acts/${BBB_ACTOR}/runs?token=${ENV.apifyToken}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      search: input.search,
      location: input.location,
      distance: input.distance ?? 10,
    }),
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json?.error?.message || `Apify run failed (${res.status}).`);
  }
  const d = json.data || {};
  return { runId: d.id, datasetId: d.defaultDatasetId, status: d.status };
}

// Fan-out: the search box accepts multiple niche terms separated by ";"
// (e.g. "Foundation Repair; Waterproofing; Crawl Space Repair"). The BBB actor
// takes one search per run, so each term becomes its own parallel run. At
// $1/1,000 results the extra runs cost pennies, and the import step de-dupes
// companies that match more than one term.
export async function startBbbRuns(input: {
  search: string;
  location: string;
  distance?: number;
}): Promise<ApifyRunRef[]> {
  const terms = input.search
    .split(";")
    .map((t) => t.trim())
    .filter(Boolean);
  const searches = terms.length ? terms : [input.search.trim()];
  return Promise.all(searches.map((search) => startBbbRun({ ...input, search })));
}

export async function getRun(runId: string): Promise<{ status: string; datasetId: string }> {
  const res = await apiFetch(`${API}/actor-runs/${runId}?token=${ENV.apifyToken}`);
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error?.message || `Apify status failed (${res.status}).`);
  const d = json.data || {};
  return { status: d.status, datasetId: d.defaultDatasetId };
}

export async function getDatasetItems(datasetId: string, limit: number): Promise<any[]> {
  const res = await apiFetch(
    `${API}/datasets/${datasetId}/items?token=${ENV.apifyToken}&clean=true&limit=${limit}`,
  );
  if (!res.ok) throw new Error(`Apify dataset fetch failed (${res.status}).`);
  return (await res.json().catch(() => [])) as any[];
}

// Map a raw BBB item to the flat string-map the qualifier expects. Column
// names line up with the field accessors in shared/qualify.ts so a scrape
// imports exactly like an uploaded CSV.
export const BBB_HEADERS = [
  "Company Name",
  "Phone",
  "City",
  "State",
  "Category",
  "BBB Rating",
  "Accredited",
  "BBB Profile",
  "Notes",
] as const;

// --- Niche classification (foundation repair / waterproofing / crawl space) ---
//
// The scrape filter used to be a single allowlist: a business was kept only if
// one of these literal words appeared in its name/category, and EVERYTHING else
// was hard-dropped. The problem: many real foundation & waterproofing companies
// are listed on Google/BBB under a generic category ("Concrete contractor",
// "Contractor", "Construction company") with no niche word anywhere, so they
// were silently thrown away alongside the actual junk.
//
// We now classify every business into one of three buckets instead:
//   "strong" — clearly in-niche (a STRONG term matched). Imported normally.
//   "maybe"  — generic/ambiguous (a GENERIC term matched, no off-niche signal).
//              Imported but flagged "Review" so a human confirms — never lost.
//   "off"    — clearly something else (roofer, plumber, restaurant, …). Dropped.

// STRONG terms — unambiguously foundation repair, waterproofing, or crawl space.
// A match here means keep, even if an off-niche word is also present
// (e.g. "Roofing & Foundation Repair" does do foundation work).
export const NICHE_TERMS = [
  // Foundation / structural
  "foundation",
  "underpinning",
  "helical",
  "pier",
  "piling",
  "slab",
  "mudjack",
  "slabjack",
  "polyjack",
  "concrete leveling",
  "concrete lifting",
  "concrete raising",
  "structural repair",
  "structural foundation",
  "settlement",
  "settling",
  "bowing wall",
  "bowed wall",
  "wall anchor",
  "carbon fiber",
  "house leveling",
  "foundation inspection",
  // Waterproofing / drainage (basement-side, not plumbing)
  "waterproof",
  "wet basement",
  "basement",
  "french drain",
  "drain tile",
  "footing drain",
  "sump",
  "egress",
  "vapor barrier",
  "moisture",
  "seepage",
  "leaky basement",
  // Crawl space
  "crawl space",
  "crawlspace",
  "encapsulat",
  "dehumidif",
];

// GENERIC terms — categories that real foundation/waterproofing firms often
// hide under but that, on their own, aren't proof. These get imported and
// flagged for review rather than dropped, so nothing on-niche slips away.
export const NICHE_GENERIC_TERMS = [
  "concrete",
  "contractor",
  "construction",
  "masonry",
  "excavat",
  "drainage",
  "structural",
  "shoring",
  "grading",
];

// OFF-NICHE terms — clearly a different trade. Force a drop UNLESS a STRONG
// term also matched (strong always wins). Keeps roofers, plumbers, HVAC,
// electricians, painters, restaurants, etc. out of the list.
export const OFF_NICHE_TERMS = [
  "roof",
  "gutter",
  "plumb",
  "septic",
  "hvac",
  "heating",
  "air conditioning",
  "electric",
  "painter",
  "painting",
  "landscap",
  "lawn",
  "tree service",
  "pest",
  "restaurant",
  "pizza",
  "cafe",
  "real estate",
  "realtor",
  "garage door",
  "fence",
  "fencing",
  "pool",
  "deck",
  "flooring",
  "cleaning",
  "home builder",
  "remodel",
  "kitchen",
  "bath",
];

export type NicheClass = "strong" | "maybe" | "off";

// Classify a haystack of text (name + category + type) into one of the three
// buckets. Order matters: strong wins outright, then off-niche forces a drop,
// then a generic-category hit becomes a "maybe" (review), else it's off.
export function classifyNiche(haystack: string): NicheClass {
  const h = (haystack || "").toLowerCase();
  if (NICHE_TERMS.some((t) => h.includes(t))) return "strong";
  if (OFF_NICHE_TERMS.some((t) => h.includes(t))) return "off";
  if (NICHE_GENERIC_TERMS.some((t) => h.includes(t))) return "maybe";
  return "off";
}

function bbbHaystack(item: any): string {
  const cats = Array.isArray(item?.categories) ? item.categories.join(" ") : "";
  return `${item?.businessName || ""} ${item?.tobText || ""} ${cats}`;
}

// Tri-state class for a BBB item.
export function nicheClassForBbb(item: any): NicheClass {
  return classifyNiche(bbbHaystack(item));
}

// Back-compat boolean: kept (strong or maybe) vs dropped (off). Used anywhere a
// simple in/out answer is still enough.
export function matchesNiche(item: any): boolean {
  return nicheClassForBbb(item) !== "off";
}

export function mapBbbItemToRow(item: any): Record<string, string> {
  const phone = Array.isArray(item?.phone) ? item.phone[0] : item?.phone || "";
  const categories = stripHtml(
    Array.isArray(item?.categories) ? item.categories.join(", ") : "",
  );
  const accredited =
    item?.accreditationStatus || (item?.bbbMember ? "Accredited" : "");
  const profile = item?.reportUrl ? `https://www.bbb.org${item.reportUrl}` : "";
  return {
    "Company Name": stripHtml(String(item?.businessName || "").trim()),
    Phone: String(phone || "").trim(),
    City: stripHtml(String(item?.city || "").trim()),
    State: stripHtml(String(item?.state || "").trim()),
    Category: categories,
    "BBB Rating": String(item?.rating || "").trim(),
    Accredited: String(accredited || "").trim(),
    "BBB Profile": profile,
    Notes: ["Source: BBB", categories].filter(Boolean).join(" · "),
  };
}
