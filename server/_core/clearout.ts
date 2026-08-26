import { ENV } from "./env";
import { normalizePhone, type LookupResult } from "./lookup";

// ClearoutPhone validation (https://clearoutphone.io). Instant single-number
// validation returns the line type (mobile / fixed_line / voip / toll_free /
// ...) and carrier — exactly what the qualifier needs to route SMS vs call.
// Normalized into the shared LookupResult shape so downstream code
// (mapLineType, channelPatchForPhoneType, the phone_lookups cache) is unchanged.
const API = "https://api.clearoutphone.io/v1/phonenumber/validate";

export function clearoutConfigured(): boolean {
  return Boolean(ENV.clearoutApiKey);
}

export async function clearoutLookup(phone: string): Promise<LookupResult> {
  if (!clearoutConfigured()) {
    return { ok: false, error: "ClearoutPhone API key is not configured." };
  }
  // ClearoutPhone wants the number in the POST body; send E.164 so it needs no
  // country_code guess.
  const e164 = normalizePhone(phone);
  try {
    const res = await fetch(API, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ENV.clearoutApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ number: e164 }),
    });
    const json: any = await res.json().catch(() => ({}));
    // Top-level status is "success" | "failed". On failure the message lives on
    // json.error.message (bad token, out of credits, malformed number, ...).
    if (!res.ok || json?.status !== "success") {
      const msg =
        json?.error?.message ||
        json?.message ||
        `ClearoutPhone lookup failed (${res.status}).`;
      return { ok: false, error: msg };
    }
    const data = json?.data ?? {};
    // line_type vocabulary: mobile, fixed_line, voip, toll_free, premium_rate,
    // pager, unknown, ... mapLineType keys off substrings (mobile / voip / toll
    // / landline / fixed), and these values carry the right substrings
    // (fixed_line -> Landline, toll_free -> Toll-free, voip -> VoIP).
    const lineType = String(data?.line_type ?? "").trim();
    // data.status is "valid" | "invalid" for the number itself.
    const numberStatus = String(data?.status ?? "").trim().toLowerCase();
    return {
      ok: true,
      phone_number: String(data?.e164_format ?? e164).trim(),
      national_format: String(data?.local_format ?? data?.international_format ?? "").trim(),
      valid: numberStatus === "valid" ? true : numberStatus === "invalid" ? false : null,
      line_type: lineType,
      carrier: String(data?.carrier ?? "").trim(),
    };
  } catch (err: any) {
    return { ok: false, error: `Could not reach ClearoutPhone: ${err?.message || String(err)}` };
  }
}
