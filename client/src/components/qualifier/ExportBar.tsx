import { useState } from "react";
import { type LeadRecord } from "@shared/qualify";
import {
  buildSheetRows,
  SHEET_HEADERS,
  toCSV,
  download,
  sanitizeBase,
  stamp,
  isSmsLead,
  isCallLead,
} from "@/lib/csv";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import {
  Download,
  CheckCircle2,
  Database,
  MessageSquare,
  PhoneCall,
  Sheet,
  Loader2,
} from "lucide-react";
import { toast } from "sonner";

export function ExportBar({
  leads,
  fileName,
  sessionId,
}: {
  leads: LeadRecord[];
  headers?: string[];
  fileName: string;
  sessionId: number | null;
}) {
  const [open, setOpen] = useState(false);
  const base = sanitizeBase(fileName);

  const sheetsStatus = trpc.leads.sheetsStatus.useQuery(undefined, { staleTime: 60_000 });
  const pushToSheet = trpc.leads.exportToSheet.useMutation();
  const sheetsConfigured = Boolean(sheetsStatus.data?.configured);

  const exportSheet = (label: string, pool: LeadRecord[], suffix: string) => {
    if (!pool.length) return toast.error(`No ${label} to export.`);
    download(
      `${base}_${suffix}_${stamp()}.csv`,
      toCSV(SHEET_HEADERS as unknown as string[], buildSheetRows(pool), { excelSafePhones: true }),
    );
    toast.success(`Exported ${pool.length} ${label}.`);
  };

  const runSheetPush = () => {
    if (sessionId == null) return toast.error("Open a session first.");
    setOpen(false);
    const toastId = toast.loading("Pushing SMS leads into the master sheet…");
    pushToSheet.mutate(
      { sessionId, scope: "sms" },
      {
        onSuccess: (r) => {
          const states = r.byState.map((s) => `${s.state} (${s.count})`).join(", ");
          const skipped = r.skipped.reduce((n, s) => n + s.count, 0);
          toast.success(
            r.pushed
              ? `Pushed ${r.pushed} leads → ${states}${skipped ? ` · ${skipped} skipped (no matching state tab)` : ""}`
              : "Nothing pushed — no leads matched a state tab.",
            { id: toastId, duration: 8000 },
          );
        },
        onError: (e) => toast.error(e.message, { id: toastId }),
      },
    );
  };

  const actions = [
    {
      key: "sms",
      label: "SMS list",
      desc: "Mobile leads (textable)",
      icon: <MessageSquare className="h-4 w-4" />,
      run: () => exportSheet("SMS leads", leads.filter(isSmsLead), "sms"),
    },
    {
      key: "call",
      label: "Call list",
      desc: "Landline / VoIP leads",
      icon: <PhoneCall className="h-4 w-4" />,
      run: () => exportSheet("call leads", leads.filter(isCallLead), "call"),
    },
    {
      key: "kept",
      label: "Kept leads",
      desc: "Everything not removed",
      icon: <CheckCircle2 className="h-4 w-4" />,
      run: () => exportSheet("kept leads", leads.filter((l) => !l.qa.removed), "leads"),
    },
    {
      key: "all",
      label: "All leads",
      desc: "Including removed",
      icon: <Database className="h-4 w-4" />,
      run: () => exportSheet("leads", leads, "all"),
    },
  ] as const;

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex h-10 items-center gap-2 rounded-2xl bg-primary px-4 text-sm font-bold text-primary-foreground transition hover:opacity-90 active:scale-[0.98]"
      >
        <Download className="h-4 w-4" /> Export
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="glass-card absolute right-0 z-40 mt-2 w-[300px] origin-top-right rounded-[24px] p-2">
            {/* Push straight into the master Google Sheet, routed by state */}
            <button
              onClick={runSheetPush}
              disabled={!sheetsConfigured || pushToSheet.isPending || sessionId == null}
              className={cn(
                "mb-1.5 flex w-full items-center gap-3 rounded-[18px] border border-primary/40 bg-primary/5 p-3 text-left transition hover:bg-primary/10 active:scale-[0.99] disabled:opacity-40",
              )}
              title={
                sheetsConfigured
                  ? "Append SMS (mobile) leads into each state's tab in the master sheet"
                  : "Google Sheet export not configured"
              }
            >
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground">
                {pushToSheet.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sheet className="h-4 w-4" />}
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-bold">
                  {sheetsConfigured ? "Push SMS leads to Sheet" : "Master Sheet (not configured)"}
                </span>
                <span className="block text-xs text-muted-foreground">
                  SMS (mobile) leads → each state's tab
                </span>
              </span>
            </button>

            <div className="px-2 pb-1.5 pt-1 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              Download CSV · sheet format
            </div>
            <div className="grid grid-cols-1 gap-1.5">
              {actions.map((a) => (
                <button
                  key={a.key}
                  onClick={() => {
                    a.run();
                    setOpen(false);
                  }}
                  className={cn(
                    "flex items-center gap-3 rounded-[18px] border border-transparent bg-muted p-3 text-left transition hover:border-border hover:bg-accent active:scale-[0.99]",
                  )}
                >
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-background text-foreground">
                    {a.icon}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-bold">{a.label}</span>
                    <span className="block text-xs text-muted-foreground">{a.desc}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
