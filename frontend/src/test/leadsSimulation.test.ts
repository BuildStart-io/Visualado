import { describe, it, expect } from "vitest";
import {
  buildLeadUpsertPayload,
  type ExistingLeadRecord,
  type RawLeadSignal,
} from "../../../supabase/functions/ai-chat_Visualado/leadScoring";
import {
  filterAndSortLeads,
  isLeadQualified,
  normalizeLeadScore,
  normalizeLeadTier,
  type LeadRow,
} from "@/lib/leads";

interface SimulatedTurn {
  aiRawReply: string;
  orderCreated?: boolean;
  manualStatusAfterTurn?: string;
}

interface SimulatedCustomer {
  id: string;
  phoneNumber: string;
  senderName: string;
  inboundCount: number;
  assignedTo: string | null;
  lastTime: string;
  turns: SimulatedTurn[];
  expectedTier: "hot" | "warm" | "cold";
  expectedQualified: boolean;
}

/**
 * Mirrors the <LEAD_JSON> extraction & visible-text stripping in ai-chat_Visualado/index.ts.
 */
function processAiReply(responseText: string): {
  parsedLead: RawLeadSignal | null;
  cleanResponse: string;
} {
  const leadJsonMatch = responseText.match(/<LEAD_JSON>([\s\S]*?)<\/LEAD_JSON>/);
  let parsedLead: RawLeadSignal | null = null;
  if (leadJsonMatch) {
    try {
      parsedLead = JSON.parse(leadJsonMatch[1]) as RawLeadSignal;
    } catch {
      parsedLead = null;
    }
  }

  const cleanResponse = responseText
    .replace(/<LEAD_JSON>[\s\S]*?<\/LEAD_JSON>/g, "")
    .replace(/<LEAD_JSON>[\s\S]*/g, "")
    .trim();

  return { parsedLead, cleanResponse };
}

