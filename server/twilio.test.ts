import { describe, expect, it } from "vitest";
import {
  twilioLookup,
  twilioConfigured,
  lookupConfigured,
  normalizePhone,
} from "./_core/twilio";

describe("lookup helper", () => {
  it("normalizes phone numbers to E.164", () => {
    expect(normalizePhone("(555) 111-2222")).toBe("+15551112222");
    expect(normalizePhone("1-555-111-2222")).toBe("+15551112222");
  });

  it("has at least one lookup provider configured", () => {
    // Passes with Twilio/TextGrid credentials OR just an Outscraper key.
    expect(lookupConfigured()).toBe(true);
  });

  // Live Twilio call — only meaningful when Twilio/TextGrid credentials exist.
  // Skipped when running Outscraper-only (no Twilio account needed anymore).
  it.skipIf(!twilioConfigured())(
    "performs a live lookup with the configured credentials",
    async () => {
      // Twilio's public test number used for documentation examples.
      const result = await twilioLookup("+15108675310");
      if (!result.ok) {
        throw new Error(`Lookup failed — credentials may be invalid: ${result.error}`);
      }
      expect(result.ok).toBe(true);
      expect(result.phone_number).toContain("+1510867531");
    },
    20000,
  );
});
