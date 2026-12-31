# Escalation journey — what happens to every request, step by step

The detailed companion to [escalation-system-map.md](escalation-system-map.md): exactly what happens from the moment a customer taps a link to the moment a human replies — and what the planned escalation engine adds on top.

![Escalation journey — step by step](escalation-journey-map.png)

**Legend:** solid blue = live in the CRM today · dashed gray = planned build.

## The steps in words

| # | Step | What happens | Status |
|---|---|---|---|
| 0 | **One-time setup** | You configure once, no code: a Flow with the department menu (buttons → `set_tag` → `handoff` with `assign_to`), department tags, one agent per department, keyword automations per intent | Config only |
| 1 | **Customer taps the wa.me link** | `wa.me/917428222333` from Instagram `@architechlabs.in` bio, website `architechlabs.in`, LinkedIn "Architech Labs" page, QR, ads, email. Optional pre-filled text per channel doubles as a routing keyword | Live |
| 2 | **WhatsApp chat opens on +91 74282 22333** | Every entry point lands on the same number — one queue, one inbox. No contact saving needed | Live |
| 3 | **CRM webhook receives the message** | Find-or-create contact (profile name syncs) + conversation on the line, store the message, hand off to the routing engines in parallel | Live |
| 4 | **Routing engines run in parallel** | Three paths, first match wins — see below | Live |
| 5 | **Conversation is now routed** | Department tag + `assigned_agent_id`; sticky route bound; appears in the agent's inbox even without a line grant (chat-scoped access); admins see everything | Live |
| 6 | **Agent replies** | Normal WhatsApp threading — text, media, reactions, templates, always from the correct line. Unassign/reassign moves access immediately | Live |
| 7 | **SLA breach — Lvl-1 silent** | No first reply within X minutes → the 2-minute cron sweep detects it → auto-reassign Lvl-1 → Lvl-2 in the same department + notify | **Planned** |
| 8 | **Still unresolved** | Lvl-2 exceeds resolution SLA → escalate to Lvl-3 (manager / engineering) + notify; every escalation audited; inbox badges show level + SLA state | **Planned** |

## Step 4 in detail — the three routing paths

### A · Flow menu (interactive)

1. Flow triggers on first inbound message or keyword
2. Customer receives the menu: *"What do you need help with?"* — `[Sales] [Support] [Product] [Engg]`
3. Customer taps a button → `set_tag` (department) → `handoff` assigns the agent → conversation status becomes `pending` (human needed)
4. Customer ignores the menu or types something else → reprompt up to 2×, then fallback handoff to a human

### B · Keyword automation (direct)

1. `keyword_match` fires — e.g. "pricing" → Sales, "bug" → Support, "invoice" → Product, "api" → Engineering
2. Routes immediately with no menu: `add_tag` (department) + `assign_conversation` to the agent (+ optional template reply)
3. Best for repeat/intent-clear messages — the customer never sees a menu

### C · No rule matches (safety net)

1. The message lands in the **unassigned queue**, visible to every agent with access to the line
2. First reply claims it — whoever answers becomes the owner (sticky route bound)
3. No message is ever lost: unrouted chats still reach humans

## Sequence view

