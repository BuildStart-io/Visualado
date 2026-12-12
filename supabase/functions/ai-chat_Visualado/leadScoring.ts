export type LeadTier = "hot" | "warm" | "cold";

export interface RawLeadSignal {
  customer_name?: unknown;
  customer_phone?: unknown;
  location?: unknown;
  score?: unknown;
  tier?: unknown;
  qualified?: unknown;
  status?: unknown;
  summary?: unknown;
}

export interface ExistingLeadRecord {
  customer_name?: string | null;
  contact_phone?: string | null;
  location?: string | null;
  lead_score?: number | null;
  lead_tier?: string | null;
  ai_summary?: string | null;
  is_qualified?: boolean | null;
  qualified_at?: string | null;
  status?: string | null;
}

export interface LeadUpsertPayload {
  user_id: string;
  phone_number: string;
  customer_name: string | null;
  contact_phone: string | null;
  location: string | null;
  lead_score: number;
  lead_tier: LeadTier;
  ai_summary: string | null;
  is_qualified: boolean;
  qualified_at: string | null;
  status: string;
  updated_at: string;
}

const PLACEHOLDER_VALUES = new Set([
  "",
  "...",
  "n/a",
  "na",
  "none",
  "null",
  "undefined",
  "unknown",
  "not provided",
  "not specified",
  "customer name",
  "customer phone",
  "mandatory location",
]);

const VALID_TIERS = new Set<LeadTier>(["hot", "warm", "cold"]);

/**
 * Cleans an AI-extracted text field, rejecting placeholders and stripping control characters.
 */
export function sanitizeLeadText(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  if (PLACEHOLDER_VALUES.has(cleaned.toLowerCase())) return null;
  return cleaned.slice(0, maxLen);
}

/**
 * Clamps a numeric score to an integer in [0, 100], or returns null if invalid.
 */
export function clampScore(value: unknown): number | null {
  const num = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(num)) return null;
  return Math.max(0, Math.min(100, Math.round(num)));
}

/**
 * Maps a numeric lead score to a Hot / Warm / Cold tier.
 */
export function tierFromScore(score: number): LeadTier {
  if (score >= 75) return "hot";
  if (score >= 40) return "warm";
  return "cold";
}

function defaultScoreForTier(tier: LeadTier): number {
  if (tier === "hot") return 80;
  if (tier === "warm") return 55;
  return 20;
}

function parseTier(value: unknown): LeadTier | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase() as LeadTier;
  return VALID_TIERS.has(normalized) ? normalized : null;
}

/**
 * Merges AI-extracted lead signals with any existing lead row without overwriting
 * captured contact details or manual sales pipeline statuses.
 */
export function buildLeadUpsertPayload(params: {
  userId: string;
  phoneNumber: string;
  senderName?: string | null;
  rawLead: RawLeadSignal | null;
  existingLead?: ExistingLeadRecord | null;
  orderCreated?: boolean;
  nowIso?: string;
}): LeadUpsertPayload {
  const {
    userId,
    phoneNumber,
    senderName = null,
    rawLead,
    existingLead = null,
    orderCreated = false,
    nowIso = new Date().toISOString(),
  } = params;

  const capturedName =
    sanitizeLeadText(rawLead?.customer_name, 120) ??
    sanitizeLeadText(existingLead?.customer_name, 120);

  const customerName = capturedName ?? sanitizeLeadText(senderName, 120);

  const location =
    sanitizeLeadText(rawLead?.location, 120) ??
    sanitizeLeadText(existingLead?.location, 120);

  const contactPhone =
    sanitizeLeadText(rawLead?.customer_phone, 40) ??
    sanitizeLeadText(existingLead?.contact_phone, 40);

  const hasFullContactCapture = Boolean(capturedName && contactPhone && location);

  const parsedScore = clampScore(rawLead?.score);
  const parsedTier = parseTier(rawLead?.tier);
  const existingScore = clampScore(existingLead?.lead_score) ?? 0;

  let score =
    parsedScore ??
    (parsedTier ? defaultScoreForTier(parsedTier) : null) ??
    existingScore;

  if (orderCreated) {
    score = 100;
  } else if (hasFullContactCapture && score < 75) {
    score = 75;
  }

  // Once a lead is qualified, do not regress their score on brief follow-up messages.
  if (existingLead?.is_qualified) {
    score = Math.max(existingScore, score);
  }

  const tier = tierFromScore(score);

  const aiMarkedQualified =
    rawLead?.qualified === true ||
    String(rawLead?.status || "").trim().toLowerCase() === "qualified";

  const isQualified = Boolean(
    existingLead?.is_qualified ||
      orderCreated ||
      hasFullContactCapture ||
      aiMarkedQualified ||
      score >= 75
  );

  const qualifiedAt = existingLead?.qualified_at ?? (isQualified ? nowIso : null);

  const aiSummary =
    sanitizeLeadText(rawLead?.summary, 300) ??
    sanitizeLeadText(existingLead?.ai_summary, 300) ??
    (orderCreated ? "Placed an order via WhatsApp bot." : null);

  const preservedStatus = sanitizeLeadText(existingLead?.status, 40);
  const status = preservedStatus && preservedStatus !== "qualified" ? preservedStatus : "new";

  return {
    user_id: userId,
    phone_number: phoneNumber,
    customer_name: customerName,
    contact_phone: contactPhone,
    location,
    lead_score: score,
    lead_tier: tier,
    ai_summary: aiSummary,
    is_qualified: isQualified,
    qualified_at: qualifiedAt,
    status,
    updated_at: nowIso,
  };
}
