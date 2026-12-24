# LinkedIn Company Page integration

v1 scope: connect **one LinkedIn Company Page per workspace**, sync the page's
posts and comments, reply publicly to comments, and publish text or
single-image posts immediately. Analytics, scheduling, video/document posts,
@mention monitoring, notifications, outbound webhooks, and the public API are
deferred.

## LinkedIn Developer Portal setup

App: Architech Labs (Client ID `86po0lp6hhn6wk`), Community Management API
added on the **Development tier**.

1. **Auth tab → Authorized redirect URLs**
   - Production: `https://whatsapp.architechlabs.in/api/linkedin/oauth/callback`
   - Local dev: `http://localhost:3000/api/linkedin/oauth/callback` or an HTTPS
     tunnel URL (e.g. `https://<id>.ngrok-free.app/api/linkedin/oauth/callback`).
     The URL must match exactly (scheme, host, port, path).
2. **Products tab**
   - Community Management API (already added) grants the organization scopes
     `r_organization_social`, `r_organization_social_feed`,
     `w_organization_social`, `w_organization_social_feed`, and
     `rw_organization_admin`, plus `r_basicprofile`.
   - `r_basicprofile` is used to identify the connecting member via
     `GET /v2/me`; **Sign In with LinkedIn using OpenID Connect** is not
     required.
3. **Auth tab → OAuth 2.0 scopes** should list the scopes above. If a requested
   scope is missing, LinkedIn may issue a token without it; the callback
   validates granted scopes and asks the admin to check the app configuration.
4. The connecting member must have an approved **ADMINISTRATOR** role on the
   Company Page.

## Environment variables

Add to `.env.local` and `.env.production.local`:

```dotenv
LINKEDIN_CLIENT_ID=86po0lp6hhn6wk
LINKEDIN_CLIENT_SECRET=...
LINKEDIN_API_VERSION=202611   # optional; YYYYMM, defaults to 202611 in code
```

Worker deploys use `--keep-vars`, so sync production secrets with:

```bash
npm run setup:production
```

`scripts/complete-production-setup.mjs` includes `LINKEDIN_CLIENT_ID` and
`LINKEDIN_CLIENT_SECRET` in its worker-secret list.

## Database

- `supabase/migrations/101_linkedin_integration.sql` — `linkedin_config`,
  `linkedin_posts`, `linkedin_comments`, RLS policies, grants, and realtime
  publication.
- `supabase/migrations/102_linkedin_permissions.sql` — `linkedin.view`,
  `linkedin.comments`, `linkedin.publish`, `linkedin.manage`, plus the Viewer
  preset extension.
- `supabase/migrations/103_linkedin_analytics_inbox.sql` — post assignment
  columns, internal notes (`linkedin_post_notes`), analytics snapshots
  (`linkedin_metrics_daily`, `linkedin_post_metrics`), and widened inbox
  read/update policies for commenters.

Apply these migrations to the target Supabase project, then regenerate the
Drizzle schema:

```bash
npm run db:pull
```

## Behavior

- **Connection**: Settings → LinkedIn → Connect. OAuth tokens are stored
  AES-256-GCM encrypted (`src/lib/whatsapp/encryption.ts`). If the connecting
  member administers multiple pages, the settings panel shows a page picker.
  A page can only be claimed by one workspace at a time; disconnecting clears
  the claim.
- **Tokens**: access tokens last 60 days; refresh tokens (365 days) are used
  when LinkedIn issues them. The token helper refreshes proactively within 7
  days and retries once on a 401. A revoked/expired refresh token marks the
  connection `error` and requires Reconnect.
- **Sync**: `POST /api/linkedin/sync` (also the Sync button on `/linkedin` and
  Settings) fetches up to 10 recent posts, 50 comments per post, and expands
  up to 5 reply threads per sync. The first sync does not mark comments unread;
  later syncs increment the post's unread count for new inbound comments. A
  30-second minimum interval and rate limit protect the Development-tier quota.
  Posts deleted directly on LinkedIn are soft-deleted in the CRM
  (`linkedin_posts.deleted_at`) during sync reconciliation: when the fetched
  page is exhaustive (fewer than 10 posts) every missing row is marked, and
  when the page is full only rows inside the fetched window are — posts
  published in the last 15 minutes are exempt to tolerate indexing lag.
  Deleted posts are hidden from the inbox, publish lists, and the per-post
  analytics table; their metrics rows are retained in the database.
- **Publishing**: `POST /api/linkedin/posts` accepts `multipart/form-data`
  (`commentary` ≤ 3,000 chars; optional `image` JPG/PNG/GIF ≤ 5 MB). Images use
  LinkedIn's Images API (`initializeUpload` → PUT bytes → image URN). Posts are
  published immediately as the Company Page. Commentary is escaped for
  LinkedIn's "little text" format so user text renders verbatim; paired
  `**segments**` are converted to unicode bold characters first (LinkedIn
  has no native bold formatting).