```mermaid
sequenceDiagram
    autonumber
    participant C as Customer
    participant EP as Entry point<br/>(IG bio / website / LinkedIn)
    participant WA as WhatsApp<br/>+91 74282 22333
    participant HK as CRM Webhook
    participant FL as Flow engine
    participant AU as Automations
    participant DB as Conversation + Contact
    participant L1 as Lvl-1 agent (Sales)
    participant L2 as Lvl-2 senior/lead
    participant L3 as Lvl-3 manager/engg

    C->>EP: Taps wa.me/917428222333
    EP->>WA: WhatsApp opens (pre-filled text optional)
    C->>WA: "Hi, I want pricing"
    WA->>HK: Meta delivers inbound message
    HK->>DB: find-or-create contact + conversation<br/>store message
    par Engines in parallel
        HK->>FL: first_inbound_message trigger
        FL->>C: "What do you need?"<br/>[Sales][Support][Product][Engg]
    and
        HK->>AU: keyword_match check
        Note over AU: "pricing" → Sales rule armed
    end
    C->>WA: taps "Sales"
    WA->>FL: interactive reply = sales
    FL->>DB: set_tag → Sales<br/>handoff → assign_to agent<br/>status = pending
    FL->>C: "Connecting you with our team…"
    DB->>L1: appears in inbox (sticky route bound)
    L1->>C: human reply within SLA
    Note over C,L1: every further reply sticks to L1
    alt L1 silent past SLA (planned)
        DB->>L2: cron sweep reassigns + notify
    else L2 unresolved (planned)
        L2->>L3: escalate + notify
    end
```

## Decision-tree view

```mermaid
flowchart TD
    A["Inbound message on +91 74282 22333"] --> B{"Contact exists?"}
    B -- no --> C["Create contact<br/>+ conversation"]
    B -- yes --> D["Load existing<br/>conversation"]
    C --> E{"Active flow run?"}
    D --> E
    E -- yes --> F["Flow continues:<br/>process tap / text reply"]
    E -- no --> G{"Trigger match?"}
    G -- "first inbound / keyword" --> H["Start flow:<br/>send department menu"]
    G -- "keyword automation" --> I["Tag department +<br/>assign agent directly<br/>(no menu needed)"]
    G -- none --> J["Lands in unassigned queue<br/>visible to line agents"]
    H --> K{"Customer taps?"}
    K -- "Sales/Support/Product/Engg" --> L["set_tag (department)<br/>handoff → assign_to agent<br/>status = pending"]
    K -- "no tap / wrong reply" --> M["Reprompt (max 2×)"]
    M -- "still nothing" --> N["Fallback: handoff<br/>to unassigned/human"]
    I --> O["Sticky route bound"]
    L --> O
    N --> J
    O --> P["Agent replies in inbox"]
    P -. "no reply within SLA (planned)" .-> Q["Auto-reassign L1 → L2<br/>+ notify"]
    Q -. "still unresolved (planned)" .-> R["Escalate L2 → L3<br/>+ notify manager"]
```

## Routing keyword ideas per channel

Use pre-filled `wa.me` text so the first message itself carries intent + source:

| Where the link lives | Pre-filled text | Automation keyword → department |
|---|---|---|
| Website pricing page | "Hi, I want pricing" | `pricing` → Sales |
| Website support page | "Hi, I need support" | `support` → Support |
| Instagram `@architechlabs.in` bio | "Hi, I came from Instagram" | `instagram` → Sales/Support |
| LinkedIn "Architech Labs" page / posts | "Hi, I saw your LinkedIn post" | `linkedin` → Sales |
| QR on packaging / cards | "Hi, I need help with my setup" | `setup` → Support |

Format: `https://wa.me/917428222333?text=Hi%20I%20want%20pricing` (spaces URL-encoded as `%20`).

## What the planned escalation engine adds (steps 7–8)

1. **Department objects** — `departments` + `department_members(department_id, user_id, level)` so the system knows who is Lvl-1/2/3 in each department; round-robin assignment within a department
2. **SLA timers** — first-response and resolution deadlines per conversation, configurable per department
3. **Cron sweep** — the existing 2-minute automation cron checks for breaches: no first reply in X → auto-reassign Lvl-1 → Lvl-2; unresolved in Y → Lvl-2 → Lvl-3
4. **Notifications + audit** — the new assignee is notified, every escalation is written to the audit trail, inbox badges show level and SLA state

## See also

- [escalation-system-map.md](escalation-system-map.md) — the big-picture map (entry points → CRM → departments → escalation)
- [sticky-conversation-routing.md](sticky-conversation-routing.md) — how replies stay with the assigned agent
- [user-permissions-architecture.md](user-permissions-architecture.md) — who can see which conversations
