import { SMARTSITE_VOICE_LINE } from "./voice.js";
import { VOCABULARY_RESOURCE_URI } from "./vocabulary.js";

/** P-437: catalog points models at the vocabulary resource for full rules. */
export const TOOL_RULES_LINK = VOCABULARY_RESOURCE_URI;

/** The connector's tool catalog. Tools with readiness "blocked" stay in the catalog but are not listed (LISTED_TOOLS). */
export const SMARTSITE_MCP_TOOLS = [
  {
    name: "find_parcel",
    title: "Look up a property",
    description:
      SMARTSITE_VOICE_LINE + " " + "Use when the user names an address, a parcel id, a street, or a radius around a place; returns the property's zoning, land use, flood and setbacks with a map card. " +
      "Find one Texas property (address, parcel id, near, or street). Full rules: " +
      TOOL_RULES_LINK +
      ". Resolve one address or parcel id to candidate properties from county parcel records, for Texas counties on record (the list of counties grows; never assume a fixed list). Exactly one of query, near, or street is required; giving none or more than one is declined with a reason. query: returns hits (up to 10 parcel records, each with parcelNodeId, county and the address) or hits: [] with a missClass. When nothing binds to a parcel but the address itself is known, `located` lists address points (latitude, longitude, county; no parcel id) and missClass is located-unbound; a located row is not a property record and must never be passed to get_smart_site or add_to_screen. A query mode address that resolves to a state outside coverage (e.g. Phoenix, AZ) comes back as hits: [] with missClass out_of_coverage, plus missClassDisplayText and an agentGuidance sentence naming what is covered today. This is different from a no-hit: Smart Site has not covered that place yet, rather than looked and found nothing. near {query, radiusFt, cap?}: every parcel within radiusFt feet of query (an address or a parcel id as centre). street {query, cap?, countyFips?}: every parcel on a bare street name (\"everyone on Pine St\"), city/ZIP/countyFips required to bound it. Both near and street return cap, received and truncated on success; truncated true means more parcels matched than cap allowed, the set is not complete, and the caller should narrow the radius or street, or raise cap. An invalid or too-large radius, too many candidates to bound, a street with no locality, or a street query that is actually a house-numbered address comes back as a declined result (status refused) with a reason (radius_invalid, radius_exceeds_max, radius_unbounded, bare_street_unbounded, bare_street_not_a_street) and a reasonDisplayText — a plain declined answer, not an error. Use query for a single lookup or to disambiguate one ambiguous row of a list, then call get_smart_site on the chosen id. For two or more addresses, or a list the user wants to keep, use create_screen instead (10¢ per parcel). An empty in-coverage result (no-hit) means no match on file, not that the parcel does not exist; an out-of-coverage result means the same about the PLACE, not the parcel.",
    readiness: "live" as const,
  },
  {
    name: "find_parcels",
    title: "Search parcels by criteria",
    description:
      "PLURAL. Use when the user describes what they want across one county (for example 2+ acres outside the floodplain in Bastrop County). Ask a question ACROSS parcels in one county: \"Bastrop County, two acres or more, outside the floodplain\". Requires countyFips (one of 48021 Bastrop, 48055 Caldwell, 48209 Hays, 48309 McLennan, 48453 Travis, 48491 Williamson) plus a non-empty filters array; a request with no county, or one whose text reads as a single street address, is declined and routed to find_parcel. This is NOT the tool for looking up an address, a bare street, or a radius; that is find_parcel, singular. Filters are {rail, op, value}, where rail names the field to filter on (the parameter keeps that name): acreage, landUse, cityLimits, etj, zoningDistrict, flood, specialDistrict, marketValue, landValue, improvementValue, yearBuilt. ops: gte/lte/eq on a numeric field, eq/in on a category field, absent (matches ONLY a positive verified absence, never a value that was not read), is_true/is_false on flood's SFHA flag. THE RESULT IS THREE SETS AND ALL THREE ARE ALWAYS PRESENT: matched (the parcels, capped, with truncated true when more matched than cap allowed), excluded (parcels that definitively failed a filter, broken down byRail), and notEvaluated (parcels whose qualification turns on a field not read for them, broken down byRail). A parcel that fails a measured filter is EXCLUDED even when another field was not read, because it fails whatever that field turns out to be. Never report matched alone: notEvaluated is where the caller's own checking is still owed. byRail counts parcels per field and a parcel missing two fields counts under both, so byRail sums exceed the set count by design. unmeasuredPctByRail carries each filtered field's share of the county where it was not read. projection.builtAt is when the cache was built, projection.stale says whether it is past its budget, and neither is the time of this call. A filter on a field not read for too much of the county comes back declined (status refused), reason constraint_rail_unmeasured, with the percentage; other declined reasons are constraint_bound_missing, constraint_county_out_of_scope, constraint_single_address, constraint_filters_missing, constraint_rail_unknown, constraint_op_unsupported and constraint_projection_missing. A county whose search index is not built yet is declined with constraint_projection_missing; that means not available yet, not an empty match. A declined result is a plain answer, not an error. Returns no owner data, no listings, no sales, and no ranking: it returns parcels that satisfy stated constraints and says nothing about which is better. Pass the returned parcelNodeId values straight to create_screen as queries to build a list from the result.",
    readiness: "live" as const,
  },
  {
    name: "find_nearest_parcels",
    title: "Neighbours and nearby parcels",
    description:
      SMARTSITE_VOICE_LINE + " " + "Use when the user asks what is next door, around, or comparable to one property; the card shows them as a grid. " +
      "SINGULAR SUBJECT, PLURAL NEIGHBORS. Use this for comparables and neighbours; never search the web for parcels. Give parcelNodeId or query (an address such as 1305 Fayette St, Bastrop). Returns the N closest other parcels in the same county by boundary distance on the county parcel map, each with summary facts (address, acreage, zoning, land use, flood) and distanceFt. Default cap 8, max 50. Requires the same entitlement as get_smart_site on the subject parcel (the property lookup, $1 per property, good for 30 days). Out-of-scope counties are declined with nearest_county_out_of_scope rather than an empty list. A subject with no geometry in the store is declined with nearest_subject_not_in_store. An address that hits more than one parcel is declined with nearest_subject_ambiguous and the hits. Returns no owner data and no dollar values at any caller tier. Pass returned parcelNodeId values to get_smart_site for a deeper read or create_screen to build a list.",
    readiness: "live" as const,
  },
  {
    name: "get_smart_site",
    title: "Property details by parcel id",
    description:
      SMARTSITE_VOICE_LINE + " " + "Use for parcel ids you already have, including comparing several at once at the full read (depth \"node\"; the card shows them side by side as a grid). " +
      "Read one property's on-record Smart Site facts by parcel id (from find_parcel or a row of a list). Any property in Texas counties on record; it does not need to be saved or on a list. depth \"stub\" (the default for a list) is the short read: label, parcel id, smartsite.cloud link, and for address, zoning, landUse, flood, drainage and envelope one state each: on record, not on record, unknown, not available yet or not read. depth \"node\" (the default for one id) is the full read of the property, the same facts the web app shows on a property, not a formal report: onRecord (apn, acreage, county, address state, appraisal-roll market, assessed, land and improvement value), structuralFact (living area, year built), the five sections (zoning district and jurisdiction, land use, flood zone, setbacks and buildable area, drainage) each with disposition and citations; the setbacks section carries real setback distances whenever the district's setback table is on record, at every depth, plus cityLimitsFact, utilityServiceFact, overlayDistrictsFact, agValuationFact, schoolDistrictFact, maxImperviousCoverPctFact, buildingFootprintFact (each the same on record / not on record / not available read the web app shows), and a draw block (ring in local feet, named edges, overlays) the panel renders. Never contains permitted-use tables, listings, or sales. Owner of record (name and mailing address, from the county appraisal roll) is part of the paid lookup, so a full read that was charged includes it. The buildable-area outline is included when a setback table is on record; the area figure is not available yet. The full read is the property lookup: $1 per property, charged once per 30 days (no extra 2¢), and reading it again inside the 30 days is free. If the user is out of credit or has no card on file, the answer is a credit notice (status credit_required) with one sentence and the link; relay it as is. A list is capped at 50 at depth stub and 25 at depth node, because a larger batch exceeds what the host delivers to the panel; over the cap is declined with reason parcel_batch_cap. Ids with no record come back in notFound with a reason. bakedAt, asOf and stampedAt are when the record was last updated, not the time of this call, and runId names that update, so the same runId repeats across calls on one property. hop1 and subgraph are not implemented.",
    readiness: "live" as const,
  },
  {
    name: "list_my_properties",
    title: "Watched properties",
    description:
      "Use when the user asks which properties they are watching or have saved. " +
      "List the properties the signed-in user is watching in Smart Site. Input is {}. screenId is not accepted. Returns watched rows only (id, parcel id, label, address, short facts, status, note, updatedAt). A punctuation-only address falls back to the parcel id with the address not on record.",
    readiness: "live" as const,
  },
  {
    name: "run_report",
    title: "X-ray summary",
    description:
      "Use only when the user asks for the X-ray summary of a property already looked up (the text read, not the PDF). " +
      "Read the X-ray summary for a property from its stored record. Returns right away; nothing is prepared in the background. For the X-ray as a file, use export_instrument with kind xray.",
    readiness: "live" as const,
  },
  {
    name: "request_records",
    title: "Request records",
    description:
      "Start a public-records request for a parcel. Not available until Records Request is live on production.",
    readiness: "blocked" as const,
    blockedReason: "P-85 item 4",
  },
  {
    name: "check_request",
    title: "Check a request",
    description:
      "Poll an async report or records job for queued, running, complete, failed, or needs-human.",
    readiness: "blocked" as const,
    blockedReason: "P-85 item 4",
  },
  {
    name: "list_purchased_records",
    title: "List purchased records",
    description:
      "List purchased-courthouse-document jobs for one parcel (parcelNodeId), each with its documents' vision-read state (pending, complete, failed, skipped) and classification state (pending, written, declined, skipped). Never returns full document text — call read_purchased_record with the artifactId from a listed document for that. Part of a paid property lookup; otherwise the answer is a credit notice (status credit_required). An empty jobs array is a genuine result: no records purchase has been made for this parcel by this account, not an error. Not available until Records Request is live on production.",
    readiness: "blocked" as const,
    blockedReason: "P-242",
  },
  {
    name: "read_purchased_record",
    title: "Read a purchased record",
    description:
      "Read one purchased document in full: extracted vision-read text (when the read completed) and classification detail, by parcelNodeId and artifactId (from list_purchased_records). Part of a paid property lookup; otherwise the answer is a credit notice (status credit_required). An artifactId that does not exist, or that belongs to a different parcel or a different account, comes back as the same artifact_not_found answer — existence is never confirmed or denied across an ownership mismatch. Not available until Records Request is live on production.",
    readiness: "blocked" as const,
    blockedReason: "P-242",
  },
  {
    name: "my_account",
    title: "My account and credit",
    description:
      "Use when the user asks how much credit they have left, what they used this month, when the next bill is, or why something was not available. " +
      "Read-only, no inputs. Returns the signed-in account, the credit left, this month's use, the next bill date, whether a card is on file, and the AIs connected, plus the link to add credit or a card. Only the caller's own account is ever read.",
    readiness: "live" as const,
  },
  {
    name: "export_instrument",
    title: "Download a PDF",
    description:
      "Use only when the user asks for a file: the X-ray, Flood and Drainage, Terrain, Feasibility or Site plan PDF. " +
      "Export one property's report as a file. kind is one of xray (X-ray), flood (Flood and Drainage), terrain (Terrain), feasibility (Feasibility) or siteplan (Site plan). Each file is charged at its price when it is made (Feasibility $10, Flood and Drainage $7, Site plan $7, Terrain $5); asking again for the same file shortly after is free, and a file that fails is not charged. If the user is out of credit or has no card on file, the answer is a credit notice (status credit_required). A plan notice names the signed-in account and plan, what is needed, and the link. Flood and Drainage and Feasibility take about a minute to prepare: if the file is still being prepared when the call returns, the result has status in_progress and says it is being prepared; call again with the same parcelNodeId a minute later and the finished file is returned (asking again does not start it over).",
    readiness: "live" as const,
  },
  {
    name: "ask_the_map",
    title: "Ask the map",
    description:
      "Ask a question about one parcel's on-record facts. Takes parcelNodeId and message only. Answers from that jurisdiction's code corpus and the parcel's baked facts, with citations. No map, no listing or sale data, no web, no owner data. Not available until the parcel path is live; returns not_ready today.",
    readiness: "blocked" as const,
    blockedReason:
      "P-91 item 34: parcel chat path unwired (cortex research/chat requires runId | address | areaContext)",
  },
  {
    name: "create_screen",
    title: "Check a list of addresses",
    description:
      "Use when the user pastes or lists two or more addresses to check together and keep (10¢ per parcel). " +
      "Create a named list from pasted addresses and open it as a board. source must be exactly one of pasted or map-selection (map-selection is for the web app's map multi-select handoff). An address that resolves to a property already on the list is reported in degraded.duplicates and not written twice. Resolved rows carry six checks (zoning, land use, flood, drainage, buildable area, address), each on record, not on record or not read. Does not write a watch. Rows that did not resolve keep the original address.",
    readiness: "live" as const,
  },
  {
    name: "add_to_screen",
    title: "Add a property to a list",
    description:
      "Use when the user wants one more property on an existing list. " +
      "Append a parcel id to an existing list. source is exactly one of walk, saved, pasted. Idempotent on the same property. A parcel id with no record is written as not resolved with no Open. Does not write a watch.",
    readiness: "live" as const,
  },
  {
    name: "list_screens",
    title: "My lists",
    description:
      "Use when the user asks for their saved lists or to reopen one. " +
      "Without screenId, returns the caller's lists (id, name, rowCount, updatedAt) and does not open a board. With screenId, returns that list's rows, each resolved row carrying its six checks, and opens the board. To reopen a list, call without screenId first, then call again with the chosen screenId. Deleted lists are omitted. The board reads this list, not list_my_properties.",
    readiness: "live" as const,
  },
  {
    name: "save_property",
    title: "Watch a property",
    description:
      "Use when the user wants to watch, save or bookmark a property, optionally with a status. " +
      "Add a property to the user's watched properties, or update it. status must be exactly one of New, Watching, Chasing, Passed (optional). Sets status and note only. Does not add a row to a list.",
    readiness: "live" as const,
  },
  {
    name: "set_property_status",
    title: "Set a watched property's status",
    description:
      "Use when the user changes the status of a property they already watch. " +
      "Update the status of a watched property. status must be exactly one of New, Watching, Chasing, Passed. The property must already be watched; use save_property with a status otherwise. Does not touch lists.",
    readiness: "live" as const,
  },
] as const;

