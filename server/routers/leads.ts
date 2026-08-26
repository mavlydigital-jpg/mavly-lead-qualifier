import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { protectedProcedure, router } from "../_core/trpc";
import {
  createSession,
  listSessions,
  getSession,
  deleteSession,
  updateSessionCount,
  bulkInsertLeads,
  listLeadsBySession,
  updateLeadQa,
  getLead,
} from "../db";
import {
  defaultQa,
  migrateQa,
  detectDuplicates,
  e164Phone,
  mapLineType,
  channelPatchForPhoneType,
  leadPhone,
  type LeadRecord,
  type LeadQa,
} from "@shared/qualify";
import { cachedLookup, lookupConfigured, normalizePhone } from "../_core/lookup";
import {
  apifyConfigured,
  startBbbRuns,
  getRun,
  getDatasetItems,
  mapBbbItemToRow,
  nicheClassForBbb,
  BBB_HEADERS,
} from "../_core/apify";
import {
  outscraperConfigured,
  startMapsRun,
  getMapsRun,
  normalizeStatus,
  mapMapsItemToRow,
  nicheClassForMaps,
  qaFromMapsItem,
  MAPS_HEADERS,
} from "../_core/outscraper";
import {
  sheetsConfigured,
  exportLeadsToSheet,
  isSmsLead,
  isCallLead,
} from "../_core/googleSheets";

// Tolerant enum: accepts "" / null / undefined and maps to the chosen default.
// Several UI toggles emit "" when the user deselects an option. Without this,
// a single deselect would reject the entire qa payload and silently kill
// autosave for the lead.
function tolerantEnum<T extends [string, ...string[]]>(values: T, fallback: T[number]) {
  return z
    .union([z.enum(values), z.literal(""), z.null(), z.undefined()])
    .transform((v) => (v && (values as readonly string[]).includes(v) ? v : fallback)) as unknown as z.ZodType<T[number]>;
}

const leadQaSchema = z
  .object({
    status: tolerantEnum(["Pending", "Review", "Qualified", "Removed"], "Pending"),
    removed: z.boolean(),
    removeReason: z.string(),
    duplicateGroup: z.string(),
    phoneType: tolerantEnum(["Mobile", "Landline", "VoIP", "Toll-free", "Unknown"], "Unknown"),
    phoneValid: tolerantEnum(["Yes", "No", "Unknown"], "Unknown"),
    phoneLineType: z.string(),
    phoneCarrier: z.string(),
    phoneEvidence: z.string(),
    runningAds: tolerantEnum(["Yes", "No", "Unknown"], "Unknown"),
    googleActiveAdCount: z.string(),
    googleAdFormats: z.string(),
    googleAdsNotes: z.string(),
    metaAds: tolerantEnum(["Yes", "No", "Unknown"], "Unknown"),
    metaActiveAdCount: z.string(),
    metaOfferAngle: z.string(),
    metaNotes: z.string(),
    gbpScore: z.number(),
    googleRating: z.string(),
    reviewCount: z.string(),
    gbpNotes: z.string(),
    fitRating: tolerantEnum(["Hot", "Warm", "Cold", "Unrated"], "Unrated"),
    nextStep: z.string(),
    notes: z.string(),
    smsTag: z.boolean(),
    callTag: z.boolean(),
    lastUpdated: z.string(),
  })
  .partial()
  .passthrough();

function ensureOwned<T extends { ownerOpenId: string } | undefined>(
  session: T,
): asserts session is NonNullable<T> {
  if (!session) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Session not found" });
  }
}

function toLeadRecord(row: {
  id: number;
  sessionId: number;
  position: number;
  raw: Record<string, string> | null;
  qa: LeadQa | null;
}): LeadRecord {
  return {
    id: row.id,
    sessionId: row.sessionId,
    position: row.position,
    raw: row.raw || {},
    qa: migrateQa(row.qa),
  };
}

