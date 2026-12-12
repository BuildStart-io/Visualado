import { describe, it, expect } from "vitest";
import {
  buildLeadUpsertPayload,
  clampScore,
  sanitizeLeadText,
  tierFromScore,
} from "../../../supabase/functions/ai-chat_Visualado/leadScoring";
import {
  filterAndSortLeads,
  isLeadQualified,
  normalizeLeadScore,
  normalizeLeadTier,
  type LeadRow,
} from "@/lib/leads";

describe("AI lead scoring helper (leadScoring.ts)", () => {
  it("sanitizes control chars and rejects placeholders", () => {
    expect(sanitizeLeadText("  Kamal\nPerera  ", 120)).toBe("Kamal Perera");
    expect(sanitizeLeadText("...", 120)).toBeNull();
    expect(sanitizeLeadText("N/A", 120)).toBeNull();
    expect(sanitizeLeadText("Unknown", 120)).toBeNull();
    expect(sanitizeLeadText("Mandatory Location", 120)).toBeNull();
    expect(sanitizeLeadText(null, 120)).toBeNull();
  });

  it("clamps scores and derives tiers consistently", () => {
    expect(clampScore(120)).toBe(100);
    expect(clampScore(-10)).toBe(0);
    expect(clampScore("64.6")).toBe(65);
    expect(clampScore("bad")).toBeNull();

    expect(tierFromScore(85)).toBe("hot");
    expect(tierFromScore(75)).toBe("hot");
    expect(tierFromScore(55)).toBe("warm");
    expect(tierFromScore(40)).toBe("warm");
    expect(tierFromScore(39)).toBe("cold");
  });

  it("promotes leads with full contact + location to qualified hot tier", () => {
    const payload = buildLeadUpsertPayload({
      userId: "owner-1",
      phoneNumber: "94771234567@s.whatsapp.net",
      senderName: "WhatsApp User",
      rawLead: {
        customer_name: "Nimal Silva",
        customer_phone: "0771234567",
        location: "Kandy",
        score: 60,
        tier: "warm",
        qualified: false,
        summary: "Wants pricing and delivery timeline to Kandy",
      },
      nowIso: "2026-12-12T10:00:00.000Z",
    });

    expect(payload.phone_number).toBe("94771234567@s.whatsapp.net");
    expect(payload.contact_phone).toBe("0771234567");
    expect(payload.customer_name).toBe("Nimal Silva");
    expect(payload.location).toBe("Kandy");
    expect(payload.lead_score).toBe(75);
    expect(payload.lead_tier).toBe("hot");
    expect(payload.is_qualified).toBe(true);
    expect(payload.qualified_at).toBe("2026-12-12T10:00:00.000Z");
    expect(payload.status).toBe("new");
  });

  it("preserves existing contact info, pipeline status, and qualified score on follow-ups", () => {
    const payload = buildLeadUpsertPayload({
      userId: "owner-1",
      phoneNumber: "94771234567@s.whatsapp.net",
      rawLead: {
        customer_name: null,
        customer_phone: null,
        location: null,
        score: 25,
        tier: "cold",
        qualified: false,
        summary: "Sent thank you message",
      },
      existingLead: {
        customer_name: "Nimal Silva",
        contact_phone: "0771234567",
        location: "Kandy",
        lead_score: 88,
        lead_tier: "hot",
        ai_summary: "Asked about deposit",
        is_qualified: true,
        qualified_at: "2026-12-10T08:00:00.000Z",
        status: "follow_up",
      },
      nowIso: "2026-12-12T10:05:00.000Z",
    });

    expect(payload.customer_name).toBe("Nimal Silva");
    expect(payload.location).toBe("Kandy");
    expect(payload.lead_score).toBe(88);
    expect(payload.lead_tier).toBe("hot");
    expect(payload.is_qualified).toBe(true);
    expect(payload.qualified_at).toBe("2026-12-10T08:00:00.000Z");
    expect(payload.status).toBe("follow_up");
  });

  it("forces hot 100 qualified when an order is created", () => {
    const payload = buildLeadUpsertPayload({
      userId: "owner-1",
      phoneNumber: "94770000000@s.whatsapp.net",
      senderName: "Saman",
      rawLead: null,
      orderCreated: true,
      nowIso: "2026-12-12T11:00:00.000Z",
    });

    expect(payload.lead_score).toBe(100);
    expect(payload.lead_tier).toBe("hot");
    expect(payload.is_qualified).toBe(true);
    expect(payload.ai_summary).toBe("Placed an order via WhatsApp bot.");
  });
});

