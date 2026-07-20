"use client";

import { useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Loader2, X, Globe, Search } from "lucide-react";
import { toast } from "sonner";

type Phase = "idle" | "running" | "importing";

const DONE = new Set(["SUCCEEDED"]);
const FAILED = new Set(["FAILED", "ABORTED", "TIMED-OUT", "TIMED_OUT"]);
const MAX_ATTEMPTS = 4; // the BBB actor randomly returns empty; retry a few times.

// One scrape, three niche searches: ";" splits into parallel BBB runs
// server-side and the results are merged + de-duped at import.
const ALL_NICHE = "Foundation Repair; Waterproofing; Crawl Space Repair";

export function ScrapeModal({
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
  const [distance, setDistance] = useState(25);
  const [max, setMax] = useState(100);
  const [nicheOnly, setNicheOnly] = useState(true);
  const [phase, setPhase] = useState<Phase>("idle");
  const [attempt, setAttempt] = useState(0);
  const [runIds, setRunIds] = useState<string[]>([]);
  const [datasetIds, setDatasetIds] = useState<string[]>([]);
  const importingRef = useRef(false); // guard against double-import on repeated polls

  const start = trpc.leads.scrapeBbbStart.useMutation();
  const importRun = trpc.leads.scrapeBbbImport.useMutation();
  const poll = trpc.leads.scrapeBbbPoll.useQuery(
    { runIds },
    { enabled: phase === "running" && runIds.length > 0, refetchInterval: 4000 },
  );

  async function launch(attemptNum: number) {
    setPhase("running");
    setAttempt(attemptNum);
    importingRef.current = false;
    const res = await start.mutateAsync({ search: search.trim(), location: location.trim(), distance });
    setRunIds(res.runs.map((r) => r.runId));
    setDatasetIds(res.runs.map((r) => r.datasetId));
  }

  function reset() {
    setPhase("idle");
    setAttempt(0);
    setRunIds([]);
    setDatasetIds([]);
    importingRef.current = false;
  }

  // React to poll status.
  useEffect(() => {
    if (phase !== "running" || !poll.data || datasetIds.length === 0) return;
    const status = poll.data.status;

    if (DONE.has(status)) {
      if (importingRef.current) return;
      importingRef.current = true;
      setPhase("importing");
      importRun
        .mutateAsync({ datasetIds, max, nicheOnly, fileName: `BBB · ${search} · ${location}` })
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
          const emptyRun =
            e?.data?.code === "BAD_GATEWAY" || /no results this run/i.test(e?.message || "");
          if (emptyRun && attempt < MAX_ATTEMPTS) {
            toast(`BBB came back empty — retrying (${attempt + 1}/${MAX_ATTEMPTS})…`);
            launch(attempt + 1).catch(() => {
              toast.error("Could not restart scrape.");
              setPhase("idle");
            });
          } else {
            toast.error(e?.message || "Import failed.");
            setPhase("idle");
          }
        });
    } else if (FAILED.has(status)) {
      if (attempt < MAX_ATTEMPTS) {
        toast(`Scrape ${status.toLowerCase()} — retrying (${attempt + 1}/${MAX_ATTEMPTS})…`);
        launch(attempt + 1).catch(() => setPhase("idle"));
      } else {
        toast.error(`Scrape ${status.toLowerCase()}. Try again.`);
        setPhase("idle");
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [poll.data, phase, datasetIds]);

  async function run() {
    if (!search.trim() || !location.trim()) {
      toast.error("Enter a keyword and a location.");
      return;
    }
    try {
      await launch(1);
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
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-[linear-gradient(135deg,#1E88FF,#3BA3FF)] text-white shadow-[0_0_22px_rgba(30,136,255,0.35)]">
              <Globe className="h-4 w-4" />
            </span>
            <h2 className="text-lg font-black tracking-tight">Scrape BBB</h2>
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
              {phase === "running" ? "Scraping BBB…" : "Importing leads…"}
              {attempt > 1 ? ` (try ${attempt}/${MAX_ATTEMPTS})` : ""}
            </p>
            <p className="text-xs text-muted-foreground">
              BBB can be flaky — if a run is empty I retry automatically. Keep this window open.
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
                ["Waterproofing", "Waterproofing"] as const,
                ["Crawl Space Repair", "Crawl Space Repair"] as const,
              ].map(([label, value]) => (
                <button
                  key={label}
                  onClick={() => setSearch(value)}
                  className={
                    "rounded-full border px-3 py-1.5 text-xs font-semibold transition " +
                    (search === value
                      ? "border-[#3BA3FF]/50 bg-[#1E88FF]/15 text-[#9fc8ff]"
                      : "border-white/12 bg-white/[0.05] text-muted-foreground hover:bg-white/10")
                  }
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="-mt-1 text-[11px] text-muted-foreground">
              Tip: separate multiple searches with ";" — each runs as its own BBB scrape and
              the results merge into one session, duplicates removed.
            </p>
            <Field label="Location (city, state)">
              <input
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="Dallas, TX"
                className={inputCls}
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Radius (miles)">
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={distance}
                  onChange={(e) => setDistance(Math.max(1, Math.min(100, Number(e.target.value) || 25)))}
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
            </div>
            <label className="flex cursor-pointer items-start gap-2.5 rounded-2xl border border-white/[0.08] bg-white/[0.04] p-3">
              <input
                type="checkbox"
                checked={nicheOnly}
                onChange={(e) => setNicheOnly(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[#1E88FF]"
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
              className="mt-1 inline-flex h-11 w-full items-center justify-center gap-2 rounded-2xl bg-[linear-gradient(135deg,#1E88FF,#3BA3FF)] text-sm font-bold text-primary-foreground shadow-[0_16px_34px_rgba(30,136,255,0.28)] transition hover:brightness-110 active:scale-[0.98]"
            >
              <Search className="h-4 w-4" /> Run scrape
            </button>
            <p className="text-[11px] text-muted-foreground">
              Pulls BBB listings (name, owner phone, city, rating) into a new session. Owner numbers come straight from BBB.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

const inputCls =
  "h-11 w-full rounded-2xl border border-white/[0.1] bg-[#0A142D]/70 px-4 text-sm text-[#EAF0FF] outline-none placeholder:text-muted-foreground/70 focus:border-[#3BA3FF]/60 focus:ring-2 focus:ring-[#1E88FF]/20";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}
