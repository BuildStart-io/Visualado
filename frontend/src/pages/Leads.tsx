import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase, getFunctionName } from "@/integrations/supabase/client";
import DashboardLayout from "@/components/layout/DashboardLayout";
import { useAuth } from "@/hooks/useAuth";
import { useEffectivePlan } from "@/hooks/useEffectivePlan";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import {
  MessageSquare,
  Sparkles,
  Lock,
  Users,
  Search,
  Flame,
  TrendingUp,
  Snowflake,
  MapPin,
  ArrowUpDown,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  filterAndSortLeads,
  isLeadQualified,
  normalizeLeadScore,
  normalizeLeadTier,
  type LeadRow,
  type LeadSortOption,
  type LeadTier,
} from "@/lib/leads";

export const LEAD_STATUSES = [
  { value: "new", label: "New" },
  { value: "reached", label: "Reached" },
  { value: "follow_up", label: "Follow Up" },
  { value: "converted", label: "Converted" },
  { value: "lost", label: "Lost" },
];

const UNASSIGNED = "__unassigned__";
const ALL = "__all__";
const VALID_STATUS_SET = new Set(LEAD_STATUSES.map((s) => s.value));

interface StaffOption {
  staff_user_id: string;
  staff_name: string | null;
  staff_email: string;
  whatsapp_number?: string | null;
}

const TIER_META: Record<
  LeadTier,
  { label: string; badgeClass: string; cardAccent: string }
> = {
  hot: {
    label: "Hot",
    badgeClass: "bg-orange-500/15 text-orange-600 border-orange-500/30 hover:bg-orange-500/20",
    cardAccent: "border-orange-500/50 bg-orange-500/5",
  },
  warm: {
    label: "Warm",
    badgeClass: "bg-amber-500/15 text-amber-700 border-amber-500/30 hover:bg-amber-500/20",
    cardAccent: "border-amber-500/40 bg-amber-500/5",
  },
  cold: {
    label: "Cold",
    badgeClass: "bg-muted text-muted-foreground border-border",
    cardAccent: "",
  },
};

function TierIcon({ tier }: { tier: LeadTier }) {
  if (tier === "hot") return <Flame className="h-3 w-3 mr-1" />;
  if (tier === "warm") return <TrendingUp className="h-3 w-3 mr-1" />;
  return <Snowflake className="h-3 w-3 mr-1" />;
}