describe("Frontend leads helpers (lib/leads.ts)", () => {
  const sampleRows: LeadRow[] = [
    {
      id: "1",
      phone_number: "94771111111@s.whatsapp.net",
      contact_phone: "0771111111",
      customer_name: "Cold User",
      location: null,
      lead_score: 20,
      lead_tier: "cold",
      ai_summary: "Just said hi",
      is_qualified: false,
      assigned_to: "staff-1",
      status: "new",
      inbound_count: 8,
      has_order: false,
      last_time: "2026-12-12T09:00:00Z",
    },
    {
      id: "2",
      phone_number: "94772222222@s.whatsapp.net",
      contact_phone: null,
      customer_name: "Warm Buyer",
      location: "Galle",
      lead_score: 58,
      lead_tier: "warm",
      ai_summary: "Asked about DPI and ink cost",
      is_qualified: false,
      assigned_to: null,
      status: "reached",
      inbound_count: 3,
      has_order: false,
      last_time: "2026-12-12T10:00:00Z",
    },
    {
      id: "3",
      phone_number: "94773333333@s.whatsapp.net",
      contact_phone: "0773333333",
      customer_name: "Hot Prospect",
      location: "Colombo",
      lead_score: 92,
      lead_tier: "hot",
      ai_summary: "Ready to pay deposit for 2-head printer",
      is_qualified: true,
      assigned_to: "staff-2",
      status: "follow_up",
      inbound_count: 4,
      has_order: false,
      last_time: "2026-12-12T08:00:00Z",
    },
  ];

  it("does not qualify purely on 6+ cold messages", () => {
    expect(isLeadQualified(sampleRows[0])).toBe(false);
    expect(isLeadQualified(sampleRows[2])).toBe(true);
  });

  it("sorts by highest score by default and filters by tier, search, and qualifiedOnly", () => {
    const sorted = filterAndSortLeads({
      rows: sampleRows,
      isStaff: false,
      search: "",
      filterStaff: "__all__",
      filterStatus: "__all__",
      filterTier: "__all__",
      qualifiedOnly: false,
      sortBy: "score_desc",
      allToken: "__all__",
      unassignedToken: "__unassigned__",
    });
    expect(sorted.map((r) => r.id)).toEqual(["3", "2", "1"]);

    const byLocation = filterAndSortLeads({
      rows: sampleRows,
      isStaff: false,
      search: "galle",
      filterStaff: "__all__",
      filterStatus: "__all__",
      filterTier: "__all__",
      qualifiedOnly: false,
      sortBy: "score_desc",
      allToken: "__all__",
      unassignedToken: "__unassigned__",
    });
    expect(byLocation.map((r) => r.id)).toEqual(["2"]);

    const hotOnly = filterAndSortLeads({
      rows: sampleRows,
      isStaff: false,
      search: "",
      filterStaff: "__all__",
      filterStatus: "__all__",
      filterTier: "hot",
      qualifiedOnly: true,
      sortBy: "score_desc",
      allToken: "__all__",
      unassignedToken: "__unassigned__",
    });
    expect(hotOnly.map((r) => r.id)).toEqual(["3"]);
  });

  it("normalizes scores and tiers safely", () => {
    expect(normalizeLeadScore(undefined, true)).toBe(100);
    expect(normalizeLeadScore(72, false)).toBe(72);
    expect(normalizeLeadTier("invalid", 80)).toBe("hot");
  });
});
