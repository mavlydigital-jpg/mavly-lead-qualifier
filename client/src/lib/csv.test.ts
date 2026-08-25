import { describe, expect, it } from "vitest";
import { parseCSV, toCSV, buildSheetRows, SHEET_HEADERS, stripCompanySuffix } from "./csv";
import { defaultQa, type LeadRecord } from "@shared/qualify";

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
  it("escapes special chars and wraps phones for excel safety", () => {
    const csv = toCSV(["Business Name", "Phone"], [{ "Business Name": "Acme, Inc", Phone: "+15551112222" }], {
      excelSafePhones: true,
    });
    expect(csv).toContain('"Acme, Inc"');
    expect(csv).toContain('="+15551112222"');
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
    expect(rows[0].Phone).toBe("5551112222");
    expect(rows[0].Email).toBe("hi@ace.com");
    expect(rows[0]["Job Category"]).toBe("Waterproofing");
  });
});
