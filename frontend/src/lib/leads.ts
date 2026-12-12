export type LeadTier = "hot" | "warm" | "cold";
export type LeadSortOption = "score_desc" | "recent" | "score_asc";

export interface LeadRow {
  id: string | null;
  phone_number: string;
  contact_phone: string | null;
  customer_name: string;
  location: string | null;
  lead_score: number;
  lead_tier: LeadTier;
  ai_summary: string | null;
  is_qualified: boolean;
  assigned_to: string | null;
  status: string;
  inbound_count: number;
  has_order: boolean;
  last_time: string | null;
}

const VALID_TIERS = new Set<LeadTier>(["hot", "warm", "cold"]);

/**
 * Derives a Hot / Warm / Cold tier from a 0-100 lead score.
 */
export function tierFromScore(score: number): LeadTier {
  if (score >= 75) return "hot";
  if (score >= 40) return "warm";
  return "cold";
}

/**
 * Normalizes a persisted tier string, falling back to score-based tiering.
 */
export function normalizeLeadTier(tier: unknown, score: number): LeadTier {
  if (typeof tier === "string") {
    const normalized = tier.trim().toLowerCase() as LeadTier;
    if (VALID_TIERS.has(normalized)) return normalized;
  }
  return tierFromScore(score);
}

/**
 * Normalizes a numeric score into [0, 100].
 */
export function normalizeLeadScore(score: unknown, hasOrder = false): number {
  if (hasOrder) return 100;
  const num = typeof score === "number" ? score : Number(score);
  if (!Number.isFinite(num)) return 0;
  return Math.max(0, Math.min(100, Math.round(num)));
}

/**
 * Determines whether a lead qualifies as a real/high-intent prospect.
 */
export function isLeadQualified(row: Pick<LeadRow, "is_qualified" | "has_order" | "lead_score" | "status">): boolean {
  return Boolean(
    row.is_qualified ||
      row.has_order ||
      row.lead_score >= 75 ||
      row.status === "qualified"
  );
}

export interface LeadFilterParams {
  rows: LeadRow[];
  isStaff: boolean;
  currentUserId?: string | null;
  search: string;
  filterStaff: string;
  filterStatus: string;
  filterTier: string;
  qualifiedOnly: boolean;
  sortBy: LeadSortOption;
  allToken: string;
  unassignedToken: string;
}

/**
 * Filters and sorts lead rows for display in the Leads dashboard.
 */
export function filterAndSortLeads(params: LeadFilterParams): LeadRow[] {
  const {
    rows,
    isStaff,
    currentUserId,
    search,
    filterStaff,
    filterStatus,
    filterTier,
    qualifiedOnly,
    sortBy,
    allToken,
    unassignedToken,
  } = params;

  let list = rows.slice();

  if (isStaff && currentUserId) {
    list = list.filter((r) => r.assigned_to === currentUserId);
  }

  const q = search.trim().toLowerCase();
  if (q) {
    list = list.filter(
      (r) =>
        r.phone_number.toLowerCase().includes(q) ||
        (r.contact_phone || "").toLowerCase().includes(q) ||
        r.customer_name.toLowerCase().includes(q) ||
        (r.location || "").toLowerCase().includes(q) ||
        (r.ai_summary || "").toLowerCase().includes(q)
    );
  }

  if (!isStaff && filterStaff !== allToken) {
    list = list.filter((r) =>
      filterStaff === unassignedToken ? !r.assigned_to : r.assigned_to === filterStaff
    );
  }

  if (filterStatus !== allToken) {
    list = list.filter((r) => r.status === filterStatus);
  }

  if (filterTier !== allToken) {
    list = list.filter((r) => r.lead_tier === filterTier);
  }

  if (qualifiedOnly) {
    list = list.filter(isLeadQualified);
  }

  list.sort((a, b) => {
    if (sortBy === "score_desc") {
      if (b.lead_score !== a.lead_score) return b.lead_score - a.lead_score;
      return (b.last_time || "").localeCompare(a.last_time || "");
    }
    if (sortBy === "score_asc") {
      if (a.lead_score !== b.lead_score) return a.lead_score - b.lead_score;
      return (b.last_time || "").localeCompare(a.last_time || "");
    }
    return (b.last_time || "").localeCompare(a.last_time || "");
  });

  return list;
}
