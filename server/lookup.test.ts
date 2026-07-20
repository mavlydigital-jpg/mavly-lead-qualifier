import { describe, expect, it } from "vitest";
import { normalizePhone, lookupConfigured } from "./_core/lookup";
import { veriphoneConfigured, veriphoneLookup } from "./_core/veriphone";

describe("lookup helper", () => {
  it("normalizes phone numbers to E.164", () => {
    expect(normalizePhone("(555) 111-2222")).toBe("+15551112222");
    expect(normalizePhone("1-555-111-2222")).toBe("+15551112222");
  });

  it("reports configured when a Veriphone key is present", () => {
    // lookupConfigured() is true iff VERIPHONE_API_KEY is set.
    expect(lookupConfigured()).toBe(veriphoneConfigured());
  });

  // Live Veriphone call — only meaningful when a Veriphone key exists.
  it.skipIf(!veriphoneConfigured())(
    "performs a live lookup with the configured Veriphone key",
    async () => {
      const result = await veriphoneLookup("+14155552671");
      if (!result.ok) {
        throw new Error(`Lookup failed — key may be invalid: ${result.error}`);
      }
      expect(result.ok).toBe(true);
      expect(result.phone_number).toContain("+1415555267");
    },
    20000,
  );
});