export const leadsRouter = router({
  // "Configured" means a phone lookup provider (ClearoutPhone or Veriphone) is available. The UI buttons key off this.
  lookupStatus: protectedProcedure.query(() => ({
    configured: lookupConfigured(),
  })),

  scrapeStatus: protectedProcedure.query(() => ({
    configured: apifyConfigured(),
  })),

  outscraperStatus: protectedProcedure.query(() => ({
    configured: outscraperConfigured(),
  })),

  // Whether the Google Sheets export is wired up (service account + sheet id).
  sheetsStatus: protectedProcedure.query(() => ({
    configured: sheetsConfigured(),
  })),

  // Push a session's leads straight into the master tracker sheet, routed by
  // state into each state's tab. scope filters which leads go: kept (default),
  // sms (mobile), call (landline/VoIP), or all.
  exportToSheet: protectedProcedure
    .input(
      z.object({
        sessionId: z.number().int(),
        scope: z.enum(["kept", "sms", "call", "all"]).default("kept"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (!sheetsConfigured()) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Google Sheet export isn't configured (service account + sheet id).",
        });
      }
      const session = await getSession(ctx.user.openId, input.sessionId);
      ensureOwned(session);
      const rows = await listLeadsBySession(input.sessionId);
      const all = rows.map(toLeadRecord);
      let records = all;
      if (input.scope === "sms") records = all.filter(isSmsLead);
      else if (input.scope === "call") records = all.filter(isCallLead);
      else if (input.scope === "kept") records = all.filter((l) => !l.qa.removed);
      if (!records.length) {
        // Give a real diagnosis instead of a dead-end error: show what the
        // saved data actually looks like so the operator knows why.
        const kept = all.filter((l) => !l.qa.removed);
        const smsN = kept.filter(isSmsLead).length;
        const callN = kept.filter(isCallLead).length;
        const byType: Record<string, number> = {};
        for (const l of kept) {
          const t = l.qa.phoneType || "Unknown";
          byType[t] = (byType[t] || 0) + 1;
        }
        const typeBreak =
          Object.entries(byType)
            .map(([t, n]) => `${n} ${t}`)
            .join(", ") || "none";
        throw new TRPCError({
          code: "NOT_FOUND",
          message:
            `No ${input.scope.toUpperCase()} leads to push. Of ${kept.length} kept: ${smsN} SMS-eligible, ${callN} Call-eligible ` +
            `· phone types: ${typeBreak}. If these should be SMS, run a Bulk phone check first (Mobile → SMS), ` +
            `or push the Call list instead.`,
        });
      }
      try {
        return await exportLeadsToSheet(records);
      } catch (e: any) {
        throw new TRPCError({ code: "BAD_GATEWAY", message: e?.message || "Google Sheet export failed." });
      }
    }),

  // Kick off an Outscraper Google Maps search. Returns a run id the client
  // polls. Async because a scrape can outlast the serverless timeout.
  scrapeMapsStart: protectedProcedure
    .input(
      z.object({
        search: z.string().trim().min(1).max(120),
        location: z.string().trim().min(1).max(120),
        limit: z.number().int().min(1).max(1000).optional(),
      }),
    )
    .mutation(async ({ input }) => {
      if (!outscraperConfigured()) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Outscraper is not configured." });
      }
      try {
        const run = await startMapsRun(input);
        return { runId: run.runId, status: run.status };
      } catch (e: any) {
        throw new TRPCError({ code: "BAD_GATEWAY", message: e?.message || "Scrape failed to start." });
      }
    }),

  // Poll a running Maps scrape. Returns a normalized status string
  // (SUCCEEDED / RUNNING / FAILED) so the scrape modal can reuse BBB logic.
  scrapeMapsPoll: protectedProcedure
    .input(z.object({ runId: z.string().min(1) }))
    .query(async ({ input }) => {
      if (!outscraperConfigured()) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Outscraper is not configured." });
      }
      const run = await getMapsRun(input.runId);
      return { status: normalizeStatus(run.status) };
    }),

  // Pull results from a finished Maps scrape and import them as a new session,
  // capped at `max` rows. Mirrors the BBB import so dedup / phone lookup /
  // export all work unchanged.
  scrapeMapsImport: protectedProcedure
    .input(
      z.object({
        runId: z.string().min(1),
        max: z.number().int().min(1).max(1000),
        fileName: z.string().max(512),
        nicheOnly: z.boolean().optional().default(true),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (!outscraperConfigured()) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Outscraper is not configured." });
      }
      const run = await getMapsRun(input.runId);
      if (!run.done) {
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message: "Scrape isn't finished yet — give it a moment and try again.",
        });
      }
      if (run.items.length === 0) {
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message: "Google Maps returned no results for that search. Try a broader keyword or location.",
        });
      }
      // Classify each business into strong / maybe / off. With the niche filter
      // on we drop only the clearly off-niche ones; "maybe" (generic category,
      // could be a real foundation/waterproofing co listed as "Contractor") is
      // kept but flagged Review so nothing on-niche is silently lost. With the
      // filter off, everything is kept as-is.
      const classified = run.items.map((item) => ({
        item,
        cls: input.nicheOnly ? nicheClassForMaps(item) : ("strong" as const),
      }));
      const kept = classified.filter((c) => c.cls !== "off");
      const dropped = run.items.length - kept.length;
      // Strong matches first so the row cap never fills up with "maybe"s and
      // pushes out confirmed in-niche leads.
      kept.sort((a, b) => (a.cls === b.cls ? 0 : a.cls === "strong" ? -1 : 1));
      // Keep each item paired with its mapped row so the phone enrichment
      // (carrier type) can seed the lead's QA at import time.
      const prepared = kept
        .slice(0, input.max)
        .map(({ item, cls }) => ({ row: mapMapsItemToRow(item), item, cls }))
        .filter(({ row }) => row["Company Name"] || row.Phone);
      const rows = prepared.map(({ row }) => row);
      if (rows.length === 0) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: input.nicheOnly
            ? `Found ${run.items.length} businesses but none were foundation / waterproofing / crawl space. Try another keyword, or uncheck the niche filter.`
            : "No usable leads in this scrape.",
        });
      }
      const review = prepared.filter(({ cls }) => cls === "maybe").length;
      const sessionId = await createSession({
        ownerOpenId: ctx.user.openId,
        fileName: input.fileName,
        headers: [...MAPS_HEADERS],
        leadCount: rows.length,
      });
      await bulkInsertLeads(
        prepared.map(({ row, item, cls }, idx) => ({
          sessionId,
          position: idx,
          raw: row,
          // Seed QA from the Outscraper phone enrichment so leads land
          // pre-classified (Mobile → SMS, VoIP/Landline → call). "maybe" leads
          // come in as Review with a note so the operator confirms the niche.
          qa: {
            ...defaultQa(),
            ...qaFromMapsItem(item),
            ...(cls === "maybe"
              ? {
                  status: "Review" as const,
                  notes: "Generic category — confirm it's foundation / waterproofing / crawl space",
                }
              : {}),
          },
        })),
      );
      return { sessionId, imported: rows.length, dropped, review };
    }),

  // Kick off a BBB scrape — one parallel Apify run per ";"-separated niche
  // term (see startBbbRuns). Returns all run references the client polls.
  // Async (not run-sync) because a scrape can outlast the serverless timeout.
  scrapeBbbStart: protectedProcedure
    .input(
      z.object({
        search: z.string().trim().min(1).max(120),
        location: z.string().trim().min(1).max(120),
        distance: z.number().int().min(1).max(100).optional(),
      }),
    )
    .mutation(async ({ input }) => {
      if (!apifyConfigured()) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Apify is not configured." });
      }
      try {
        const runs = await startBbbRuns(input);
        return {
          runs: runs.map((r) => ({ runId: r.runId, datasetId: r.datasetId })),
        };
      } catch (e: any) {
        throw new TRPCError({ code: "BAD_GATEWAY", message: e?.message || "Scrape failed to start." });
      }
    }),

  // Poll the running scrape(s). Aggregates the per-run Apify statuses into a
  // single status string: any failure → that failure, all done → SUCCEEDED,
  // otherwise RUNNING.
  scrapeBbbPoll: protectedProcedure
    .input(z.object({ runIds: z.array(z.string().min(1)).min(1).max(10) }))
    .query(async ({ input }) => {
      if (!apifyConfigured()) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Apify is not configured." });
      }
      const runs = await Promise.all(input.runIds.map((id) => getRun(id)));
      const statuses = runs.map((r) => r.status);
      const failed = statuses.find((s) =>
        ["FAILED", "ABORTED", "TIMED-OUT", "TIMED_OUT"].includes(s),
      );
      const status = failed ?? (statuses.every((s) => s === "SUCCEEDED") ? "SUCCEEDED" : "RUNNING");
      return { status };
    }),

  // Pull results from a finished scrape and import them as a new session,
  // capped at `max` rows. Mirrors the CSV upload path so downstream tooling
  // (dedup, phone lookup, export) works unchanged.
  scrapeBbbImport: protectedProcedure
    .input(
      z.object({
        datasetIds: z.array(z.string().min(1)).min(1).max(10),
        max: z.number().int().min(1).max(1000),
        fileName: z.string().max(512),
        // When true, keep only foundation/waterproofing/crawl-space businesses
        // and drop general contractors, home builders, painters, etc.
        nicheOnly: z.boolean().optional().default(true),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (!apifyConfigured()) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Apify is not configured." });
      }
      // Pull extra items when filtering so we can still hit `max` keepers.
      // The budget is split across the niche-term datasets so a multi-term
      // scrape imports a balanced mix instead of all-foundation-repair.
      const fetchCount = input.nicheOnly ? Math.min(1000, input.max * 5) : input.max;
      const perDataset = Math.max(1, Math.ceil(fetchCount / input.datasetIds.length));
      const lists = await Promise.all(
        input.datasetIds.map((id) => getDatasetItems(id, perDataset)),
      );
      // Merge + de-dupe: the same company often matches two niche terms (e.g.
      // "X Foundation & Waterproofing"). Key on name+digits-of-phone so it's
      // imported once. Items with neither name nor phone pass through (the
      // row mapper drops them later anyway).
      const seen = new Set<string>();
      const items = lists.flat().filter((it) => {
        const phone = Array.isArray(it?.phone) ? it.phone[0] : it?.phone || "";
        const key =
          String(it?.businessName || "").trim().toLowerCase() +
          "|" +
          String(phone).replace(/\D/g, "");
        if (key === "|") return true;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      // The actor occasionally finishes "successfully" with an empty dataset
      // (BBB anti-bot / transient). Don't create an empty session — tell the
      // user to re-run.
      if (items.length === 0) {
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message: "BBB returned no results this run (the scraper is sometimes flaky). Tap Run again.",
        });
      }
      // Tri-state classify (see scrapeMapsImport for the rationale): drop only
      // clearly off-niche businesses; keep "maybe" (generic category) flagged
      // Review so a real foundation/waterproofing co listed generically isn't
      // lost. Filter off → keep everything as strong.
      const classified = items.map((item) => ({
        item,
        cls: input.nicheOnly ? nicheClassForBbb(item) : ("strong" as const),
      }));
      const kept = classified.filter((c) => c.cls !== "off");
      const dropped = items.length - kept.length;
      // Strong first so the row cap doesn't fill with "maybe"s.
      kept.sort((a, b) => (a.cls === b.cls ? 0 : a.cls === "strong" ? -1 : 1));
      const prepared = kept
        .slice(0, input.max)
        .map(({ item, cls }) => ({ row: mapBbbItemToRow(item), cls }))
        .filter(({ row }) => row["Company Name"] || row.Phone);
      const rows = prepared.map(({ row }) => row);
      // Got businesses, but none in-niche after filtering.
      if (rows.length === 0) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: input.nicheOnly
            ? `Found ${items.length} businesses but none were foundation / waterproofing / crawl space. Try another keyword, or uncheck the niche filter.`
            : "No usable leads in this scrape.",
        });
      }
      const review = prepared.filter(({ cls }) => cls === "maybe").length;
      const sessionId = await createSession({
        ownerOpenId: ctx.user.openId,
        fileName: input.fileName,
        headers: [...BBB_HEADERS],
        leadCount: rows.length,
      });
      await bulkInsertLeads(
        prepared.map(({ row, cls }, idx) => ({
          sessionId,
          position: idx,
          raw: row,
          qa:
            cls === "maybe"
              ? {
                  ...defaultQa(),
                  status: "Review" as const,
                  notes: "Generic category — confirm it's foundation / waterproofing / crawl space",
                }
              : defaultQa(),
        })),
      );
      return { sessionId, imported: rows.length, dropped, review };
    }),

  listSessions: protectedProcedure.query(async ({ ctx }) => {
    return listSessions(ctx.user.openId);
  }),

  createSession: protectedProcedure
    .input(
      z.object({
        fileName: z.string().max(512),
        headers: z.array(z.string()),
        rows: z.array(z.record(z.string(), z.string())),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const sessionId = await createSession({
        ownerOpenId: ctx.user.openId,
        fileName: input.fileName,
        headers: input.headers,
        leadCount: input.rows.length,
      });
      if (input.rows.length) {
        await bulkInsertLeads(
          input.rows.map((raw, idx) => ({
            sessionId,
            position: idx,
            raw,
            qa: defaultQa(),
          })),
        );
      }
      return { sessionId };
    }),

  deleteSession: protectedProcedure
    .input(z.object({ sessionId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      await deleteSession(ctx.user.openId, input.sessionId);
      return { success: true } as const;
    }),

  listLeads: protectedProcedure
    .input(z.object({ sessionId: z.number().int() }))
    .query(async ({ ctx, input }) => {
      const session = await getSession(ctx.user.openId, input.sessionId);
      if (!session) return { session: null, leads: [] };
      const rows = await listLeadsBySession(input.sessionId);
      return { session, leads: rows };
    }),

  updateQa: protectedProcedure
    .input(
      z.object({
        sessionId: z.number().int(),
        leadId: z.number().int(),
        qa: leadQaSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const session = await getSession(ctx.user.openId, input.sessionId);
      ensureOwned(session);
      const existing = await getLead(input.leadId);
      if (!existing || existing.sessionId !== input.sessionId) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Lead not found" });
      }
      const merged: LeadQa = {
        ...migrateQa(existing.qa),
        ...(input.qa as Partial<LeadQa>),
        lastUpdated: new Date().toISOString(),
      };
      await updateLeadQa(input.leadId, merged);
      return { success: true } as const;
    }),

  phoneLookup: protectedProcedure
    .input(z.object({ sessionId: z.number().int(), leadId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      if (!lookupConfigured()) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "No lookup provider configured (need a ClearoutPhone or Veriphone API key).",
        });
      }
      const session = await getSession(ctx.user.openId, input.sessionId);
      ensureOwned(session);
      const existing = await getLead(input.leadId);
      if (!existing || existing.sessionId !== input.sessionId) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Lead not found" });
      }
      const record = toLeadRecord(existing);
      const phone = leadPhone(record);
      if (!phone) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Lead has no phone number." });
      }
      // Cache-first: a number already looked up (any lead, any session, last
      // 90 days) answers from the phone_lookups table instead of hitting the
      // API again. The manual button is the recheck path, so it still always
      // returns a fresh patch — just not always a fresh API call.
      const result = await cachedLookup(phone);
      if (!result.ok) {
        throw new TRPCError({ code: "BAD_GATEWAY", message: result.error || "Phone lookup failed." });
      }
      // Return only the lookup-derived patch. The client applies it via the
      // autosave queue so unsaved local edits aren't blown away.
      const phoneType = mapLineType(result.line_type);
      const patch: Partial<LeadQa> = {
        phoneType,
        phoneValid: result.valid === false ? "No" : result.valid === true ? "Yes" : "Unknown",
        phoneLineType: result.line_type || "",
        phoneCarrier: result.carrier || "",
        phoneEvidence: [
          result.national_format || result.phone_number || normalizePhone(phone),
          result.line_type ? `type=${result.line_type}` : "",
          result.carrier ? `carrier=${result.carrier}` : "",
        ]
          .filter(Boolean)
          .join(" · "),
        // VoIP → route to calling (texts unreliable on VoIP).
        ...channelPatchForPhoneType(phoneType),
      };
      return { patch };
    }),

  phoneBulkLookup: protectedProcedure
    .input(z.object({ sessionId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      if (!lookupConfigured()) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "No lookup provider configured (need a ClearoutPhone or Veriphone API key).",
        });
      }
      const session = await getSession(ctx.user.openId, input.sessionId);
      ensureOwned(session);
      const rows = await listLeadsBySession(input.sessionId);
      const pending = rows
        .map(toLeadRecord)
        .filter(
          (l) =>
            !l.qa.removed &&
            !l.qa.phoneEvidence &&
            // Skip leads Outscraper's Phone Enricher already classified at
            // scrape time — running the phone lookup on them fetches the same line-type
            // data a second time. The single-lead recheck button remains the
            // manual override for any lead the enricher got wrong.
            !l.qa.outscraperLineType &&
            Boolean(leadPhone(l)),
        );

      // Look up AND persist server-side. Auto-tagging a whole list of leads
      // from the browser can't be trusted to save every row (batch autosave
      // races), so the bulk check now writes the classification + channel tag
      // straight to the DB. Mobile → SMS, VoIP/Landline → Call. The patches are
      // still returned so the client updates the panel instantly.
      let failed = 0;
      let tagged = 0;
      const patches: { leadId: number; patch: Partial<LeadQa> }[] = [];
      const BATCH = 8;
      for (let i = 0; i < pending.length; i += BATCH) {
        const slice = pending.slice(i, i + BATCH);
        const results = await Promise.all(
          slice.map(async (lead) => {
            const phone = leadPhone(lead);
            // Cache-first (see cachedLookup): duplicate numbers across leads,
            // sessions and re-runs cost one API call total, not one each.
            const result = await cachedLookup(phone);
            if (!result.ok) {
              failed++;
              return null;
            }
            const phoneType = mapLineType(result.line_type);
            // Channel auto-tag: Mobile is textable (SMS), everything else valid
            // is call-only. This is what the SMS/Call export & sheet push read.
            const autoTag: Partial<LeadQa> =
              phoneType === "Mobile"
                ? { smsTag: true, callTag: false, status: "Qualified" }
                : phoneType === "VoIP" || phoneType === "Landline" || phoneType === "Toll-free"
                  ? { callTag: true, smsTag: false, status: "Qualified" }
                  : {};
            if (Object.keys(autoTag).length) tagged++;
            const patch: Partial<LeadQa> = {
              phoneType,
              phoneValid:
                result.valid === false ? "No" : result.valid === true ? "Yes" : "Unknown",
              phoneLineType: result.line_type || "",
              phoneCarrier: result.carrier || "",
              phoneEvidence: [
                result.national_format || result.phone_number || e164Phone(phone),
                result.line_type ? `type=${result.line_type}` : "",
                result.carrier ? `carrier=${result.carrier}` : "",
              ]
                .filter(Boolean)
                .join(" · "),
              ...autoTag,
            };
            // Persist the merged qa so the tag is durable, not just in the browser.
            const merged: LeadQa = {
              ...lead.qa,
              ...patch,
              lastUpdated: new Date().toISOString(),
            };
            await updateLeadQa(lead.id, merged);
            return { leadId: lead.id, patch };
          }),
        );
        for (const r of results) if (r) patches.push(r);
      }
      return { total: pending.length, checked: patches.length, failed, tagged, patches };
    }),

  // Force-tag every kept lead in a session as SMS or Call, no phone API needed.
  // For pre-sorted lists (e.g. a list the operator already knows is all mobile)
  // or when the lookup providers are unavailable. Writes straight to the DB.
  tagAll: protectedProcedure
    .input(z.object({ sessionId: z.number().int(), channel: z.enum(["sms", "call"]) }))
    .mutation(async ({ ctx, input }) => {
      const session = await getSession(ctx.user.openId, input.sessionId);
      ensureOwned(session);
      const rows = await listLeadsBySession(input.sessionId);
      const records = rows
        .map(toLeadRecord)
        .filter((l) => !l.qa.removed && Boolean(leadPhone(l)));
      let tagged = 0;
      for (const l of records) {
        const merged: LeadQa = {
          ...l.qa,
          smsTag: input.channel === "sms",
          callTag: input.channel === "call",
          status: "Qualified",
          lastUpdated: new Date().toISOString(),
        };
        await updateLeadQa(l.id, merged);
        tagged++;
      }
      return { tagged };
    }),

  dedup: protectedProcedure
    .input(z.object({ sessionId: z.number().int() }))
    .mutation(async ({ ctx, input }) => {
      const session = await getSession(ctx.user.openId, input.sessionId);
      ensureOwned(session);
      const rows = await listLeadsBySession(input.sessionId);
      const records = rows.map(toLeadRecord);
      const { removedIds, updates } = detectDuplicates(records);
      for (const id of removedIds) {
        const lead = records.find((l) => l.id === id);
        const patch = updates.get(id);
        if (!lead || !patch) continue;
        const nextQa: LeadQa = {
          ...lead.qa,
          removed: true,
          status: "Removed",
          removeReason: patch.reason,
          duplicateGroup: patch.group,
          notes: patch.note,
          lastUpdated: new Date().toISOString(),
        };
        await updateLeadQa(id, nextQa);
      }
      const keptCount = records.length - removedIds.length;
      await updateSessionCount(input.sessionId, keptCount);
      return { removed: removedIds.length, kept: keptCount };
    }),
});
