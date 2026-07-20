import { ENV } from "./env";
import type { TwilioLookupResult } from "./twilio";

// Veriphone phone verification (https://veriphone.io). Free tier: 1,000
// lookups/month, no card required. Returns line type (mobile / landline /
// voip / toll_free / ...) and carrier, which is everything the qualifier
// needs to route SMS vs call. Results are normalized into the same
// TwilioLookupResult shape, so downstream code (mapTwilioLineType,
// channelPatchForPhoneType, the phone_lookups cache) works unchanged.
const API = "https://api.veriphone.io/v2/verify";

export function veriphoneConfigured(): boolean {
  return Boolean(ENV.veriphoneApiKey);
}

export async function veriphoneLookup(phone: string): Promise<TwilioLookupResult> {
  if (!veriphoneConfigured()) {
    return { ok: false, error: "Veriphone API key is not configured." };
  }
  const url = new URL(API);
  url.searchParams.set("phone", phone);
  url.searchParams.set("key", ENV.veriphoneApiKey);
  try {
    const res = await fetch(url.toString());
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok || json?.status === "error") {
      return {
        ok: false,
        error: json?.message || json?.error || `Veriphone lookup failed (${res.status}).`,
      };
    }
    // phone_type vocabulary: mobile, landline, fixed_line, fixed_line_or_mobile,
    // voip, toll_free, premium_rate, pager, uan, voicemail, unknown.
    // mapTwilioLineType keys off substrings (mobile / voip / fixed / toll), so
    // passing the raw value through classifies correctly.
    const lineType = String(json?.phone_type ?? "").trim();
    return {
      ok: true,
      phone_number: String(json?.e164 ?? json?.phone ?? phone).trim(),
      national_format: String(json?.local_number ?? json?.international_number ?? "").trim(),
      valid: typeof json?.phone_valid === "boolean" ? json.phone_valid : null,
      line_type: lineType,
      carrier: String(json?.carrier ?? "").trim(),
    };
  } catch (err: any) {
    return { ok: false, error: `Could not reach Veriphone: ${err?.message || String(err)}` };
  }
}
