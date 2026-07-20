import dns from "node:dns";

// Prefer IPv4 when resolving hosts. On networks with broken/half-working IPv6
// (common on home routers and hotspots), Node tries IPv6 first and times out
// (UND_ERR_CONNECT_TIMEOUT) while browsers silently fall back to IPv4. This
// makes server-side fetches (Apify, Outscraper, Veriphone, Twilio) behave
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
  twilioAccountSid: process.env.TWILIO_ACCOUNT_SID ?? "",
  twilioAuthToken: process.env.TWILIO_AUTH_TOKEN ?? "",
  // Optional lookup-provider override (e.g. TextGrid's Twilio-compatible API).
  // Leave unset to use Twilio. Example for TextGrid:
  //   LOOKUP_BASE_URL=https://api.textgrid.com  LOOKUP_PROVIDER=textgrid
  //   LOOKUP_ACCOUNT_SID=...  LOOKUP_AUTH_TOKEN=...
  lookupBaseUrl: process.env.LOOKUP_BASE_URL ?? "https://lookups.twilio.com",
  lookupProvider: process.env.LOOKUP_PROVIDER ?? "twilio",
  lookupAccountSid: process.env.LOOKUP_ACCOUNT_SID ?? process.env.TWILIO_ACCOUNT_SID ?? "",
  lookupAuthToken: process.env.LOOKUP_AUTH_TOKEN ?? process.env.TWILIO_AUTH_TOKEN ?? "",
  apifyToken: process.env.APIFY_TOKEN ?? "",
  outscraperApiKey: process.env.OUTSCRAPER_API_KEY ?? "",
  // Outscraper's Phone Numbers Enricher is billed EXTRA per record at scrape
  // time. Off by default — Veriphone now classifies line types for free via
  // the phone-check buttons. Set OUTSCRAPER_PHONE_ENRICH=true to re-enable.
  outscraperPhoneEnrich: process.env.OUTSCRAPER_PHONE_ENRICH === "true",
  // Veriphone (https://veriphone.io) — free phone line-type lookups
  // (1,000/month, no card). Used when Twilio/TextGrid creds are absent, or
  // force it with LOOKUP_PROVIDER=veriphone.
  veriphoneApiKey: process.env.VERIPHONE_API_KEY ?? "",
};
