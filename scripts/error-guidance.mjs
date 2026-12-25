// error-guidance — what to DO about each error code, and where to go to fix it.
//
// openapi.yaml's ErrorCode table says what a code MEANS. This says what to change, which is what
// somebody in the middle of an outage actually needs. It is the one piece of error copy the spec
// does not already carry, so it is authored exactly once, here, and generated into every surface
// that shows it:
//
//   scripts/gen-api-docs.mjs   -> apps/marketing/lib/docs/generated.ts -> the /docs/errors page
//   scripts/gen-mcp-tools.mjs  -> packages/mcp/src/generated/errors.ts -> the MCP server's replies
//
// `scripts/check-docs-drift.mjs` rule 8 asserts these keys are exactly openapi.yaml's ErrorCode
// enum, so a code added to the API cannot ship without an answer, and an answer cannot outlive the
// code it answers for.

/** Code -> what to change. Prose, rendered as-is on the docs page and in an MCP tool reply. */
export const ERROR_GUIDANCE = {
  INVALID_REQUEST:
    "Fix the request before retrying. Common causes: a body that is not JSON, an unknown value in a query parameter, a cursor you constructed rather than passed back, or a missing `Idempotency-Key` on a creating POST.",
  INVALID_API_KEY:
    "Check the key is present, complete, and sent as `Authorization: Bearer <key>`. This response never distinguishes a missing key from a wrong one, so you cannot tell from it which mistake you made.",
  API_KEY_REVOKED:
    "Someone revoked or rotated this key. Create a new one in the dashboard and update your integration. Nothing you can send will make this key work again.",
  API_KEY_EXPIRED:
    "The key passed its `expires_at`. Create a replacement. If you did not expect an expiry, check whether the key was created with one.",
  INSUFFICIENT_SCOPE:
    "Either the key lacks the scope, or its creator's permissions no longer cover it. Check `GET /ping` for the scopes the key carries now, then check the creator still has the matching dashboard permission. It never means the object belongs to someone else. For an AI agent, tell the person which permission row (for example \"Articles\" or \"Team and organisation\") needs Read or Read and write. They can add it to the SAME connection in Settings > AI agents (Permissions on that connection, or the Add button when a new permission is offered) or in Settings > API keys (Scopes on that key), with no new sign-in: the assistant stays signed in and may need to refresh its tools. Do not retry until they have.",
  NOT_ENTITLED:
    "Your plan does not include this capability. Upgrading is the only fix; topping up credits will not help. This is answered before the credit check, so it tells you nothing about your balance. On the SEO suite (every `/seo/...` route) it is a 403: the plan does not include SEO through the API and AI agents, and `error.data.available_on` names the cheapest plan that does. Tell the person; the dashboard's own SEO tools still work on their plan.",
  INSUFFICIENT_CREDITS:
    "The organisation cannot afford the next unit of work. Top up. The balance is shared by every Site under the account, so another Site may have spent it.",
  SPEND_CAP_REACHED:
    "This Site hit the monthly ceiling you configured for it, not a platform limit. Raise the cap in the dashboard or wait for the period to reset. `GET /usage` shows the cap, what has been spent against it, and whether it is reached.",
  PAYMENT_METHOD_REQUIRED:
    "You have used everything included with your account for this resource, and there is no payment method on file to bill the rest to. Add a card and retry; the same request will then succeed. This is not a plan limit and upgrading will not fix it: storage, documents, seats, Sites and domains are pay-as-you-go on every plan including Free, so the fix is a card rather than a tier. Nothing you have already published stops serving while this is outstanding, and `GET /usage` shows which resource ran out and what the next unit costs.",
  NOT_FOUND:
    "Either there is no such object, or it belongs to a different Site. If you are certain the id is right, check you are using the key for the correct Site.",
  SLUG_CONFLICT:
    "Another object on this Site already uses that slug. Pick a different one, or let the API derive one by omitting `slug`.",
  IDEMPOTENCY_KEY_CONFLICT:
    "You reused a key with a different body. That is a bug in the client rather than a retry: generate one key per logical operation and reuse it only to repeat that same operation.",
  IDEMPOTENCY_KEY_IN_FLIGHT:
    "The first request with this key is still running. Wait a moment and retry with the same key; you will get the original response replayed.",
  CONFLICT:
    "The request clashes with the object's current state. Read `error.message` first: when it names the step to take (for example \"This article is live. Unpublish it first.\" or \"Remove the current custom domain first.\"), do that step, then retry. When it says a scan is already running, wait a few minutes and read the result instead of starting another. Otherwise the object changed mid request: re-read it and retry.",
  PRECONDITION_FAILED:
    "Your `If-Match` did not match, so someone edited the object since you read it. Nothing was written. Re-read, merge your change on top, and retry with the new `ETag`.",
  VALIDATION_FAILED:
    "Read `error.fields`. It maps each offending field to a message you can show next to the input. The three most common causes are publishing without a title, slug or content; scheduling in the past; and sending `status`, which is read only.",
  RATE_LIMIT_EXCEEDED:
    "Back off and honour `Retry-After`. Watch `RateLimit-Remaining` on successful responses so you can slow down before you are refused rather than after. On `POST /comments`, `error.limit` names the comment limit hit: `reader` (that reader, 5 per 10 minutes: tell them to wait), `site` (300 per Site per hour) or `queue` (2,000 waiting for review: moderate the queue).",
  LIMIT_REACHED:
    "A plan quota is used up, and no top-up or card changes it: SEO features are not priced in credits. `error.data` names the `limit`, what is `used` and `included`, and when it `resets_at`. A monthly SEO quota (keyword searches, domain lookups, Prompt Explorer answers, brand lookups, prompt research) comes back on its own at the reset, which `Retry-After` gives in seconds; do not retry before then. A tracked amount at the plan's number (tracked keywords, AI prompts, competitors, pages per audit) frees up when some are removed or paused. `limit: weekly_check` means the tracker was already checked in its check interval and the next check can run on `resets_at`. Otherwise the fix is a larger plan: tell the person, who compares plans in Billing. `GET /seo/budget` shows every quota.",
  MAINTENANCE:
    "Writes are paused. Reads usually keep working and your published blog is served from cache, so your site stays up. Retry after the window in `Retry-After`.",
  INTERNAL_ERROR:
    "Ours, not yours. Safe to retry, and safer with the same `Idempotency-Key`, which guarantees you do not create a second object if the first request actually succeeded. Quote the `request_id` if you contact support.",
  FORBIDDEN:
    "Read the message: it names the reason and what to do instead, and no scope or retry changes it. On the team and permission operations it means an AI agent tried to change the access of the person it acts for, or something to do with ownership, or a change the caller's own role does not allow: a person makes that change at https://app.writavo.com/team. On a setting only a person may change (the AI agent controls) a person does it in the dashboard at the page the message names. On `POST /auth/key/extend` the key is not one that may extend itself (only a live key from a device or AI-assistant sign-in can), its creator can no longer manage API keys, or AI agent access is off; signing in again gets a fresh key. On `POST /auth/device` it means `flow` was set to `oauth`, which only Writavo's hosted MCP server may do: leave `flow` out.",
  AGENT_ACCESS_DISABLED:
    "An owner or admin turned AI agent access off for this organisation. Nothing you send will work until it is turned back on in Settings > AI agents; the key itself is fine and needs no new sign-in once it is. Keys made in the dashboard are not affected.",
  APPROVAL_REQUIRED:
    "Nothing has happened yet. Show the person `error.approval.url`, where they can approve or deny this exact request. Once they approve, send the identical request again with the header `Writavo-Approval: <error.approval.id>`. Do not change the path or the body, and do not retry in a loop: an approval lasts 24 hours.",
  APPROVAL_PENDING:
    "The person has not decided yet. Wait for them to approve at `error.approval.url`, then retry with the same `Writavo-Approval` id. Polling will not speed it up.",
  APPROVAL_DENIED:
    "A person looked at this request and said no. Do not retry it, and do not rephrase it to get around the refusal; ask them what they would like instead.",
  APPROVAL_INVALID:
    "The approval id you sent is expired, already used, for a different request, unknown, or what the request would do has changed since it was approved (\"What this request would do has changed...\"). Approvals are single use and bound to the exact request and its effect. Retry without `Writavo-Approval` to ask for a new one, and tell the person what changed.",
  PREREQUISITE_MISSING:
    "Set up the thing the message names, with the operation it names (for example `PATCH /site/settings` for a primary domain, `POST /seo/competitors` for a competitor, `POST /delivery/proxy` for the reverse proxy), then retry. Nothing was done and nothing was charged. If the missing piece is one only a person can set up (a CMS or Bing connection), give them the link from `POST /delivery/cms` or `POST /seo/backlinks/bing`.",
  COMMENTS_DISABLED:
    "The Site has reader comments turned off, so nothing about the key, the slug or the request is wrong. Turn them on with `PATCH /comments/settings` and `{\"enabled\": true}` (needs comments:write, the opt-in Reader comments row for an AI agent), or ask a person to turn them on in Settings > Site > Reader comments, then retry. A site showing comments should hide its comment form while `GET /comments/posts/{slug}` says `enabled: false`.",
  COMMENTS_CLOSED:
    "Comments have closed on this article because it was published longer ago than the Site's `close_after_days`. Tell the reader comments are closed (hide the form when `GET /comments/posts/{slug}` says `open: false`). To reopen, raise or clear `close_after_days` with `PATCH /comments/settings`.",
  PARENT_NOT_FOUND:
    "The comment in `parent_id` is not an approved comment on this article: it never existed, was deleted, is still waiting for review, or is on another article. Reply to an approved comment from `GET /comments/posts/{slug}`, or send the comment without `parent_id`.",
  FEATURE_UNAVAILABLE:
    "Writavo has this capability switched off right now, and retrying will not help. When the message says \"Spending is paused\", the organisation's plan has no daily spend cap configured, so nothing that spends credits or money can run: report it to the person, who contacts https://writavo.com/support. Otherwise use the free alternative the message names: for backlinks, the Search Console CSV import (`POST /seo/backlinks/import`) or the Bing Webmaster Tools feed (`POST /seo/backlinks/bing`).",
};

