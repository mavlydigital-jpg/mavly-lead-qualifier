import { describe, expect, it } from "vitest";
import { parseCSV, toCSV, buildSheetRows, SHEET_HEADERS, stripCompanySuffix } from "./csv";
import { defaultQa, type LeadRecord, formatPhoneExport } from "@shared/qualify";

function makeLead(id: number, raw: Record<string, string>, qa: Partial<ReturnType<typeof defaultQa>> = {}): LeadRecord {
  return { id, sessionId: 1, position: id, raw, qa: { ...defaultQa(), ...qa } };
}

describe("parseCSV", () => {
  it("parses headers and rows", () => {
    const { headers, rows } = parseCSV("Company Name,Phone\nAcme,5551112222\nBeta,5553334444");
    expect(headers).toEqual(["Company Name", "Phone"]);
    expect(rows.length).toBe(2);
    expect(rows[0]["Company Name"]).toBe("Acme");
  });

  it("handles quoted fields with commas and newlines", () => {
    const { rows } = parseCSV('Company Name,Notes\n"Acme, Inc","Line1\nLine2"');
    expect(rows[0]["Company Name"]).toBe("Acme, Inc");
    expect(rows[0]["Notes"]).toBe("Line1\nLine2");
  });

  it("handles escaped quotes", () => {
    const { rows } = parseCSV('Name\n"He said ""hi"""');
    expect(rows[0]["Name"]).toBe('He said "hi"');
  });
});

describe("toCSV", () => {
  it("escapes special chars and emits plain E.164 phones (no excel wrapper)", () => {
    const csv = toCSV(["Business Name", "Phone"], [{ "Business Name": "Acme, Inc", Phone: "+15551112222" }]);
    expect(csv).toContain('"Acme, Inc"');
    expect(csv).toContain("+15551112222");
    expect(csv).not.toContain('="');
  });
});

describe("formatPhoneExport", () => {
  it("normalizes to E.164 and strips apostrophes / spaces / parens", () => {
    expect(formatPhoneExport("+1 (440) 856-9502")).toBe("+14408569502");
    expect(formatPhoneExport("'+1 (440) 856-9502")).toBe("+14408569502");
    expect(formatPhoneExport("17404537000")).toBe("+17404537000");
    expect(formatPhoneExport("(440) 856-9502")).toBe("+14408569502");
    expect(formatPhoneExport("")).toBe("");
  });
});

describe("stripCompanySuffix", () => {
  it("strips LLC / Inc / Corp / Co suffixes", () => {
    expect(stripCompanySuffix("Ace Waterproofing LLC")).toBe("Ace Waterproofing");
    expect(stripCompanySuffix("Ace Waterproofing, Inc.")).toBe("Ace Waterproofing");
    expect(stripCompanySuffix("Ace Waterproofing Co")).toBe("Ace Waterproofing");
    expect(stripCompanySuffix("Ace Foundation Corp.")).toBe("Ace Foundation");
  });

  it("leaves clean names untouched", () => {
    expect(stripCompanySuffix("Ace Waterproofing")).toBe("Ace Waterproofing");
  });
});

describe("buildSheetRows", () => {
  it("produces exactly the sheet's columns with a stripped business name", () => {
    const lead = makeLead(1, {
      "Company Name": "Ace Waterproofing LLC",
      Phone: "5551112222",
      Email: "hi@ace.com",
      Website: "ace.com",
      City: "Austin",
      State: "TX",
      "Job Category": "Waterproofing",
    });
    const rows = buildSheetRows([lead]);
    expect(Object.keys(rows[0])).toEqual([...SHEET_HEADERS]);
    expect(rows[0]["Business Name"]).toBe("Ace Waterproofing");
    expect(rows[0].Phone).toBe("+15551112222");
    expect(rows[0].Email).toBe("hi@ace.com");
    expect(rows[0]["Job Category"]).toBe("Waterproofing");
  });

  it("fills the GHL cold-outreach columns from niche + phone type", () => {
    const lead = makeLead(
      2,
      {
        "Business Name": "Mr Mold",
        Phone: "+12317146651",
        Niche: "Mold Remediation",
        City: "Alden",
        State: "Michigan",
      },
      { phoneType: "VoIP" },
    );
    const rows = buildSheetRows([lead]);
    expect(rows[0]["Service"]).toBe("Mold Remediation");
    expect(rows[0]["Phone Type"]).toBe("VoIP");
    expect(rows[0]["Trade"]).toBe("Mold Remediation");
    expect(rows[0]["job_1"]).toBe("Mold Remediation");
    expect(rows[0]["job_2"]).toBe("");
    expect(rows[0]["ticket_range"]).toBe("$2,000-$6,000");
    expect(rows[0]["search_term"]).toBe("Mold Remediation");
    // Job Category also falls back to the scraped Niche now.
    expect(rows[0]["Job Category"]).toBe("Mold Remediation");
  });

  it("leaves Phone Type blank when the type is Unknown", () => {
    const lead = makeLead(3, { "Business Name": "X", Phone: "+15551110000", Niche: "Waterproofing" });
    const rows = buildSheetRows([lead]);
    expect(rows[0]["Phone Type"]).toBe("");
    expect(rows[0]["ticket_range"]).toBe("$3,000-$15,000");
  });
});
