import { ENV } from "./env";
import { normalizePhone, type LookupResult } from "./lookup";

// Twilio Lookup v2 (https://www.twilio.com/docs/lookup/v2-api). The
// line_type_intelligence package returns the line type (mobile / landline /
// voip / fixedVoip / nonFixedVoip / tollFree / ...) and carrier name — exactly
// what the qualifier needs to route SMS vs call. Normalized into the shared
// LookupResult shape so downstream code (mapLineType, channelPatchForPhoneType,
// the phone_lookups cache) works unchanged.
const API = "https://lookups.twilio.com/v2/PhoneNumbers";

export function twilioConfigured(): boolean {
  return Boolean(ENV.twilioAccountSid && ENV.twilioAuthToken);
}

function authHeader(): string {
  const basic = Buffer.from(`${ENV.twilioAccountSid}:${ENV.twilioAuthToken}`).toString("base64");
  return `Basic ${basic}`;
}

export async function twilioLookup(phone: string): Promise<LookupResult> {
  if (!twilioConfigured()) {
    return { ok: false, error: "Twilio credentials are not configured." };
  }
  // Twilio wants an E.164 number in the URL path.
  const e164 = normalizePhone(phone);
  const url = `${API}/${encodeURIComponent(e164)}?Fields=line_type_intelligence`;
  try {
    const res = await fetch(url, { headers: { Authorization: authHeader() } });
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: json?.message || `Twilio lookup failed (${res.status}).` };
    }
    const lti = json?.line_type_intelligence || {};
    // type vocabulary: landline, mobile, fixedVoip, nonFixedVoip, voip, tollFree,
    // personal, unknown. mapLineType keys off substrings (mobile / voip / toll /
    // landline / fixed), and Twilio's values carry the right substrings so the
    // classification lands correctly (tollFree → Toll-free, *Voip → VoIP, etc).
    const lineType = String(lti?.type ?? "").trim();
    return {
      ok: true,
      phone_number: String(json?.phone_number ?? e164).trim(),
      national_format: String(json?.national_format ?? "").trim(),
      valid: typeof json?.valid === "boolean" ? json.valid : null,
      line_type: lineType,
      carrier: String(lti?.carrier_name ?? "").trim(),
    };
  } catch (err: any) {
    return { ok: false, error: `Could not reach Twilio: ${err?.message || String(err)}` };
  }
}