export type SmartsiteToolName = (typeof SMARTSITE_MCP_TOOLS)[number]["name"];

/**
 * Operator ruling 2026-10-05 (reverses point 3 of _decisions/2026-09-15_record_request_coming_soon_all_surfaces.md):
 * parked tools are not listed. They stay in the catalog with their readiness and reason, but are not
 * registered with the MCP server or published in llms.txt, so neither Claude nor a user sees a tool that
 * cannot answer.
 */
export const LISTED_TOOLS = SMARTSITE_MCP_TOOLS.filter((t) => t.readiness !== "blocked");

export const SERVER_NAME = "Smart Site";
export const SERVER_VERSION = "0.0.1";
export const SERVER_WEBSITE_URL = "https://smartsite.cloud";
/**
 * Connector card icon (MCP Implementation.icons, SDK 1.29). Points at the
 * live Smart Site mark on smartsite.cloud (P-96), never at a copy in this
 * package, so the card follows the product. PNG first: clients MUST support
 * png/jpeg; svg is optional.
 */
export const SERVER_ICONS = [
  {
    src: "https://smartsite.cloud/apple-touch-icon.png",
    mimeType: "image/png",
    sizes: ["180x180"],
  },
  {
    src: "https://smartsite.cloud/icons/icon-512.svg",
    mimeType: "image/svg+xml",
    sizes: ["512x512"],
  },
] as const;