/**
 * Where a person goes to fix it. Only for codes a human can act on from the dashboard: a link on
 * `CONFLICT` would be noise. These are product URLs rather than contract, which is why they live
 * beside the guidance and not in openapi.yaml.
 */
const DASHBOARD = "https://app.writavo.com";
const DOCS = "https://writavo.com/docs";

export const ERROR_LINKS = {
  INVALID_API_KEY: [{ label: "Your API keys", url: `${DASHBOARD}/settings/api-keys` }],
  API_KEY_REVOKED: [{ label: "Create a replacement key", url: `${DASHBOARD}/settings/api-keys` }],
  API_KEY_EXPIRED: [{ label: "Create a replacement key", url: `${DASHBOARD}/settings/api-keys` }],
  INSUFFICIENT_SCOPE: [
    { label: "Your API keys and their scopes", url: `${DASHBOARD}/settings/api-keys` },
    { label: "How scopes work", url: `${DOCS}/authentication` },
  ],
  NOT_ENTITLED: [{ label: "Plans and upgrades", url: `${DASHBOARD}/billing` }],
  INSUFFICIENT_CREDITS: [{ label: "Top up credits", url: `${DASHBOARD}/billing` }],
  SPEND_CAP_REACHED: [{ label: "Your spend cap", url: `${DASHBOARD}/billing` }],
  PAYMENT_METHOD_REQUIRED: [{ label: "Add a payment method", url: `${DASHBOARD}/billing` }],
  RATE_LIMIT_EXCEEDED: [{ label: "The rate limit classes", url: `${DOCS}/rate-limits` }],
  LIMIT_REACHED: [{ label: "Your plan's SEO quotas", url: `${DASHBOARD}/billing` }],
  VALIDATION_FAILED: [{ label: "The content lifecycle", url: `${DOCS}/content-lifecycle` }],
  AGENT_ACCESS_DISABLED: [{ label: "AI agent settings", url: `${DASHBOARD}/settings/agents` }],
  FORBIDDEN: [{ label: "The team and roles", url: `${DASHBOARD}/team` }],
  PREREQUISITE_MISSING: [{ label: "Settings and administration", url: `${DOCS}/administration` }],
  FEATURE_UNAVAILABLE: [{ label: "Free backlink sources", url: `${DOCS}/administration#seo` }],
  COMMENTS_DISABLED: [
    { label: "Turn on reader comments", url: `${DASHBOARD}/settings/site#comments` },
    { label: "Comments", url: `${DOCS}/comments` },
  ],
  COMMENTS_CLOSED: [{ label: "Comment settings", url: `${DASHBOARD}/settings/site#comments` }],
  PARENT_NOT_FOUND: [{ label: "Comments", url: `${DOCS}/comments` }],
  APPROVAL_PENDING: [{ label: "AI agent settings", url: `${DASHBOARD}/settings/agents` }],
};