const SIMULATED_CUSTOMERS: SimulatedCustomer[] = [
  // --- 7 HOT / QUALIFIED REAL BUYERS ---
  {
    id: "c01",
    phoneNumber: "94771000001@s.whatsapp.net",
    senderName: "Kasun P",
    inboundCount: 4,
    assignedTo: "staff-a",
    lastTime: "2026-12-12T10:01:00Z",
    turns: [
      {
        aiRawReply:
          '📋 INQUIRY SUMMARY\n👤 Name: Kasun Perera\n📱 Phone: 0771000001\n📍 Location: Kandy\nA representative will contact you shortly.<LEAD_JSON>{"customer_name":"Kasun Perera","customer_phone":"0771000001","location":"Kandy","score":95,"tier":"hot","qualified":true,"summary":"Ready to book 2-head wall printer; asked deposit and Kandy delivery."}</LEAD_JSON>',
      },
    ],
    expectedTier: "hot",
    expectedQualified: true,
  },
  {
    id: "c02",
    phoneNumber: "94771000002@s.whatsapp.net",
    senderName: "Ruwan Fernando",
    inboundCount: 5,
    assignedTo: "staff-a",
    lastTime: "2026-12-12T10:02:00Z",
    turns: [
      {
        aiRawReply: "Your order is confirmed! Our team will reach out shortly.",
        orderCreated: true,
      },
    ],
    expectedTier: "hot",
    expectedQualified: true,
  },
  {
    id: "c03",
    phoneNumber: "94771000003@s.whatsapp.net",
    senderName: "Dilshan",
    inboundCount: 6,
    assignedTo: "staff-b",
    lastTime: "2026-12-12T10:03:00Z",
    turns: [
      {
        aiRawReply:
          'Standard print height is 2.5m-3.0m with up to 2880 DPI.<LEAD_JSON>{"customer_name":null,"customer_phone":null,"location":null,"score":52,"tier":"warm","qualified":false,"summary":"Asked about vertical print height and DPI."}</LEAD_JSON>',
      },
      {
        aiRawReply:
          'Thank you Dilshan! A representative will contact you soon.<LEAD_JSON>{"customer_name":"Dilshan Bandara","customer_phone":"0771000003","location":"Colombo","score":90,"tier":"hot","qualified":true,"summary":"Confirmed Colombo location and asked staged deposit schedule."}</LEAD_JSON>',
        manualStatusAfterTurn: "follow_up",
      },
      {
        aiRawReply:
          'You are welcome!<LEAD_JSON>{"customer_name":null,"customer_phone":null,"location":null,"score":20,"tier":"cold","qualified":false,"summary":"Replied thank you."}</LEAD_JSON>',
      },
    ],
    expectedTier: "hot",
    expectedQualified: true,
  },
  {
    id: "c04",
    phoneNumber: "94771000004@s.whatsapp.net",
    senderName: "Nuwan",
    inboundCount: 3,
    assignedTo: "staff-a",
    lastTime: "2026-12-12T10:04:00Z",
    turns: [
      {
        aiRawReply:
          'Visualado handles China dispatch, customs clearance, and Galle delivery.<LEAD_JSON>{"customer_name":"Nuwan Jayasinghe","customer_phone":"0771000004","location":"Galle","score":88,"tier":"hot","qualified":true,"summary":"Singlish buyer asking customs clearance & deposit for Galle delivery."}</LEAD_JSON>',
      },
    ],
    expectedTier: "hot",
    expectedQualified: true,
  },
  {
    id: "c05",
    phoneNumber: "94771000005@s.whatsapp.net",
    senderName: "Suresh",
    inboundCount: 4,
    assignedTo: "staff-b",
    lastTime: "2026-12-12T10:05:00Z",
    turns: [
      {
        aiRawReply:
          'Our team will call you about Jaffna doorstep delivery.<LEAD_JSON>{"customer_name":"Suresh Kumar","customer_phone":"0771000005","location":"Jaffna","score":85,"tier":"hot","qualified":true,"summary":"Tamil buyer inquiring 2-head wall printer price and Jaffna shipping."}</LEAD_JSON>',
      },
    ],
    expectedTier: "hot",
    expectedQualified: true,
  },
  {
    id: "c06",
    phoneNumber: "94771000006@s.whatsapp.net",
    senderName: "Tharindu",
    inboundCount: 3,
    assignedTo: null,
    lastTime: "2026-12-12T10:06:00Z",
    turns: [
      {
        aiRawReply:
          'To book factory dispatch from China, an initial deposit is required. May I have your full name and city?<LEAD_JSON>{"customer_name":"Tharindu","customer_phone":null,"location":null,"score":78,"tier":"hot","qualified":true,"summary":"Asked how to pay initial deposit and book next shipment."}</LEAD_JSON>',
      },
    ],
    expectedTier: "hot",
    expectedQualified: true,
  },
  {
    id: "c07",
    phoneNumber: "94771000007@s.whatsapp.net",
    senderName: "Chathura",
    inboundCount: 3,
    assignedTo: "staff-a",
    lastTime: "2026-12-12T10:07:00Z",
    turns: [
      {
        aiRawReply:
          'Noted your details for Matara.<LEAD_JSON>{"customer_name":"Chathura Silva","customer_phone":"0771000007","location":"Matara","score":62,"tier":"warm","qualified":false,"summary":"Shared name, phone, and Matara location for quotation."}</LEAD_JSON>',
      },
    ],
    expectedTier: "hot",
    expectedQualified: true,
  },

  // --- 6 WARM PROSPECTS ---
  {
    id: "c08",
    phoneNumber: "94771000008@s.whatsapp.net",
    senderName: "Malith",
    inboundCount: 2,
    assignedTo: null,
    lastTime: "2026-12-12T10:08:00Z",
    turns: [
      {
        aiRawReply:
          'Original UV and eco-solvent inks plus local spare parts are always in stock.<LEAD_JSON>{"customer_name":null,"customer_phone":null,"location":null,"score":65,"tier":"warm","qualified":false,"summary":"Asked about UV ink supply and local spare parts availability."}</LEAD_JSON>',
      },
    ],
    expectedTier: "warm",
    expectedQualified: false,
  },
  {
    id: "c09",
    phoneNumber: "94771000009@s.whatsapp.net",
    senderName: "Isuru",
    inboundCount: 2,
    assignedTo: "staff-b",
    lastTime: "2026-12-12T10:09:00Z",
    turns: [
      {
        aiRawReply:
          'We deliver across Negombo and include on-site training.<LEAD_JSON>{"customer_name":null,"customer_phone":null,"location":"Negombo","score":62,"tier":"warm","qualified":false,"summary":"Asked general price in Singlish and mentioned Negombo."}</LEAD_JSON>',
      },
    ],
    expectedTier: "warm",
    expectedQualified: false,
  },
  {
    id: "c10",
    phoneNumber: "94771000010@s.whatsapp.net",
    senderName: "Pradeep",
    inboundCount: 2,
    assignedTo: null,
    lastTime: "2026-12-12T10:10:00Z",
    turns: [
      {
        aiRawReply:
          'We provide a 1-year manufacturer warranty and full on-site operational training.<LEAD_JSON>{"customer_name":null,"customer_phone":null,"location":null,"score":58,"tier":"warm","qualified":false,"summary":"Asked about warranty coverage and operator training."}</LEAD_JSON>',
      },
    ],
    expectedTier: "warm",
    expectedQualified: false,
  },
  {
    id: "c11",
    phoneNumber: "94771000011@s.whatsapp.net",
    senderName: "Heshan",
    inboundCount: 2,
    assignedTo: null,
    lastTime: "2026-12-12T10:11:00Z",
    turns: [
      {
        aiRawReply:
          'The modular aluminum frame weighs 60-90 kg and fits in a van or car trunk.<LEAD_JSON>{"customer_name":null,"customer_phone":null,"location":null,"score":55,"tier":"warm","qualified":false,"summary":"Asked about machine portability and weight."}</LEAD_JSON>',
      },
    ],
    expectedTier: "warm",
    expectedQualified: false,
  },
  {
    id: "c12",
    phoneNumber: "94771000012@s.whatsapp.net",
    senderName: "Kavin",
    inboundCount: 2,
    assignedTo: "staff-a",
    lastTime: "2026-12-12T10:12:00Z",
    turns: [
      {
        aiRawReply:
          'Hi! Welcome to Visualado.<LEAD_JSON>{"customer_name":null,"customer_phone":null,"location":null,"score":15,"tier":"cold","qualified":false,"summary":"Initial greeting."}</LEAD_JSON>',
      },
      {
        aiRawReply:
          'Speed is 6 to 25 sq. meters/hour depending on head configuration.<LEAD_JSON>{"customer_name":null,"customer_phone":null,"location":null,"score":52,"tier":"warm","qualified":false,"summary":"Upgraded interest: asked print speed and area coverage."}</LEAD_JSON>',
      },
    ],
    expectedTier: "warm",
    expectedQualified: false,
  },
  {
    id: "c13",
    phoneNumber: "94771000013@s.whatsapp.net",
    senderName: "Ramesh",
    inboundCount: 1,
    assignedTo: null,
    lastTime: "2026-12-12T10:13:00Z",
    turns: [
      {
        aiRawReply:
          'Here are the available wall printer specs.<LEAD_JSON>{"customer_name":null,"customer_phone":null,"location":null,"score":45,"tier":"warm","qualified":false,"summary":"Tamil inquiry asking general machine specs."}</LEAD_JSON>',
      },
    ],
    expectedTier: "warm",
    expectedQualified: false,
  },

  // --- 7 COLD / NOISE / EDGE-CASE CONTACTS ---
  {
    id: "c14",
    phoneNumber: "94771000014@s.whatsapp.net",
    senderName: "Chatty NonBuyer",
    inboundCount: 8,
    assignedTo: null,
    lastTime: "2026-12-12T10:14:00Z",
    turns: [
      {
        aiRawReply:
          'Let me know if you have any questions about our wall printing machines.<LEAD_JSON>{"customer_name":null,"customer_phone":null,"location":null,"score":15,"tier":"cold","qualified":false,"summary":"Sent 8 casual one-word messages with no buying intent."}</LEAD_JSON>',
      },
    ],
    expectedTier: "cold",
    expectedQualified: false,
  },
  {
    id: "c15",
    phoneNumber: "94771000015@s.whatsapp.net",
    senderName: "Nadeesha",
    inboundCount: 2,
    assignedTo: null,
    lastTime: "2026-12-12T10:15:00Z",
    turns: [
      {
        aiRawReply:
          'We only import commercial wall printing machines, not T-shirt printers.<LEAD_JSON>{"customer_name":null,"customer_phone":null,"location":null,"score":10,"tier":"cold","qualified":false,"summary":"Wrong product inquiry: asked for T-shirt printing."}</LEAD_JSON>',
      },
    ],
    expectedTier: "cold",
    expectedQualified: false,
  },
  {
    id: "c16",
    phoneNumber: "94771000016@s.whatsapp.net",
    senderName: "Amal",
    inboundCount: 1,
    assignedTo: null,
    lastTime: "2026-12-12T10:16:00Z",
    turns: [
      {
        aiRawReply:
          'Hello! Welcome to Visualado.<LEAD_JSON>{"customer_name":null,"customer_phone":null,"location":null,"score":10,"tier":"cold","qualified":false,"summary":"Casual greeting only."}</LEAD_JSON>',
      },
    ],
    expectedTier: "cold",
    expectedQualified: false,
  },
  {
    id: "c17",
    phoneNumber: "94771000017@s.whatsapp.net",
    senderName: "Promo Bot",
    inboundCount: 1,
    assignedTo: null,
    lastTime: "2026-12-12T10:17:00Z",
    turns: [
      {
        aiRawReply:
          'Please contact us if you need wall printing machinery.<LEAD_JSON>{"customer_name":null,"customer_phone":null,"location":null,"score":5,"tier":"cold","qualified":false,"summary":"Spam promotional message."}</LEAD_JSON>',
      },
    ],
    expectedTier: "cold",
    expectedQualified: false,
  },
  {
    id: "c18",
    phoneNumber: "94771000018@s.whatsapp.net",
    senderName: "Placeholder Test",
    inboundCount: 1,
    assignedTo: null,
    lastTime: "2026-12-12T10:18:00Z",
    turns: [
      {
        aiRawReply:
          'How can I help?<LEAD_JSON>{"customer_name":"...","customer_phone":"N/A","location":"Unknown","score":20,"tier":"cold","qualified":false,"summary":"Vague message."}</LEAD_JSON>',
      },
    ],
    expectedTier: "cold",
    expectedQualified: false,
  },
  {
    id: "c19",
    phoneNumber: "94771000019@s.whatsapp.net",
    senderName: "Negative Score Edge",
    inboundCount: 1,
    assignedTo: null,
    lastTime: "2026-12-12T10:19:00Z",
    turns: [
      {
        aiRawReply:
          'Thanks for reaching out.<LEAD_JSON>{"customer_name":null,"customer_phone":null,"location":null,"score":-25,"tier":"invalid_tier","qualified":false,"summary":"Out-of-bounds score test."}</LEAD_JSON>',
      },
    ],
    expectedTier: "cold",
    expectedQualified: false,
  },
  {
    id: "c20",
    phoneNumber: "94771000020@s.whatsapp.net",
    senderName: "Malformed JSON Edge",
    inboundCount: 1,
    assignedTo: null,
    lastTime: "2026-12-12T10:20:00Z",
    turns: [
      {
        aiRawReply: "Hello there!<LEAD_JSON>{broken json",
      },
    ],
    expectedTier: "cold",
    expectedQualified: false,
  },
];

