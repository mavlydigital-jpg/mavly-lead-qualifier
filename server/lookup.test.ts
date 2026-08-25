import { describe, expect, it } from "vitest";
import { normalizePhone, lookupConfigured } from "./_core/lookup";
import { twilioConfigured } from "./_core/twilio";
import { veriphoneConfigured } from "./_core/veriphone";

describe("lookup helper", () => {
  it("normalizes phone numbers to E.164", () => {
    expect(normalizePhone("(555) 111-2222")).toBe("+15551112222");
    expect(normalizePhone("1-555-111-2222")).toBe("+15551112222");
  });

  it("is configured when EITHER Twilio or Veriphone is set", () => {
    expect(lookupConfigured()).toBe(twilioConfigured() || veriphoneConfigured());
  });
});
