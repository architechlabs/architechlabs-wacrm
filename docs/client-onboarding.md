# Client Onboarding Guide

How a new client organization goes from signup to live on WhatsApp — who does what, in order.

## The loop at a glance

| Step | Who | What |
|---|---|---|
| 1 | Client | Signs up for an account |
| 2 | Platform owner | Creates their organization (one click) |
| 3 | Client | Connects their WhatsApp number themselves |
| 4 | Client | Adds their payment method in Meta (one time) |
| 5 | Client | Invites their team |

Steps 3–5 need **zero involvement from Architech**. That is by design.

**Additional numbers are automatic.** Once a WABA is connected, any further
number the client adds in WhatsApp Manager / Meta Business Suite appears in
the CRM on its own — the app's webhook detects it and provisions the line.
No IDs to copy, no Architech involvement. The client (or an org admin) can
also click **Sync numbers from Meta** in Settings → WhatsApp as a manual
backstop. Numbers removed on Meta's side are marked disconnected, never
deleted.

## Step 1 — Client signs up

The client creates an account at the app URL. They land on a waiting page — they have no organization yet. This is correct.

## Step 2 — Platform owner creates the organization

In `/platform` → Organizations: pick the client from the pending-user dropdown, enter the organization name, click **Create organization**. The client becomes its Owner. The org starts completely empty — no lines, no data.

## Step 3 — Client connects WhatsApp (Embedded Signup)

The client signs in → Settings → WhatsApp → **Connect WhatsApp** → Meta's popup:

1. Log in with the Facebook account that administers *their* business
2. Select their business portfolio (or create one in the flow)
3. Select or create a WhatsApp Business Account (WABA)
4. Add their phone number — verify with the OTP sent to that phone (SMS or voice)

Done. The line appears in their organization automatically — correctly scoped, encrypted, subscribed. Architech never sees or touches their credentials.

**Alternative — partner onboarding.** If the client can't or won't run
Embedded Signup, the platform owner can instead record a WABA onboarding
request in `/platform` → WABA onboarding (target org + the client's Business
Portfolio ID), request the WABA in Meta Business Suite, and the webhook
provisions the numbers automatically once the client accepts. See
`docs/platform-operations.md` for the full flow.

**Requirements:** HTTPS is mandatory (automatic in production; locally use `npm run dev:https`). The business portfolio that owns the Architech app can never be selected in this flow — that's normal, clients use their own businesses.

## Step 4 — Client adds a payment method

One manual step, five minutes, once ever. Without it, incoming messages and replies still work, but business-initiated template messages will not send.

How the client does it:

1. Go to [business.facebook.com](https://business.facebook.com) and make sure the correct business portfolio is selected in the top-left dropdown — the same one used during Embedded Signup
2. Open **WhatsApp Manager** (left menu, or directly at business.facebook.com/wa/manage)
3. Select the WhatsApp Business Account holding their number
4. In the left menu open **Account tools → Payment methods** (in some layouts: **Settings → Payment settings**)
5. Click **Add payment method** → enter a credit or debit card → save
6. Confirm the payment method shows as attached to that WABA

That is everything. Billing starts automatically — Meta charges per template message sent (marketing and utility categories), while customer-initiated conversations are free. Charges appear in the same Payment settings area with a downloadable invoice history.

If anything ever goes wrong with messaging later, the first diagnostic question is always: *does this WABA still have a valid payment method attached?*

## Step 5 — Client invites their team

Settings → Team members → Invite User → copy the one-time link and send it. New members join with no permissions; the client grants access on the User Permissions page.

## Who pays for what

- **Meta conversation charges** → billed by Meta directly to the client's payment method. The client owns their WABA, their number, their bill.
- **CRM subscription** → billed by Architech separately (Razorpay).
- Architech never holds client payment data and never owns client WABAs — but keeps full operational control through the API (send, templates, insights) plus platform-owner workspace access for support.

## Rules to remember

1. Never onboard a client number by pasting IDs manually — Embedded Signup
   (or the platform console's partner WABA flow) is the only path. Manual
   token paste is what caused the dead-line incident. Numbers added later to
   an already-connected WABA provision themselves via webhook; the Settings
   sync button is only a backstop.
2. One phone number can only ever belong to one organization.
3. Architech's own numbers are the exception: they are managed directly in Meta Business Suite and connected with the system-user token.
4. Test with clearly-named throwaway orgs (e.g. `Test Client Co`) — they stay in the platform console forever.
