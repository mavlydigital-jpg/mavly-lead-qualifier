import dns from "node:dns";

// Prefer IPv4 when resolving hosts. On networks with broken/half-working IPv6
// (common on home routers and hotspots), Node tries IPv6 first and times out
// (UND_ERR_CONNECT_TIMEOUT) while browsers silently fall back to IPv4. This
// makes server-side fetches (Apify, Outscraper, Veriphone) behave
// like the browser. No effect on networks where IPv6 works fine.
try {
  dns.setDefaultResultOrder("ipv4first");
} catch {
  // Older Node without this API — harmless to skip.
}

export const ENV = {
  cookieSecret: process.env.JWT_SECRET ?? "local-dev-secret",
  databaseUrl: process.env.DATABASE_URL ?? "",
  ownerOpenId: process.env.OWNER_OPEN_ID ?? "local-user",
  ownerName: process.env.OWNER_NAME ?? "Local User",
  isProduction: process.env.NODE_ENV === "production",
  apifyToken: process.env.APIFY_TOKEN ?? "",
  outscraperApiKey: process.env.OUTSCRAPER_API_KEY ?? "",
  // Outscraper's Phone Numbers Enricher is billed EXTRA per record at scrape
  // time. Off by default — Twilio classifies line types via the phone-check
  // buttons. Set OUTSCRAPER_PHONE_ENRICH=true to re-enable.
  outscraperPhoneEnrich: process.env.OUTSCRAPER_PHONE_ENRICH === "true",
  // Phone line-type / carrier lookup. Twilio Lookup v2 is tried first; if it's
  // unavailable (unconfigured, suspended, error), Veriphone is the fallback.
  twilioAccountSid: process.env.TWILIO_ACCOUNT_SID ?? "",
  twilioAuthToken: process.env.TWILIO_AUTH_TOKEN ?? "",
  veriphoneApiKey: process.env.VERIPHONE_API_KEY ?? "",
  // Google Sheets export — the full service-account JSON (one line) and the
  // master tracker spreadsheet id. Share the sheet with the service account's
  // client_email as Editor. Free (Google Sheets API needs no billing).
  googleServiceAccountJson: process.env.GOOGLE_SERVICE_ACCOUNT_JSON ?? "",
  googleSheetId: process.env.GOOGLE_SHEET_ID ?? "",
};