export default function Leads() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { effectiveUserId, isStaff, isGrowth, loading: planLoading } = useEffectivePlan();

  const [rows, setRows] = useState<LeadRow[]>([]);
  const [staff, setStaff] = useState<StaffOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [autoAssign, setAutoAssign] = useState(false);
  const [search, setSearch] = useState("");
  const [filterStaff, setFilterStaff] = useState<string>(ALL);
  const [filterStatus, setFilterStatus] = useState<string>(ALL);
  const [filterTier, setFilterTier] = useState<string>(ALL);
  const [qualifiedOnly, setQualifiedOnly] = useState(false);
  const [sortBy, setSortBy] = useState<LeadSortOption>("score_desc");

  const isOwner = !isStaff;

  const load = useCallback(async () => {
    if (!effectiveUserId || !isGrowth) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [convRes, orderRes, leadRes, staffRes, settingRes] = await Promise.all([
        supabase
          .from("conversations")
          .select("phone_number, direction, metadata, created_at")
          .eq("user_id", effectiveUserId)
          .order("created_at", { ascending: false }),
        supabase
          .from("orders")
          .select("customer_phone, whatsapp_phone")
          .eq("user_id", effectiveUserId),
        supabase
          .from("leads" as any)
          .select(
            "id, phone_number, customer_name, contact_phone, location, lead_score, lead_tier, ai_summary, is_qualified, assigned_to, status"
          )
          .eq("user_id", effectiveUserId),
        supabase
          .from("staff_accounts")
          .select("staff_user_id, staff_name, staff_email, whatsapp_number")
          .eq("owner_id", effectiveUserId)
          .eq("is_active", true),
        supabase
          .from("settings")
          .select("value")
          .eq("user_id", effectiveUserId)
          .eq("key", "leads_auto_assign")
          .maybeSingle(),
      ]);

      const staffList = (staffRes.data || []) as StaffOption[];
      setStaff(staffList);
      setAutoAssign(Boolean((settingRes.data?.value as any)?.enabled));

      const orderPhones = new Set<string>();
      (orderRes.data || []).forEach((o: any) => {
        if (o.customer_phone) orderPhones.add(String(o.customer_phone));
        if (o.whatsapp_phone) orderPhones.add(String(o.whatsapp_phone));
      });

      const stats = new Map<
        string,
        { inbound: number; name: string; last: string }
      >();
      (convRes.data || []).forEach((m: any) => {
        const entry = stats.get(m.phone_number) || {
          inbound: 0,
          name: "",
          last: m.created_at,
        };
        if (m.direction === "inbound") {
          entry.inbound += 1;
          if (!entry.name) entry.name = (m.metadata as any)?.senderName || "";
        }
        if (m.created_at > entry.last) entry.last = m.created_at;
        stats.set(m.phone_number, entry);
      });

      const leadMap = new Map<string, any>();
      ((leadRes.data as any[]) || []).forEach((l) => leadMap.set(l.phone_number, l));

      // Owners create missing lead records so staff can be assigned
      if (isOwner) {
        const missing = Array.from(stats.entries())
          .filter(([phone]) => !leadMap.has(phone))
          .map(([phone, s]) => ({
            user_id: effectiveUserId,
            phone_number: phone,
            customer_name: s.name || null,
          }));
        if (missing.length > 0) {
          const { data: inserted } = await (supabase.from("leads" as any) as any)
            .upsert(missing, { onConflict: "user_id,phone_number" })
            .select(
              "id, phone_number, customer_name, contact_phone, location, lead_score, lead_tier, ai_summary, is_qualified, assigned_to, status"
            );
          ((inserted as any[]) || []).forEach((l) => leadMap.set(l.phone_number, l));
        }
      }

      const phones = isOwner
        ? Array.from(new Set([...stats.keys(), ...leadMap.keys()]))
        : Array.from(leadMap.keys());

      const built: LeadRow[] = phones.map((phone) => {
        const s = stats.get(phone);
        const l = leadMap.get(phone);
        const hasOrder = orderPhones.has(phone) || (l?.contact_phone ? orderPhones.has(l.contact_phone) : false);
        const score = normalizeLeadScore(l?.lead_score, hasOrder);
        const tier = hasOrder ? "hot" : normalizeLeadTier(l?.lead_tier, score);
        const rawStatus = l?.status || "new";
        const status = VALID_STATUS_SET.has(rawStatus) ? rawStatus : "new";

        return {
          id: l?.id ?? null,
          phone_number: phone,
          contact_phone: l?.contact_phone ?? null,
          customer_name: l?.customer_name || s?.name || "Unknown",
          location: l?.location ?? null,
          lead_score: score,
          lead_tier: tier,
          ai_summary: l?.ai_summary ?? null,
          is_qualified: Boolean(l?.is_qualified || l?.status === "qualified" || hasOrder || score >= 75),
          assigned_to: l?.assigned_to ?? null,
          status,
          inbound_count: s?.inbound || 0,
          has_order: hasOrder,
          last_time: s?.last || null,
        };
      });

      setRows(built);
    } catch (err: any) {
      toast({ title: "Error loading leads", description: err.message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  }, [effectiveUserId, isGrowth, isOwner, toast]);

  useEffect(() => {
    if (!planLoading) load();
  }, [planLoading, load]);

  // Auto-assign unassigned leads in round-robin order (owner side)
  useEffect(() => {
    if (!isOwner || !autoAssign || loading || staff.length === 0) return;
    const unassigned = rows.filter((r) => !r.assigned_to && r.id);
    if (unassigned.length === 0) return;

    const counts = new Map<string, number>();
    staff.forEach((s) => counts.set(s.staff_user_id, 0));
    rows.forEach((r) => {
      if (r.assigned_to && counts.has(r.assigned_to)) {
        counts.set(r.assigned_to, (counts.get(r.assigned_to) || 0) + 1);
      }
    });

    (async () => {
      const updates: { id: string; staffId: string }[] = [];
      for (const lead of unassigned) {
        let target = staff[0].staff_user_id;
        let min = Infinity;
        for (const s of staff) {
          const c = counts.get(s.staff_user_id) || 0;
          if (c < min) {
            min = c;
            target = s.staff_user_id;
          }
        }
        counts.set(target, (counts.get(target) || 0) + 1);
        updates.push({ id: lead.id as string, staffId: target });
      }
      await Promise.all(
        updates.map((u) =>
          (supabase.from("leads" as any) as any)
            .update({ assigned_to: u.staffId })
            .eq("id", u.id)
        )
      );
      updates.forEach((u) => {
        const lead = rows.find((r) => r.id === u.id);
        if (lead) notifyStaffAssignment(u.staffId, lead);
      });
      setRows((prev) =>
        prev.map((r) => {
          const u = updates.find((x) => x.id === r.id);
          return u ? { ...r, assigned_to: u.staffId } : r;
        })
      );
    })();
  }, [autoAssign, rows, staff, isOwner, loading]);

  const toggleAutoAssign = async (checked: boolean) => {
    if (!effectiveUserId) return;
    setAutoAssign(checked);
    const { error } = await supabase
      .from("settings")
      .upsert(
        { user_id: effectiveUserId, key: "leads_auto_assign", value: { enabled: checked } },
        { onConflict: "user_id,key" }
      );
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
      return;
    }
    toast({ title: checked ? "Auto-assign enabled" : "Auto-assign disabled" });
  };

  // Notify the staff member on WhatsApp that a customer was assigned to them
  const notifyStaffAssignment = async (staffUserId: string, row: LeadRow) => {
    try {
      const member = staff.find((s) => s.staff_user_id === staffUserId);
      const number = member?.whatsapp_number?.trim();
      if (!number || !effectiveUserId) return;

      const { data: sessionData } = await supabase
        .from("user_wsender_sessions" as any)
        .select("session_api_key, session_id")
        .eq("user_id", effectiveUserId)
        .limit(1)
        .maybeSingle();

      const displayPhone = String(row.phone_number || "").split("@")[0];
      const message = `👤 NEW CUSTOMER ASSIGNED\n\nName: ${row.customer_name || "Unknown"}\nContact: ${displayPhone}${row.location ? `\nLocation: ${row.location}` : ""}\n\nPlease follow up with this customer.`;

      await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/${getFunctionName("send-whatsapp")}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          to: number,
          message,
          sessionApiKey:
            (sessionData as any)?.session_api_key || (sessionData as any)?.session_id,
        }),
      });
    } catch (e) {
      console.error("Staff assignment notification failed", e);
    }
  };

  const updateLead = async (row: LeadRow, patch: Record<string, any>) => {
    if (!row.id) return;
    setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, ...patch } : r)));
    const { error } = await (supabase.from("leads" as any) as any)
      .update(patch)
      .eq("id", row.id);
    if (error) {
      toast({ title: "Update failed", description: error.message, variant: "destructive" });
      load();
      return;
    }
    if (
      Object.prototype.hasOwnProperty.call(patch, "assigned_to") &&
      patch.assigned_to &&
      patch.assigned_to !== row.assigned_to
    ) {
      notifyStaffAssignment(patch.assigned_to, { ...row, ...patch });
    }
  };

  const staffName = (id: string | null) => {
    if (!id) return "Unassigned";
    const s = staff.find((x) => x.staff_user_id === id);
    return s?.staff_name || s?.staff_email || "Staff";
  };

  const scopedRows = useMemo(
    () => (isStaff && user ? rows.filter((r) => r.assigned_to === user.id) : rows),
    [rows, isStaff, user]
  );

  const tierSummary = useMemo(() => {
    let hot = 0;
    let warm = 0;
    let cold = 0;
    let qualified = 0;
    for (const r of scopedRows) {
      if (r.lead_tier === "hot") hot += 1;
      else if (r.lead_tier === "warm") warm += 1;
      else cold += 1;
      if (isLeadQualified(r)) qualified += 1;
    }
    return { total: scopedRows.length, hot, warm, cold, qualified };
  }, [scopedRows]);

  const visibleRows = useMemo(
    () =>
      filterAndSortLeads({
        rows,
        isStaff,
        currentUserId: user?.id,
        search,
        filterStaff,
        filterStatus,
        filterTier,
        qualifiedOnly,
        sortBy,
        allToken: ALL,
        unassignedToken: UNASSIGNED,
      }),
    [rows, isStaff, user, search, filterStaff, filterStatus, filterTier, qualifiedOnly, sortBy]
  );

  if (planLoading) {
    return (
      <DashboardLayout>
        <p className="text-muted-foreground">Loading...</p>
      </DashboardLayout>
    );
  }

  if (!isGrowth) {
    return (
      <DashboardLayout>
        <div className="max-w-xl mx-auto mt-10">
          <Card>
            <CardHeader className="text-center">
              <div className="mx-auto h-12 w-12 rounded-full bg-muted flex items-center justify-center mb-2">
                <Lock className="h-6 w-6 text-muted-foreground" />
              </div>
              <CardTitle>Leads is a Growth plan feature</CardTitle>
              <CardDescription>
                Upgrade to the Growth plan to track customers, assign leads to your staff and
                follow up on qualified buyers.
              </CardDescription>
            </CardHeader>
            <CardContent className="text-center">
              <Button onClick={() => navigate("/dashboard/settings")}>View plan details</Button>
            </CardContent>
          </Card>
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">Leads</h1>
            <p className="text-muted-foreground text-sm">
              {isStaff
                ? "Leads assigned to you, prioritized by buying intent"
                : "AI-scored prospects ranked by buying intent and captured details"}
            </p>
          </div>
          {isOwner && (
            <div className="flex items-center gap-2 rounded-lg border p-3">
              <Switch
                id="auto-assign"
                checked={autoAssign}
                onCheckedChange={toggleAutoAssign}
                disabled={staff.length === 0}
              />
              <Label htmlFor="auto-assign" className="text-sm cursor-pointer">
                Assign automatically
              </Label>
            </div>
          )}
        </div>

        {/* Tier summary pills */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          <button
            type="button"
            onClick={() => {
              setFilterTier(ALL);
              setQualifiedOnly(false);
            }}
            className={cn(
              "rounded-lg border p-3 text-left transition-colors",
              filterTier === ALL && !qualifiedOnly ? "border-primary bg-primary/5" : "hover:bg-muted/50"
            )}
          >
            <p className="text-xs text-muted-foreground">All Leads</p>
            <p className="text-xl font-semibold">{tierSummary.total}</p>
          </button>
          <button
            type="button"
            onClick={() => {
              setQualifiedOnly(false);
              setFilterTier((prev) => (prev === "hot" ? ALL : "hot"));
            }}
            className={cn(
              "rounded-lg border p-3 text-left transition-colors",
              filterTier === "hot" ? "border-orange-500 bg-orange-500/10" : "hover:bg-muted/50"
            )}
          >
            <p className="text-xs text-orange-600 flex items-center gap-1">
              <Flame className="h-3.5 w-3.5" /> Hot
            </p>
            <p className="text-xl font-semibold">{tierSummary.hot}</p>
          </button>
          <button
            type="button"
            onClick={() => {
              setQualifiedOnly(false);
              setFilterTier((prev) => (prev === "warm" ? ALL : "warm"));
            }}
            className={cn(
              "rounded-lg border p-3 text-left transition-colors",
              filterTier === "warm" ? "border-amber-500 bg-amber-500/10" : "hover:bg-muted/50"
            )}
          >
            <p className="text-xs text-amber-700 flex items-center gap-1">
              <TrendingUp className="h-3.5 w-3.5" /> Warm
            </p>
            <p className="text-xl font-semibold">{tierSummary.warm}</p>
          </button>
          <button
            type="button"
            onClick={() => {
              setQualifiedOnly(false);
              setFilterTier((prev) => (prev === "cold" ? ALL : "cold"));
            }}
            className={cn(
              "rounded-lg border p-3 text-left transition-colors",
              filterTier === "cold" ? "border-foreground/40 bg-muted" : "hover:bg-muted/50"
            )}
          >
            <p className="text-xs text-muted-foreground flex items-center gap-1">
              <Snowflake className="h-3.5 w-3.5" /> Cold
            </p>
            <p className="text-xl font-semibold">{tierSummary.cold}</p>
          </button>
          <button
            type="button"
            onClick={() => setQualifiedOnly((v) => !v)}
            className={cn(
              "col-span-2 sm:col-span-1 rounded-lg border p-3 text-left transition-colors",
              qualifiedOnly ? "border-primary bg-primary/10" : "hover:bg-muted/50"
            )}
          >
            <p className="text-xs text-primary flex items-center gap-1">
              <Sparkles className="h-3.5 w-3.5" /> Qualified
            </p>
            <p className="text-xl font-semibold">{tierSummary.qualified}</p>
          </button>
        </div>

        {/* Filters */}
        <div className="flex flex-wrap gap-2 items-center">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search name, number, location or summary"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>
          <Select value={filterTier} onValueChange={setFilterTier}>
            <SelectTrigger className="w-[140px]">
              <SelectValue placeholder="All tiers" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All tiers</SelectItem>
              <SelectItem value="hot">Hot</SelectItem>
              <SelectItem value="warm">Warm</SelectItem>
              <SelectItem value="cold">Cold</SelectItem>
            </SelectContent>
          </Select>
          <Select value={sortBy} onValueChange={(v) => setSortBy(v as LeadSortOption)}>
            <SelectTrigger className="w-[165px]">
              <ArrowUpDown className="h-3.5 w-3.5 mr-1.5 text-muted-foreground" />
              <SelectValue placeholder="Sort by" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="score_desc">Highest score</SelectItem>
              <SelectItem value="recent">Most recent</SelectItem>
              <SelectItem value="score_asc">Lowest score</SelectItem>
            </SelectContent>
          </Select>
          {isOwner && (
            <Select value={filterStaff} onValueChange={setFilterStaff}>
              <SelectTrigger className="w-[170px]">
                <SelectValue placeholder="All staff" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All staff</SelectItem>
                <SelectItem value={UNASSIGNED}>Unassigned</SelectItem>
                {staff.map((s) => (
                  <SelectItem key={s.staff_user_id} value={s.staff_user_id}>
                    {s.staff_name || s.staff_email}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Select value={filterStatus} onValueChange={setFilterStatus}>
            <SelectTrigger className="w-[150px]">
              <SelectValue placeholder="All statuses" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All statuses</SelectItem>
              {LEAD_STATUSES.map((s) => (
                <SelectItem key={s.value} value={s.value}>
                  {s.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant={qualifiedOnly ? "default" : "outline"}
            onClick={() => setQualifiedOnly((v) => !v)}
          >
            <Sparkles className="h-4 w-4 mr-2" />
            Qualified only
          </Button>
        </div>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-lg">
              <Users className="h-5 w-5" />
              {visibleRows.length} lead{visibleRows.length === 1 ? "" : "s"}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {loading ? (
              <p className="text-muted-foreground">Loading...</p>
            ) : visibleRows.length === 0 ? (
              <p className="text-muted-foreground">No leads to show yet.</p>
            ) : (
              <div className="space-y-3">
                {visibleRows.map((row) => {
                  const qualified = isLeadQualified(row);
                  const tierMeta = TIER_META[row.lead_tier];
                  const displayPhone = row.phone_number.split("@")[0];
                  return (
                    <div
                      key={row.phone_number}
                      className={cn(
                        "flex flex-col lg:flex-row lg:items-center gap-3 p-3 rounded-lg border",
                        tierMeta.cardAccent
                      )}
                    >
                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="font-medium truncate">{row.customer_name}</p>
                          <Badge
                            variant="outline"
                            className={cn("text-[10px]", tierMeta.badgeClass)}
                          >
                            <TierIcon tier={row.lead_tier} />
                            {tierMeta.label} · {row.lead_score}
                          </Badge>
                          {qualified && (
                            <Badge className="text-[10px]">
                              <Sparkles className="h-3 w-3 mr-1" />
                              Qualified
                            </Badge>
                          )}
                          {row.has_order && (
                            <Badge variant="secondary" className="text-[10px]">
                              Ordered
                            </Badge>
                          )}
                        </div>
                        <p className="text-sm text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span>{displayPhone}</span>
                          {row.contact_phone && row.contact_phone !== displayPhone && (
                            <span>· Alt: {row.contact_phone}</span>
                          )}
                          {row.location && (
                            <span className="inline-flex items-center gap-1 text-foreground/80">
                              · <MapPin className="h-3 w-3" /> {row.location}
                            </span>
                          )}
                          <span>
                            · {row.inbound_count} message{row.inbound_count === 1 ? "" : "s"}
                          </span>
                        </p>
                        {row.ai_summary && (
                          <p className="text-xs text-muted-foreground bg-background/70 rounded px-2 py-1 border border-border/50">
                            {row.ai_summary}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {isOwner ? (
                          <Select
                            value={row.assigned_to || UNASSIGNED}
                            onValueChange={(v) =>
                              updateLead(row, { assigned_to: v === UNASSIGNED ? null : v })
                            }
                          >
                            <SelectTrigger className="w-[170px]">
                              <SelectValue placeholder="Assign to" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={UNASSIGNED}>Unassigned</SelectItem>
                              {staff.map((s) => (
                                <SelectItem key={s.staff_user_id} value={s.staff_user_id}>
                                  {s.staff_name || s.staff_email}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : (
                          <Badge variant="outline">{staffName(row.assigned_to)}</Badge>
                        )}

                        <Select
                          value={row.status}
                          onValueChange={(v) => updateLead(row, { status: v })}
                        >
                          <SelectTrigger className="w-[140px]">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {LEAD_STATUSES.map((s) => (
                              <SelectItem key={s.value} value={s.value}>
                                {s.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>

                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            navigate(
                              `/dashboard/conversations?phone=${encodeURIComponent(
                                row.phone_number
                              )}`
                            )
                          }
                        >
                          <MessageSquare className="h-4 w-4 mr-2" />
                          Chat
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </DashboardLayout>
  );
}
