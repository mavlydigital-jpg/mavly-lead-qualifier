import { ENV } from "./env";

export type TwilioLookupResult = {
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

export function twilioConfigured(): boolean {
  return Boolean(ENV.lookupAccountSid && ENV.lookupAuthToken);
}

// True when ANY lookup path is available: Twilio/TextGrid credentials, a
// Veriphone key (free tier), or the Outscraper key (its Phones Enricher
// doubles as the lookup provider).
export function lookupConfigured(): boolean {
  return (
    twilioConfigured() || Boolean(ENV.veriphoneApiKey) || Boolean(ENV.outscraperApiKey)
  );
}

// Raw (uncached) lookup against the configured provider. Twilio by default;
// set LOOKUP_BASE_URL / LOOKUP_PROVIDER / LOOKUP_ACCOUNT_SID / LOOKUP_AUTH_TOKEN
// to point at a Twilio-compatible API like TextGrid. Routers should call
// cachedLookup() instead so the same number is never paid for twice.
export async function twilioLookup(phone: string): Promise<TwilioLookupResult> {
  if (!twilioConfigured()) {
    return { ok: false, error: "Lookup credentials are not configured." };
  }
  const normalized = normalizePhone(phone);
  if (!normalized || !normalized.startsWith("+")) {
    return { ok: false, error: "Phone number must be a valid U.S. or E.164 number." };
  }
  const endpoint =
    `${ENV.lookupBaseUrl.replace(/\/+$/, "")}/v2/PhoneNumbers/` +
    encodeURIComponent(normalized) +
    "?Fields=line_type_intelligence";
  const auth = Buffer.from(`${ENV.lookupAccountSid}:${ENV.lookupAuthToken}`).toString("base64");

  try {
    const response = await fetch(endpoint, {
      headers: { Authorization: `Basic ${auth}` },
    });
    const payload: any = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        ok: false,
        error: payload?.message || `Twilio lookup failed (${response.status}).`,
      };
    }
    const lti = payload.line_type_intelligence || {};
    return {
      ok: true,
      phone_number: payload.phone_number || normalized,
      national_format: payload.national_format || "",
      valid: payload.valid ?? null,
      line_type: lti.type || "",
      carrier: lti.carrier_name || lti.carrier || "",
    };
  } catch (err: any) {
    return { ok: false, error: `Could not reach Twilio: ${err?.message || String(err)}` };
  }
}

// How long a cached answer stays fresh. Line types rarely change (a number
// porting carrier keeps its type far more often than not), so 90 days is safe.
const CACHE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export type CachedLookupResult = TwilioLookupResult & { fromCache: boolean };

// Cache-first lookup: checks the phone_lookups table before paying the
// provider. Every successful paid lookup is written back, so each unique
// number costs at most one API call per 90 days — across all leads, sessions
// and re-scrapes.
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

  // Provider choice. Forced via LOOKUP_PROVIDER (outscraper / veriphone),
  // otherwise: Twilio/TextGrid when credentials exist, then Veriphone (free
  // 1,000/month), then Outscraper (paid) as the last automatic fallback.
  const { veriphoneConfigured, veriphoneLookup } = await import("./veriphone");
  let result: TwilioLookupResult;
  let provider = ENV.lookupProvider;
  if (ENV.lookupProvider === "outscraper") {
    const { outscraperPhoneLookup } = await import("./outscraper");
    result = await outscraperPhoneLookup(phone);
    provider = "outscraper";
  } else if (ENV.lookupProvider === "veriphone") {
    result = await veriphoneLookup(phone);
    provider = "veriphone";
  } else if (twilioConfigured()) {
    result = await twilioLookup(phone);
  } else if (veriphoneConfigured()) {
    result = await veriphoneLookup(phone);
    provider = "veriphone";
  } else {
    const { outscraperPhoneLookup } = await import("./outscraper");
    result = await outscraperPhoneLookup(phone);
    provider = "outscraper";
  }

  if (result.ok && normalized.startsWith("+")) {
    await upsertPhoneLookup({
      phone: result.phone_number || normalized,
      valid: result.valid === true ? "yes" : result.valid === false ? "no" : "unknown",
      lineType: result.line_type || "",
      carrier: result.carrier || "",
      nationalFormat: result.national_format || "",
      provider,
    });
  }
  return { ...result, fromCache: false };
}
