/**
 * The SEO workflows (2026-10-28): step-by-step jobs an assistant runs with the SEO suite's tools,
 * served as MCP prompts. Written for Writavo's tools (the named ones and the actions behind
 * search_writavo_actions); the in-app assistant has its own copies worded for the chat
 * (supabase/functions/_shared/seo-assistant/skills*.ts).
 *
 * Each workflow lists the tools it names in `tools`, and the smoke test checks that every one of
 * them is a tool this server registers or an action in its catalogue, so a renamed tool cannot
 * leave a workflow pointing at nothing. No em-dashes or en-dashes: this is shipped copy.
 */
export interface SeoWorkflow {
  name: string;
  title: string;
  description: string;
  /** The one optional argument each workflow takes, and what it means. */
  argument: { name: string; description: string };
  /** Every tool (snake case) and action (operationId) the text names. */
  tools: string[];
  body: string;
}

/** Said at the top of every workflow. */
const GROUND_RULES = `Ground rules for this job:
- Work on the Site this connection is for (pass site only if the person named another one from list_sites).
- Read get_site_context first: the business, goal, competitors and key pages are there. If business_overview or current_goal is empty, ask one short question or read the site, confirm what you inferred, and save it with update_site_context.
- Check the research log (read_writavo_action with operation_id getResearchLog) before buying data. The same research in the last 30 days: reuse its verdict and ask before paying again.
- Lookups count against the plan's monthly quotas (keyword searches, domain lookups, Prompt Explorer answers, brand lookups, prompt research; no credits). get_seo_budget shows what is used and left; pass estimate_only: true to see what a call counts first. Before a batch of lookups, say how many it will use. A LIMIT_REACHED answer means a quota is used up: tell the person when it resets, do not retry. If a tool returns an approval link, give it to the person as it is, call wait_for_approval, and repeat the same call with approval_id once they approve.
- Never invent a number. A null or a missing metric is unknown, and you say so.
- Finish by logging the outcome in one line (run_writavo_action, operation_id logResearch, summary "<what>: <inputs>. Verdict: <one line>"), and offer to save a report with save_report if the person wants one to share.`;

