"use client";

import { useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Loader2, X, MapPin, Search } from "lucide-react";
import { toast } from "sonner";

type Phase = "idle" | "running" | "importing";

const DONE = new Set(["SUCCEEDED"]);
const FAILED = new Set(["FAILED"]);

// One scrape, three niche searches: ";" splits into separate Maps queries
// server-side, the row budget is shared, and duplicates aren't double-billed.
// Tight terms = Google returns in-niche pros = fewer paid-then-dropped records.
const ALL_NICHE = "Foundation Repair; Basement Waterproofing; Crawl Space Repair";

export function ScrapeMapsModal({
  open,
  onClose,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  onImported: (sessionId: number) => void;
}) {
  const [search, setSearch] = useState(ALL_NICHE);
  const [location, setLocation] = useState("");
  const [max, setMax] = useState(100);
  const [nicheOnly, setNicheOnly] = useState(true);
  const [phase, setPhase] = useState<Phase>("idle");
  const [runId, setRunId] = useState<string | null>(null);
  const importingRef = useRef(false); // guard against double-import on repeated polls

  const start = trpc.leads.scrapeMapsStart.useMutation();
  const importRun = trpc.leads.scrapeMapsImport.useMutation();
  const poll = trpc.leads.scrapeMapsPoll.useQuery(
    { runId: runId || "" },
    { enabled: phase === "running" && Boolean(runId), refetchInterval: 4000 },
  );

  function reset() {
    setPhase("idle");
    setRunId(null);
    importingRef.current = false;
  }

  async function launch() {
    setPhase("running");
    importingRef.current = false;
    const res = await start.mutateAsync({
      search: search.trim(),
      location: location.trim(),
      limit: max,
    });
    setRunId(res.runId);
  }

  // React to poll status.
  useEffect(() => {
    if (phase !== "running" || !poll.data || !runId) return;
    const status = poll.data.status;

    if (DONE.has(status)) {
      if (importingRef.current) return;
      importingRef.current = true;
      setPhase("importing");
      importRun
        .mutateAsync({ runId, max, nicheOnly, fileName: `Maps · ${search} · ${location}` })
        .then((res) => {
          toast.success(
            [
              `Imported ${res.imported} leads`,
              res.review ? `${res.review} to review` : "",
              res.dropped ? `dropped ${res.dropped} off-niche` : "",
            ]
              .filter(Boolean)
              .join(" · ") + ".",
          );
          reset();
          onImported(res.sessionId);
        })
        .catch((e: any) => {
          toast.error(e?.message || "Import failed.");
          setPhase("idle");
        });
    } else if (FAILED.has(status)) {
      toast.error("Google Maps scrape failed. Try again.");
      setPhase("idle");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [poll.data, phase, runId]);

  async function run() {
    if (!search.trim() || !location.trim()) {
      toast.error("Enter a keyword and a location.");
      return;
    }
    try {
      await launch();
    } catch (e: any) {
      toast.error(e?.message || "Could not start scrape.");
      setPhase("idle");
    }
  }

  if (!open) return null;
  const busy = phase !== "idle";

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-sm">
      <div className="glass-card w-full max-w-md rounded-[28px] p-6">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-[linear-gradient(135deg,#16A34A,#22C55E)] text-white shadow-[0_0_22px_rgba(34,197,94,0.35)]">
              <MapPin className="h-4 w-4" />
            </span>
            <h2 className="text-lg font-black tracking-tight">Scrape Google Maps</h2>
          </div>
          <button
            onClick={() => !busy && onClose()}
            disabled={busy}
            className="grid h-8 w-8 place-items-center rounded-lg text-muted-foreground hover:bg-white/10 disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {busy ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <Loader2 className="h-7 w-7 animate-spin text-primary" />
            <p className="text-sm font-semibold">
              {phase === "running" ? "Scraping Google Maps…" : "Importing leads…"}
            </p>
            <p className="text-xs text-muted-foreground">
              Pulling listings from Google Maps. Keep this window open.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <Field label="Keyword / trade">
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Foundation Repair"
                className={inputCls}
              />
            </Field>
            <div className="-mt-1 flex flex-wrap gap-2">
              {[
                ["All 3 niche terms", ALL_NICHE] as const,
                ["Foundation Repair", "Foundation Repair"] as const,
                ["Waterproofing", "Basement Waterproofing"] as const,
                ["Crawl Space Repair", "Crawl Space Repair"] as const,
              ].map(([label, value]) => (
                <button
                  key={label}
                  onClick={() => setSearch(value)}
                  className={
                    "rounded-full border px-3 py-1.5 text-xs font-semibold transition " +
                    (search === value
                      ? "border-[#22C55E]/50 bg-[#16A34A]/15 text-[#9ff0b8]"
                      : "border-white/12 bg-white/[0.05] text-muted-foreground hover:bg-white/10")
                  }
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="-mt-1 text-[11px] text-muted-foreground">
              Tip: separate multiple searches with ";" — tight niche terms keep off-niche
              businesses (roofers, general contractors) out of the paid results.
            </p>
            <Field label="Location (city, state)">
              <input
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="Dallas, TX"
                className={inputCls}
              />
            </Field>
            <Field label="Max leads to import">
              <input
                type="number"
                min={1}
                max={1000}
                value={max}
                onChange={(e) => setMax(Math.max(1, Math.min(1000, Number(e.target.value) || 100)))}
                className={inputCls}
              />
            </Field>
            <label className="flex cursor-pointer items-start gap-2.5 rounded-2xl border border-white/[0.08] bg-white/[0.04] p-3">
              <input
                type="checkbox"
                checked={nicheOnly}
                onChange={(e) => setNicheOnly(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[#22C55E]"
              />
              <span className="text-xs">
                <span className="font-bold">Foundation niche only</span>
                <span className="block text-[11px] text-muted-foreground">
                  Keep foundation repair, waterproofing & crawl-space pros. Generic listings (e.g. "Contractor") come in marked Review; only clear off-niche (roofers, plumbers, etc.) is dropped.
                </span>
              </span>
            </label>
            <button
              onClick={run}
              className="mt-1 inline-flex h-11 w-full items-center justify-center gap-2 rounded-2xl bg-[linear-gradient(135deg,#16A34A,#22C55E)] text-sm font-bold text-white shadow-[0_16px_34px_rgba(34,197,94,0.28)] transition hover:brightness-110 active:scale-[0.98]"
            >
              <Search className="h-4 w-4" /> Run scrape
            </button>
            <p className="text-[11px] text-muted-foreground">
              Pulls Google Maps listings (name, phone, website, city, rating) into a new session. Phone numbers only — built for cold calling & SMS.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

const inputCls =
  "h-11 w-full rounded-2xl border border-white/[0.1] bg-[#0A142D]/70 px-4 text-sm text-[#EAF0FF] outline-none placeholder:text-muted-foreground/70 focus:border-[#22C55E]/60 focus:ring-2 focus:ring-[#16A34A]/20";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}
