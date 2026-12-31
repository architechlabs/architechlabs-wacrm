# Escalation System — one number, every entry point, routed to departments

How a single WhatsApp number (+91 74282 22333) can serve as the entry point for every channel (website, Instagram, LinkedIn, QR, …), how the CRM handles each request, and how it is automatically routed to the right department — with escalation levels on top.

![Escalation system map](escalation-system-map.png)

*Step-by-step detail: [escalation-journey-map.md](escalation-journey-map.md)*

```mermaid
flowchart LR
  subgraph ENTRY["1. Entry points"]
    W1["Website architechlabs.in · chat button"]
    IG["Instagram @architechlabs.in · wa.me link"]
    LI["LinkedIn Architech Labs · Google · QR"]
    W2["Website live chat (planned: inbound API / widget)"]
    IGDM["Instagram DM (native IG inbox — separate)"]
  end

  subgraph NUM["2. One number"]
    N["+91 74282 22333 · default WhatsApp line"]
  end

  subgraph CRM["3. Architech CRM — WhatsApp Inbox"]
    WH["Webhook · find-or-create contact + conversation"]
    FLOW["Flow · menu: Sales · Support · Product · Engineering"]
    AUTO["Automations · keyword_match → add_tag → assign_conversation"]
    AI["AI auto-reply (optional)"]
    CONV["Conversation · department tag + assigned agent · sticky routing"]
  end

  subgraph DEPT["4. Departments (tags today)"]
    S["Sales"]
    SU["Support"]
    P["Product"]
    E["Engineering"]
  end

  subgraph ESC["5. Escalation levels (planned)"]
    L1["Lvl-1 · first-line agent"]
    L2["Lvl-2 · senior / lead"]
    L3["Lvl-3 · manager / engineering"]
  end

  W1 --> N
  IG --> N
  LI --> N
  W2 -. planned .-> WH
  N --> WH
  WH --> FLOW
  WH --> AUTO
  WH --> AI
  FLOW --> CONV
  AUTO --> CONV
  CONV --> S
  CONV --> SU
  CONV --> P
  CONV --> E
  S --> L1
  SU --> L1
  P --> L1
  E --> L1
  L1 -. "no reply / SLA breach" .-> L2
  L2 -. "still unresolved" .-> L3
  IGDM -. "not routed today" .-> SU
```

**Legend:** solid = live in the CRM today · dashed = planned.

## 1 · Entry points — getting everyone to the same number

| Entry point | How it reaches the CRM | Status |
|---|---|---|
| Website `architechlabs.in` | "Chat on WhatsApp" button / `wa.me/917428222333` link or QR code — opens a WhatsApp chat with the number | Live today |
| Instagram `@architechlabs.in` / Facebook | Same `wa.me` link in bio, posts, stories; or Instagram's "Message on WhatsApp" button | Live today |
| LinkedIn "Architech Labs" page | Same `wa.me` link in About/website field/posts — LinkedIn exposes **no API for company-page messages**, so the link is the only route | Live today |
| Google Business / ads / QR | Same `wa.me` link | Live today |
| Native Instagram DM | The CRM has a separate Instagram inbox (`/instagram`, `instagram_conversations.assigned_to`) | Exists, but separate from the WhatsApp inbox — manual assignment, no flow/automation routing |
| Website live chat | Would create a conversation + customer message inside the CRM directly | Not built — needs a small inbound API endpoint or embeddable widget |

The key idea: **one WhatsApp number = one queue**. Every channel that can carry a link can funnel people into the same inbox.

## 2 · One number — +91 74282 22333

The workspace's default WhatsApp line. All click-to-chat entry points open a conversation with this number, so every request — regardless of where the customer started — lands in the same WhatsApp inbox as a normal conversation.

## 3 · CRM routing — what happens to each request

Every inbound WhatsApp message goes through the webhook, which finds-or-creates the contact + conversation and then runs three engines:

| Engine | What it does for routing | Status |
|---|---|---|
| **Flows** | Stateful menu: send buttons/list ("Sales · Support · Product · Engineering") → branch on the tapped option → `set_tag` (department) → `handoff` node with `assign_to` sets the agent | Live |
| **Automations** | `keyword_match` triggers (e.g. "price/quote/demo" → Sales, "bug/error/refund" → Support) → steps: `add_tag` (department), `assign_conversation`, `send_message`/`template`, `condition`, `wait`, `send_webhook`, `create_deal` | Live |
| **AI auto-reply** | Answers from the knowledge base, hands off to a human | Live (optional) |

After routing, the conversation model takes over:

- **Sticky routing** keeps every further reply with the assigned agent — see [sticky-conversation-routing.md](sticky-conversation-routing.md).
- **Chat-scoped access** (migration 110): the assignee can view and reply to that chat even without a grant on the whole line.
- **Visibility**: agents see unassigned threads on their lines plus their own assigned threads; managers/owner/admin see everything.

## 4 · Departments — how they are modeled

There is no department/team object in the CRM yet. Today a department is modeled with:

- a **tag** per department (`Sales`, `Support`, `Product`, `Engineering`) applied by the flow/automation, and
- **assignment** to a specific agent (`handoff` in flows, `assign_conversation` in automations — specific user, or round-robin which currently just picks the first member).

Planned department objects: `departments` + `department_members(department_id, user_id, level)` tables, round-robin *within* a department, inbox department tabs/filters, and a `route_to_department` action for flows and automations.

## 5 · Escalation levels — Lvl-1 → Lvl-2 → Lvl-3

**Not built today.** There is no SLA timer, no priority/level field, and no "customer unanswered for X minutes" trigger. Approximation with what exists: an automation with `wait` → `condition` → `assign_conversation` + `add_tag` + `send_webhook` (notify) — but it cannot detect "no first reply yet".

Planned escalation engine:

1. SLA timers (first response / resolution) tracked per conversation
2. Sweep on the existing 2-minute automation cron: unanswered past the threshold → bump level L1 → L2 → L3
3. Reassign to the next-level agent of the same department, notify (webhook / in-app), and audit the escalation
4. Inbox badges for level and SLA breach

## What to build, in order

| Phase | Work | Effort |
|---|---|---|
| 1 — configure now | Point all channels at `wa.me/917428222333`; build one Flow with a department menu → tag + handoff; add keyword automations per department | No code |
| 2 — departments | Department objects, member levels, round-robin in department, inbox department filter, `route_to_department` action | Medium |
| 3 — escalation engine | SLA timers + cron sweep + auto-reassign L1→L2→L3 + notifications + audit | Medium |
| 4 — more entry points | Website inbound endpoint/widget; route native Instagram DMs into the same department assignment | Medium |
| 5 — optional | AI intent classification to pick the department when keywords don't match | Small |

## See also

- [sticky-conversation-routing.md](sticky-conversation-routing.md) — how replies stay with the assigned agent
- [user-permissions-architecture.md](user-permissions-architecture.md) — who can see which conversations (line grants, chat-scoped access)
- [platform-operations.md](platform-operations.md) — platform owner operations