export const SEO_WORKFLOWS: SeoWorkflow[] = [
  {
    name: "seo-project-setup",
    title: "Set up a Site for SEO work",
    description: "Fill the Site memory (business, goal, audience, competitors, key pages) from the site itself and the person's answers, then point at the next three useful jobs.",
    argument: { name: "goal", description: "What the person wants from SEO, in their words, if they said." },
    tools: [
      "get_site_context", "update_site_context", "get_domain_overview", "find_serp_competitors",
      "get_search_console_performance", "saveKeyPages", "getSetupChecklist", "get_seo_budget",
    ],
    body: `Aim: a Site memory complete enough that every later job starts from facts, not guesses.

1. get_site_context. Note which sections are missing (missing_sections) and what is already known.
2. read_writavo_action with operation_id getSetupChecklist: what is connected (Search Console, Google Analytics, an audit, competitors, keywords).
3. Ask the person, in one message, only what you cannot read: the business in a sentence, the goal for the next quarter, who the customer is. If they gave a goal already ({goal}), use it.
4. Draft the sections from their answers and the site's own pages (their home page and two or three main pages). Show the draft, then save it with update_site_context in one call (business_overview, current_goal, positioning, target_audience). The audience and overview also steer the AI writer; that needs the site:write permission.
5. Competitors: ask for the two or three they compete with. If they do not know, take three to five of their core terms and run find_serp_competitors (a keyword search) to show who really ranks; let the person choose. Save them with update_site_context (add_competitors, with a note on why each matters).
6. Key pages: the pages that make money and the guides that feed them. Save them with run_writavo_action, operation_id saveKeyPages (role money, hub or spoke, and the topic each should rank for).
7. A baseline: get_domain_overview for the Site (a domain lookup) or, when Search Console is connected, get_search_console_performance for the last 3 months by query (free and first-party: prefer it).
8. End with the three most useful next jobs for their goal (for example keyword-research, seo-audit, ai-visibility-audit) and roughly how many lookups each would use.`,
  },
  {
    name: "keyword-research",
    title: "Research keywords",
    description: "Turn seed topics into a short, ranked list of keywords worth targeting, with the page to make or improve for each.",
    argument: { name: "topic", description: "The seed topic or product to research, if the person named one." },
    tools: [
      "get_site_context", "research_keywords", "get_keyword_metrics", "get_serp_results", "get_ranked_keywords",
      "get_striking_distance", "search_serp_locations", "save_keywords", "list_saved_keywords",
    ],
    body: `Aim: a list the person can act on (what to target and which page to build), not a dump of every idea.

1. Turn the request ({topic}) into one to five distinct seeds that fit the business in the Site memory.
2. When Search Console is connected, start from real demand: get_striking_distance (queries just off page one, free), then get_keyword_metrics on the best of them for difficulty and intent. Work that list first: it is the cheapest win.
3. research_keywords for the seeds (150 ideas each is usually enough). For demand in one city or region, find it with search_serp_locations and pass location_name.
4. When a competitor matters, get_ranked_keywords for its domain (filter out its brand name, max_rank 20) to see what it wins.
5. Drop duplicates, off-topic and brand-only terms, and terms whose intent the Site cannot serve.
6. Rank by practical opportunity: fit with the business and a real page, clear intent, a difficulty the Site can win, useful volume or CPC. Volume alone never decides.
7. For the few terms whose intent is unclear, get_serp_results (depth 10) and say what kind of page ranks.
8. Answer: the theme to win first and why; a table of keyword, intent, volume, KD, CPC and the page to make or improve; the rest in a second table; caveats. Mark unknown numbers as unknown.
9. Offer to save the chosen keywords with save_keywords (tags like topic:<topic>, intent:<intent>, page:<slug>). Save only after a yes.`,
  },
  {
    name: "keyword-clustering",
    title: "Group keywords into pages",
    description: "Group keywords by search intent and map each group to one existing or new page, flagging cannibalisation only with evidence.",
    argument: { name: "tag", description: "A saved keyword tag to cluster, if the person named one." },
    tools: [
      "list_saved_keywords", "research_keywords", "get_ranked_keywords", "get_search_console_performance", "get_serp_results",
      "tagSavedKeywords", "saveKeyPages", "get_site_context",
    ],
    body: `Aim: a page map. One cluster is one page; keywords share a page when Google shows the same results for them, not because the words look alike.

1. Gather the keywords: list_saved_keywords (by tag {tag} if given), or research_keywords from a seed, or get_ranked_keywords from a domain. With Search Console connected, get_search_console_performance with dimensions query and page shows which page already earns each query.
2. Remove duplicates and terms for another product or audience.
3. Group by intent and page type (guide, comparison, product, tool, local). A different intent or buying stage splits a group.
4. For borderline pairs, compare get_serp_results for both (depth 10): heavy overlap in the ranking URLs means one page.
5. Give each cluster an existing URL (from the key pages in the Site memory), a new page, or "not worth it now".
6. Call cannibalisation only with evidence: one query sending impressions to two or more of the Site's pages in Search Console.
7. With fewer than 10 usable keywords, give a simple list instead of clusters.
8. Answer: how many pages to create and to update; a table of cluster, main keyword, intent, target page and priority; a short brief per cluster (the searcher's problem, sections, internal links).
9. Ask before tagging (run_writavo_action, operation_id tagSavedKeywords) or saving key pages (operation_id saveKeyPages).`,
  },
  {
    name: "competitor-analysis",
    title: "Analyse a competitor",
    description: "Study one competitor's organic footprint: winning themes, top pages, links, and the weak spots this Site can take.",
    argument: { name: "domain", description: "The competitor's domain." },
    tools: [
      "get_domain_overview", "get_ranked_keywords", "get_domain_top_pages", "get_backlinks_overview", "get_referring_domains",
      "get_serp_results", "find_serp_competitors", "get_search_console_performance", "update_site_context", "brand_lookup",
    ],
    body: `Aim: what to learn from {domain}, where it is weak, and which pages and keywords this Site should go after.

1. Is it already a saved competitor in the Site memory, with notes? If not, add it with update_site_context at the end.
2. get_domain_overview for the competitor, and for this Site to compare (with Search Console connected, use get_search_console_performance as this Site's real baseline instead of an estimate).
3. get_ranked_keywords for the competitor: positions up to 20, a minimum volume, its brand name excluded. Group what it ranks for into themes (product, alternatives and comparisons, tools, guides, local).
4. get_domain_top_pages: which pages carry its traffic, and what kind of page each is.
5. If it is unclear the two really compete in search, find_serp_competitors on a few shared terms.
6. Links, when authority may explain its rankings: get_backlinks_overview, then get_referring_domains for the sites that link to it. If backlink data is switched off, say so and continue without it.
7. get_serp_results on two or three key shared terms: who wins, with what kind of page.
8. Optional: brand_lookup to compare its presence in AI answers with this Site's.
9. Answer: its strongest themes and pages; its weak spots (thin pages, outdated content, terms it ranks 5 to 20 for); the five pages this Site should make or improve, with the keyword for each; links worth pursuing.`,
  },
  {
    name: "link-prospecting",
    title: "Find link prospects",
    description: "Find sites likely to link to this Site: who links to competitors and not here, and the pages that attract links.",
    argument: { name: "competitors", description: "Competitor domains to mine, comma separated, if the person named them." },
    tools: [
      "get_backlinks_overview", "get_referring_domains", "get_backlinks_profile", "getBacklinkTopPages", "getOwnBacklinkProfile",
      "get_domain_top_pages", "get_site_context",
    ],
    body: `Aim: a short list of real prospects with a reason each would link, not a list of every domain on the web.

1. The competitors to mine: {competitors}, or the saved competitors in the Site memory.
2. This Site's own links first: read_writavo_action with operation_id getOwnBacklinkProfile (free, stored) to know who already links here.
3. For each competitor: get_referring_domains (hide spam), and run_writavo_action with operation_id getBacklinkTopPages to see which of its pages attract links (guides, tools, statistics, templates).
4. Prospects: domains that link to two or more competitors and not to this Site. Read a sample with get_backlinks_profile (filter domain_from) to see the anchor and the linking page.
5. Drop spammy domains, link lists and directories with no audience.
6. For each prospect say why it would link: the page of this Site that deserves it, or the page this Site should make first (often the same kind as the competitor's most linked page).
7. Answer: a table of prospect, links to which competitors, the page that would earn it, and the angle. The person reaches out themselves; Writavo does not send outreach.
Backlink data needs Writavo's paid backlink switch: if a tool answers FEATURE_UNAVAILABLE, say so and use the free stored profile only.`,
  },
  {
    name: "seo-audit",
    title: "Audit the Site",
    description: "Crawl the Site for technical SEO issues, read the results, and turn them into a short fix list in order of impact.",
    argument: { name: "max_pages", description: "How many pages to crawl, if the person said." },
    tools: [
      "list_site_audits", "run_site_audit", "get_audit_status", "get_audit_issues", "get_audit_pages", "getAuditLighthouse",
      "compareSiteAudits", "inspect_urls", "save_report",
    ],
    body: `Aim: the handful of fixes that matter, in order, each with the pages it affects. Not a list of 200 warnings.

1. list_site_audits: is one running, or a recent one finished? Reuse an audit from the last week unless the person changed the site since.
2. Otherwise run_site_audit ({max_pages} pages, or Writavo's default, up to the plan's pages per audit). lighthouse: true adds page speed on a sample (included once per check interval; a person approves it): offer it, do not assume it.
3. get_audit_status until it is done; it can take several minutes. Tell the person you are waiting, and check back rather than polling in a tight loop.
4. get_audit_issues (grouped): start with critical, then warnings that touch many pages or the key pages from the Site memory.
5. For each issue that matters, get_audit_issues with its issue_type, and get_audit_pages to see the affected pages (thin pages, slow pages, missing alt text).
6. When the Site was audited before, run_writavo_action with operation_id compareSiteAudits: what is new, what was fixed.
7. For pages that should rank but may not be indexed, inspect_urls (Search Console connected, up to 10).
8. With Lighthouse, read_writavo_action with operation_id getAuditLighthouse for the slowest pages and the metric that fails.
9. Answer: a numbered fix list (issue, why it matters, how to fix, how many pages, example URLs), then what can wait. Offer a shareable report with save_report.`,
  },
  {
    name: "local-seo",
    title: "Check local visibility",
    description: "See where a business shows on Google Maps across its area, how its profile and reviews compare, and what to fix.",
    argument: { name: "business", description: "The business name and town, if the person named them." },
    tools: [
      "search_local_businesses", "get_business_profile", "get_business_reviews", "get_business_updates", "get_local_serp_results",
      "list_business_categories", "createLocalRankTracker", "run_local_rank_grid", "get_local_rank_tracker", "get_local_rank_grid_results",
    ],
    body: `Aim: where the business wins and loses on Google Maps, and the profile fixes that would move it.

Local SEO is not part of any plan yet: if a tool answers NOT_ENTITLED, tell the person it is not available on their plan and stop.

1. Find the business ({business}): search_local_businesses near its town (or get_business_profile with its name and town). Confirm with the person that you found the right listing and its storefront coordinates; keep its cid or place_id.
2. get_business_profile: categories, hours, rating, review count, photos, website, claimed or not.
3. Competitors in the area: get_local_serp_results for its two or three main search terms at the storefront. Read the profiles of the top three the same way.
4. Reviews: get_business_reviews for the business and the leader (newest first). If it answers processing, call again with the task after a minute. Compare rating, volume, recency and owner replies.
5. Posts: get_business_updates (are they posting at all).
6. Rank across the area: a grid shows how far the visibility reaches. Set one up with run_writavo_action, operation_id createLocalRankTracker (3 by 3 points, 1 to 5 keywords), then run_local_rank_grid. The grid is checked once per check interval; a check now is that check and a person approves it. Read get_local_rank_tracker for progress and get_local_rank_grid_results per keyword.
7. Answer: where it ranks well and where it drops off; how its profile and reviews compare with the leaders; the five most useful fixes (categories, missing profile fields, review requests and replies, posts, local pages on the site).`,
  },
  {
    name: "ai-visibility-audit",
    title: "Audit visibility in AI answers",
    description: "Measure how often AI assistants name and cite the brand for the questions buyers ask, against competitors, and what would change it.",
    argument: { name: "topic", description: "The product area to focus on, if the person named one." },
    tools: [
      "get_ai_visibility_tracker", "save_ai_visibility_tracker", "generate_ai_visibility_prompts", "research_ai_visibility_prompts",
      "estimate_ai_visibility_cost", "run_ai_visibility_check", "get_ai_visibility_run", "get_ai_visibility_results",
      "get_ai_visibility_sources", "get_ai_visibility_trend", "get_ai_visibility_answer", "brand_lookup",
    ],
    body: `Aim: where the brand shows up in AI answers, where competitors show and it does not, and which pages AI assistants trust.

1. get_ai_visibility_tracker: engines, market, prompts, competitors and recent runs. With recent results, go to step 5.
2. No prompts yet: prompts are neutral questions a buyer asks (not the brand's name). Propose 10 to 20 across two or three topics ({topic}), using generate_ai_visibility_prompts or research_ai_visibility_prompts (real questions people ask) for ideas. Show them, then save with save_ai_visibility_tracker after a yes.
3. estimate_ai_visibility_cost: tell the person how many answers one check collects. Tracked prompts count against the plan's AI prompts; checks are included, once per check interval.
4. run_ai_visibility_check (the interval's included check; a person approves it), then get_ai_visibility_run until it completes; it takes minutes.
5. get_ai_visibility_results: mention rate, citation rate and position per engine; with competitor_gap: true, the prompts where competitors are named and the brand is not.
6. get_ai_visibility_sources (group_by domain): which sites the answers cite. Owned pages cited are assets; competitor and third-party pages cited for gap prompts are the targets.
7. Read two or three answers in full with get_ai_visibility_answer for the biggest gaps, to see why a competitor is named.
8. Trend claims only from get_ai_visibility_trend, and only when it says the runs are comparable.
9. Optional: brand_lookup for the brand and two competitors (share of voice across AI search).
10. Answer: the headline rates; the gap prompts; the cited sources to win (update an owned page, earn a mention on a cited third-party page); a schedule recommendation (set_ai_visibility_schedule asks the person to approve).`,
  },
  {
    name: "ai-prompt-research",
    title: "Research the questions people ask AI",
    description: "Find the real questions buyers ask AI assistants about a topic, how the answers treat the brand, and which to track.",
    argument: { name: "keyword", description: "The head term to research (not the brand name)." },
    tools: [
      "research_ai_visibility_prompts", "generate_ai_visibility_prompts", "explore_prompt", "get_ai_visibility_tracker",
      "save_ai_visibility_tracker", "suggestAiResearchKeywords",
    ],
    body: `Aim: a shortlist of real questions worth tracking, with what the answers say today.

1. Pick the head term ({keyword}); if none was given, read_writavo_action with operation_id suggestAiResearchKeywords suggests some from the Site's keywords.
2. research_ai_visibility_prompts for the term: real questions (mostly from Google's People also ask), how ChatGPT answers them, the sites it cites, and whether the brand shows.
3. Fill gaps with generate_ai_visibility_prompts (neutral buyer questions for a topic). Drop branded questions: they measure reputation, not discovery.
4. For the two or three most valuable questions, explore_prompt with chat_gpt and one more model and highlight_brand set to the brand: see who is named and cited. API answers can differ from the consumer apps; never mix them into tracked rates.
5. Answer: a table of question, why it matters, whether the brand shows, who is cited instead. Offer to track the best ones (save_ai_visibility_tracker, after a yes), compared with what get_ai_visibility_tracker already tracks.`,
  },
  {
    name: "seo-report",
    title: "Write an SEO report",
    description: "Turn finished research into one self-contained HTML report saved in Writavo, following the Site's template when it has one.",
    argument: { name: "subject", description: "What the report covers, if the person said." },
    tools: ["list_report_templates", "list_reports", "get_report", "save_report", "get_site_context", "shareReport"],
    body: `Aim: one clear page a person can read and send on, built only from data you fetched in this conversation or saved research.

1. list_report_templates: if the Site has a template, follow its sections and tone. list_reports: is there an earlier report on {subject} to update instead (get_report, then save_report with its report_id)?
2. Structure: the answer first (three to five bullet findings with numbers), then the evidence (tables), then the actions in order, then the method and caveats (dates, market, what is estimated and what is first-party).
3. Write the HTML as one document: inline CSS only, no scripts, no external images, readable on a phone, under 80 KB. Tables for data; no dashes as punctuation.
4. save_report with a unique title, a two or three sentence summary, the html, and skill set to the workflow that produced the data.
5. Give the person the app link from the answer. Make a public link (run_writavo_action, operation_id shareReport) only if they ask for one: anyone with it can read the report.`,
  },
];

/** The message an MCP client gets for one workflow. */
export function seoWorkflowPrompt(workflow: SeoWorkflow, args: Record<string, string | undefined>) {
  const value = (args[workflow.argument.name] ?? "").trim();
  const filled = workflow.body.replaceAll(`{${workflow.argument.name}}`, value || `(not given: ask if it matters)`);
  return {
    messages: [
      {
        role: "user" as const,
        content: {
          type: "text" as const,
          text: `Run the ${workflow.name} workflow with Writavo's SEO tools.\n\n${GROUND_RULES}\n\nThe job:\n${filled}`,
        },
      },
    ],
  };
}