describe("20-Customer Smart Lead System Simulation", () => {
  it("scores, persists, sanitizes, filters, and ranks all 20 simulated customers accurately", () => {
    expect(SIMULATED_CUSTOMERS).toHaveLength(20);

    const persistedRows: LeadRow[] = [];

    for (const customer of SIMULATED_CUSTOMERS) {
      let dbRecord: ExistingLeadRecord | null = null;
      let hasOrder = false;

      for (const turn of customer.turns) {
        const { parsedLead, cleanResponse } = processAiReply(turn.aiRawReply);

        expect(cleanResponse).not.toContain("<LEAD_JSON>");
        expect(cleanResponse).not.toContain("</LEAD_JSON>");

        if (turn.orderCreated) hasOrder = true;

        if (parsedLead || turn.orderCreated) {
          const upsert = buildLeadUpsertPayload({
            userId: "visualado-owner",
            phoneNumber: customer.phoneNumber,
            senderName: customer.senderName,
            rawLead: parsedLead,
            existingLead: dbRecord,
            orderCreated: Boolean(turn.orderCreated),
            nowIso: customer.lastTime,
          });
          dbRecord = { ...upsert };
        }

        if (turn.manualStatusAfterTurn && dbRecord) {
          dbRecord = { ...dbRecord, status: turn.manualStatusAfterTurn };
        }
      }

      const score = normalizeLeadScore(dbRecord?.lead_score ?? 0, hasOrder);
      const tier = hasOrder ? "hot" : normalizeLeadTier(dbRecord?.lead_tier, score);

      const row: LeadRow = {
        id: customer.id,
        phone_number: customer.phoneNumber,
        contact_phone: dbRecord?.contact_phone ?? null,
        customer_name: dbRecord?.customer_name || customer.senderName || "Unknown",
        location: dbRecord?.location ?? null,
        lead_score: score,
        lead_tier: tier,
        ai_summary: dbRecord?.ai_summary ?? null,
        is_qualified: Boolean(dbRecord?.is_qualified || hasOrder || score >= 75),
        assigned_to: customer.assignedTo,
        status: dbRecord?.status || "new",
        inbound_count: customer.inboundCount,
        has_order: hasOrder,
        last_time: customer.lastTime,
      };

      expect(row.lead_tier).toBe(customer.expectedTier);
      expect(isLeadQualified(row)).toBe(customer.expectedQualified);
      persistedRows.push(row);
    }

    // Specific edge-case assertions
    const c03 = persistedRows.find((r) => r.id === "c03")!;
    expect(c03.lead_score).toBe(90);
    expect(c03.status).toBe("follow_up");
    expect(c03.location).toBe("Colombo");

    const c07 = persistedRows.find((r) => r.id === "c07")!;
    expect(c07.lead_score).toBe(75);
    expect(c07.lead_tier).toBe("hot");

    const c14 = persistedRows.find((r) => r.id === "c14")!;
    expect(c14.inbound_count).toBe(8);
    expect(isLeadQualified(c14)).toBe(false);

    const c18 = persistedRows.find((r) => r.id === "c18")!;
    expect(c18.location).toBeNull();
    expect(c18.contact_phone).toBeNull();

    const c19 = persistedRows.find((r) => r.id === "c19")!;
    expect(c19.lead_score).toBe(0);

    const c20 = persistedRows.find((r) => r.id === "c20")!;
    expect(c20.lead_score).toBe(0);
    expect(c20.lead_tier).toBe("cold");

    // Default dashboard ranking (Highest score first)
    const ranked = filterAndSortLeads({
      rows: persistedRows,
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

    expect(ranked.slice(0, 7).every((r) => r.lead_tier === "hot")).toBe(true);
    expect(ranked.slice(7, 13).every((r) => r.lead_tier === "warm")).toBe(true);
    expect(ranked.slice(13, 20).every((r) => r.lead_tier === "cold")).toBe(true);

    // Filter checks
    const hotLeads = filterAndSortLeads({
      rows: persistedRows,
      isStaff: false,
      search: "",
      filterStaff: "__all__",
      filterStatus: "__all__",
      filterTier: "hot",
      qualifiedOnly: false,
      sortBy: "score_desc",
      allToken: "__all__",
      unassignedToken: "__unassigned__",
    });
    expect(hotLeads).toHaveLength(7);

    const qualifiedLeads = filterAndSortLeads({
      rows: persistedRows,
      isStaff: false,
      search: "",
      filterStaff: "__all__",
      filterStatus: "__all__",
      filterTier: "__all__",
      qualifiedOnly: true,
      sortBy: "score_desc",
      allToken: "__all__",
      unassignedToken: "__unassigned__",
    });
    expect(qualifiedLeads).toHaveLength(7);

    // Location search
    const kandySearch = filterAndSortLeads({
      rows: persistedRows,
      isStaff: false,
      search: "kandy",
      filterStaff: "__all__",
      filterStatus: "__all__",
      filterTier: "__all__",
      qualifiedOnly: false,
      sortBy: "score_desc",
      allToken: "__all__",
      unassignedToken: "__unassigned__",
    });
    expect(kandySearch.map((r) => r.id)).toEqual(["c01"]);

    // Staff isolation
    const staffALeads = filterAndSortLeads({
      rows: persistedRows,
      isStaff: true,
      currentUserId: "staff-a",
      search: "",
      filterStaff: "__all__",
      filterStatus: "__all__",
      filterTier: "__all__",
      qualifiedOnly: false,
      sortBy: "score_desc",
      allToken: "__all__",
      unassignedToken: "__unassigned__",
    });
    expect(staffALeads.every((r) => r.assigned_to === "staff-a")).toBe(true);
    expect(staffALeads).toHaveLength(5);

    console.table(
      ranked.map((r, i) => ({
        rank: i + 1,
        id: r.id,
        name: r.customer_name,
        location: r.location || "-",
        tier: r.lead_tier.toUpperCase(),
        score: r.lead_score,
        qualified: isLeadQualified(r) ? "YES" : "NO",
        msgs: r.inbound_count,
        status: r.status,
      }))
    );
  });
});
