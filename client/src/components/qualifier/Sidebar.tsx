"use client";

import { useMemo } from "react";
import {
  type LeadRecord,
  leadCompany,
  leadOwner,
  leadPhone,
  leadCity,
  leadState,
  leadGrade,
  FILTER_CHIPS,
} from "@shared/qualify";
import { cn } from "@/lib/utils";
import {
  Search,
  UploadCloud,
  FolderOpen,
  FileSpreadsheet,
  ListChecks,
  Sparkles,
} from "lucide-react";

type FilterValue = (typeof FILTER_CHIPS)[number];

export function Sidebar({
  leads,
  currentId,
  onSelect,
  query,
  onQuery,
  filter,
  onFilter,
  onUpload,
  onReset,
  onSwitchSession,
  fileName,
}: {
  leads: LeadRecord[];
  currentId: number | null;
  onSelect: (id: number) => void;
  query: string;
  onQuery: (value: string) => void;
  filter: FilterValue;
  onFilter: (value: FilterValue) => void;
  onUpload: () => void;
  onReset: () => void;
  onSwitchSession: () => void;
  fileName: string;
}) {
  const stats = useMemo(() => {
    const total = leads.length;
    let qualified = 0;
    let removed = 0;
    let reviewed = 0;
    for (const l of leads) {
      if (l.qa.removed) removed++;
      if (l.qa.status === "Qualified") qualified++;
      if (l.qa.status !== "Pending") reviewed++;
    }
    return { total, qualified, removed, reviewed, good: total - removed };
  }, [leads]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return leads.filter((lead) => {
      if (filter === "Pending" && lead.qa.status !== "Pending") return false;
      if (filter === "Qualified" && lead.qa.status !== "Qualified") return false;
      if (filter === "Removed" && !lead.qa.removed) return false;
      if (!q) return true;
      const haystack = [
        leadCompany(lead),
        leadOwner(lead),
        leadPhone(lead),
        leadCity(lead),
        leadState(lead),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [leads, filter, query]);

  return (
    <aside className="flex h-full min-h-0 flex-col gap-3 border-r border-border bg-card p-3 backdrop-blur-2xl">
      <div className="glass-card rounded-[24px] p-3.5">
        <div className="mb-3 flex items-center gap-2.5">
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-2xl bg-primary text-xs font-black text-primary-foreground shadow-sm">
            M
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-sm font-extrabold tracking-tight">Mavly</span>
              <Sparkles className="h-3 w-3 text-muted-foreground" />
            </div>
            <div className="truncate text-[11px] text-muted-foreground">{fileName || "No file loaded"}</div>
          </div>
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            placeholder="Search company, phone, city…"
            className="h-10 w-full rounded-2xl border border-border bg-background pl-9 pr-3 text-xs text-foreground outline-none transition placeholder:text-muted-foreground/70 focus:border-ring focus:ring-2 focus:ring-ring/30"
          />
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {FILTER_CHIPS.map((chip) => (
            <button
              key={chip}
              onClick={() => onFilter(chip)}
              className={cn(
                "rounded-full border px-3 py-1.5 text-[11px] font-bold transition active:scale-[0.95]",
                filter === chip
                  ? "border-ring bg-accent text-foreground shadow-sm"
                  : "border-border bg-muted text-muted-foreground hover:border-border hover:bg-accent hover:text-foreground",
              )}
            >
              {chip}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-4 gap-1.5">
        <StatTile label="Total" value={stats.total} />
        <StatTile label="Review" value={stats.reviewed} />
        <StatTile label="Good" value={stats.good} tone="good" />
        <StatTile label="Out" value={stats.removed} tone="bad" />
      </div>

      <div className="glass-card min-h-0 flex-1 overflow-hidden rounded-[24px]">
        <div className="flex items-center gap-2 border-b border-border px-4 py-3 text-[10px] font-extrabold uppercase tracking-[0.18em] text-muted-foreground">
          <ListChecks className="h-3.5 w-3.5" />
          Leads
          <span className="ml-auto rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-black text-foreground">
            {filtered.length}
          </span>
        </div>
        <div className="h-[calc(100%-38px)] overflow-y-auto p-2">
          {!filtered.length ? (
            <div className="grid h-full place-items-center px-6 text-center">
              <div className="text-xs text-muted-foreground">
                <FileSpreadsheet className="mx-auto mb-2 h-6 w-6 opacity-50" />
                No leads match this view.
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {filtered.map((lead) => {
                const grade = leadGrade(lead);
                return (
                  <SidebarLeadItem
                    key={lead.id}
                    lead={lead}
                    grade={grade}
                    active={lead.id === currentId}
                    onClick={() => onSelect(lead.id)}
                  />
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <button
          onClick={onSwitchSession}
          className="flex h-10 items-center justify-center gap-1.5 rounded-2xl border border-border bg-muted text-[11px] font-bold text-muted-foreground transition hover:border-ring hover:bg-accent hover:text-foreground"
        >
          <FolderOpen className="h-3.5 w-3.5" /> Sessions
        </button>
        <button
          onClick={onUpload}
          className="flex h-10 items-center justify-center gap-1.5 rounded-2xl bg-primary text-[11px] font-bold text-primary-foreground shadow-sm transition hover:brightness-110 active:scale-[0.98]"
        >
          <UploadCloud className="h-3.5 w-3.5" /> New
        </button>
      </div>
      <button
        onClick={onReset}
        className="rounded-2xl border border-border bg-muted px-3 py-2 text-[11px] font-semibold text-muted-foreground transition hover:border-border hover:bg-accent hover:text-foreground"
      >
        Switch session
      </button>
    </aside>
  );
}

const gradeBadge: Record<string, string> = {
  good: "bg-muted text-foreground",
  warn: "bg-muted text-foreground",
  bad: "bg-destructive/10 text-destructive",
  blue: "bg-accent text-foreground",
};

function SidebarLeadItem({
  lead,
  grade,
  active,
  onClick,
}: {
  lead: LeadRecord;
  grade: ReturnType<typeof leadGrade>;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "group flex flex-col gap-1 rounded-[18px] border px-3 py-2.5 text-left transition-all active:scale-[0.99]",
        active
          ? "blue-glow border-ring bg-accent"
          : "border-border bg-card hover:border-border hover:bg-accent",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[13px] font-bold tracking-tight text-foreground/95">
          {leadCompany(lead)}
        </span>
        <GradeDot tone={grade.tone} />
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[11px] text-muted-foreground">{leadPhone(lead) || "No phone"}</span>
        <span className={cn("rounded-full px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider", gradeBadge[grade.tone])}>
          {grade.label}
        </span>
      </div>
    </button>
  );
}

function StatTile({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone?: "good" | "bad";
}) {
  const toneClass =
    tone === "good"
      ? "text-foreground"
      : tone === "bad"
        ? "text-destructive"
        : "text-foreground";
  return (
    <div className="glass-card-soft rounded-[16px] px-2 py-2 transition hover:bg-accent">
      <div className="truncate text-[8px] font-extrabold uppercase tracking-[0.12em] text-muted-foreground">
        {label}
      </div>
      <div className={cn("mt-0.5 text-base font-black leading-none tracking-tight", toneClass)}>
        {value}
      </div>
    </div>
  );
}

function GradeDot({ tone }: { tone: "good" | "warn" | "bad" | "blue" }) {
  const map: Record<string, string> = {
    good: "bg-primary",
    warn: "bg-primary",
    bad: "bg-destructive",
    blue: "bg-primary",
  };
  return <span className={cn("h-2 w-2 shrink-0 rounded-full", map[tone])} />;
}
