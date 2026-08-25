import { ENV } from "./env";

export type LookupResult = {
  ok: boolean;
  error?: string;
  phone_number?: string;
  national_format?: string;
  valid?: boolean | null;
  line_type?: string;
  carrier?: string;
};

export function normalizePhone(value: string): string {
  const raw = (value || "").trim();
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return "+1" + digits;
  if (digits.length === 11 && digits.startsWith("1")) return "+" + digits;
  if (raw.startsWith("+")) return "+" + digits;
  return raw;
}

// A lookup path is available when EITHER Twilio or Veriphone is configured.
export function lookupConfigured(): boolean {
  return Boolean((ENV.twilioAccountSid && ENV.twilioAuthToken) || ENV.veriphoneApiKey);
}

// How long a cached answer stays fresh. Line types rarely change (a number
// porting carrier keeps its type far more often than not), so 90 days is safe.
const CACHE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export type CachedLookupResult = LookupResult & { fromCache: boolean };

// Cache-first lookup: checks the phone_lookups table before calling Twilio.
// Every successful lookup is written back, so each unique number costs at most
// one API call per 90 days — across all leads, sessions and re-scrapes.
export async function cachedLookup(phone: string): Promise<CachedLookupResult> {
  const { getPhoneLookup, upsertPhoneLookup } = await import("../db");
  const normalized = normalizePhone(phone);

  if (normalized.startsWith("+")) {
    const hit = await getPhoneLookup(normalized);
    if (hit && Date.now() - new Date(hit.checkedAt).getTime() < CACHE_TTL_MS) {
      return {
        ok: true,
        fromCache: true,
        phone_number: hit.phone,
        national_format: hit.nationalFormat,
        valid: hit.valid === "yes" ? true : hit.valid === "no" ? false : null,
        line_type: hit.lineType,
        carrier: hit.carrier,
      };
    }
  }

  // Provider chain: Twilio first, then fall back to Veriphone if Twilio isn't
  // configured OR fails (e.g. suspended account, network). Whichever answers
  // first with ok:true wins; its name is recorded on the cache row.
  let result: LookupResult = { ok: false, error: "No phone lookup provider configured." };
  let usedProvider = "";

  if (ENV.twilioAccountSid && ENV.twilioAuthToken) {
    const { twilioLookup } = await import("./twilio");
    result = await twilioLookup(phone);
    usedProvider = "twilio";
  }

  if (!result.ok && ENV.veriphoneApiKey) {
    const { veriphoneLookup } = await import("./veriphone");
    result = await veriphoneLookup(phone);
    usedProvider = "veriphone";
  }

  if (result.ok && normalized.startsWith("+")) {
    await upsertPhoneLookup({
      phone: result.phone_number || normalized,
      valid: result.valid === true ? "yes" : result.valid === false ? "no" : "unknown",
      lineType: result.line_type || "",
      carrier: result.carrier || "",
      nationalFormat: result.national_format || "",
      provider: usedProvider,
    });
  }
  return { ...result, fromCache: false };
}