- **Replies**: `POST /api/linkedin/comments/reply` posts a public comment reply
  (≤ 1,250 chars) as the page and stores the reply locally.
- **Comments inbox**: posts can be assigned to teammates, filtered
  (All / Unassigned / Mine / Unread), bulk-marked read or assigned, and carry
  team-only internal notes (`linkedin_post_notes`) that are never posted to
  LinkedIn. The reply box includes a picker for text quick replies (reuses the
  account's `quick_replies` table via `GET /api/linkedin/quick-replies`).
- **Analytics**: `GET /api/linkedin/analytics` returns daily follower gains,
  page views, impressions/clicks/likes/comments/shares, and per-post metrics.
  `POST /api/linkedin/analytics/refresh` (or the first sync after 30 minutes)
  fetches follower/page/share/post statistics from LinkedIn using
  `rw_organization_admin` + `r_organization_social`, stores snapshots in
  `linkedin_metrics_daily` / `linkedin_post_metrics`, and updates
  `linkedin_config.last_analytics_synced_at`. Refresh is rate-limited and
  throttled to protect the Development-tier quota. LinkedIn metrics can lag up
  to 2 days.
- **Permissions**: `linkedin.view` (page, posts, comments, analytics),
  `linkedin.comments` (reply, assign, internal notes, quick replies),
  `linkedin.publish` (publish), `linkedin.manage` (connect, disconnect, select
  page).

## Development tier limits

The Development tier is for building/testing only:

- 500 API calls / app / 24h and 100 calls / member / 24h
- `BATCH_GET` disabled
- Webhooks for Social Actions disabled
- Upgrade to Standard within 12 months of approval for production use

Because webhooks are disabled, v1 uses manual sync only. Apply for Standard
tier (with a demo/screencast of the OAuth, token refresh, page selection,
comment reply, and publishing flows) before onboarding client pages at scale.

## API mapping

All LinkedIn HTTP calls live in `src/lib/linkedin/api.ts`. Versioned calls send
`Linkedin-Version: <YYYYMM>` and `X-Restli-Protocol-Version: 2.0.0`; finders
also send `X-RestLi-Method: FINDER`.

| Action | Endpoint |
| --- | --- |
| OAuth authorize / token | `https://www.linkedin.com/oauth/v2/authorization`, `.../accessToken` |
| Member identity | `GET /v2/me` (`r_basicprofile`) |
| Administered pages | `GET /rest/organizationAcls?q=roleAssignee` (falls back to `/v2/organizationalEntityAcls` on 404) |
| Page metadata | `GET /rest/organizations/{id}?fields=id,localizedName,vanityName,logoV2:(original)` |
| List page posts | `GET /rest/posts?q=author&author=urn:li:organization:{id}&count=10&sortBy=CREATED` |
| Create post | `POST /rest/posts` (`201` + `x-restli-id` post URN) |
| Image upload | `POST /rest/images?action=initializeUpload`, then `PUT` bytes to `uploadUrl` |
| List comments / replies | `GET /rest/socialActions/{encodedUrn}/comments` |
| Create comment / reply | `POST /rest/socialActions/{encodedPostUrn}/comments` (`actor`, `object`, `message.text`, optional `parentComment`) |
| Total followers | `GET /v2/networkSizes/{orgUrn}?edgeType=CompanyFollowedByMember` |
| Follower gains (daily) | `GET /rest/organizationalEntityFollowerStatistics?q=organizationalEntity&organizationalEntity=...&timeIntervals=(...)` |
| Page views (daily) | `GET /rest/organizationPageStatistics?q=organization&organization=...&timeIntervals=(...)` |
| Share stats (daily) | `GET /rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=...&timeIntervals=(...)` |
| Post stats (lifetime) | `GET /rest/organizationalEntityShareStatistics?...&shares=List(...)` / `ugcPosts=List(...)` |

## Troubleshooting

- **Redirect_uri doesn't match** — the URL sent by the app must exactly match
  an Authorized redirect URL. Open the app on the same origin you registered
  (localhost vs tunnel); the redirect URI is derived from the request origin.
- **LinkedIn shows "Bummer, something went wrong"** — usually an unauthorized
  scope. Confirm the Auth tab lists `r_basicprofile` plus the five organization
  scopes (`r_organization_social`, `r_organization_social_feed`,
  `w_organization_social`, `w_organization_social_feed`,
  `rw_organization_admin`). After the redirect, Settings → LinkedIn shows the
  exact `error_description`.
- **Missing permissions error after consent** — check the app's Products and
  Auth tab scopes; the callback lists the missing scopes.
- **No pages found** — the connecting member needs an approved ADMINISTRATOR
  role on the Page.
- **401 / reconnect prompt** — the access token expired without a usable
  refresh token, or the member lost access to the Page. Click Reconnect.
- **429 / quota** — Development tier call limits; wait before syncing again.
- **Commenter name shows "LinkedIn member"** — LinkedIn comment payloads expose
  the actor URN, not profile details; v1 does not enrich commenter profiles.
