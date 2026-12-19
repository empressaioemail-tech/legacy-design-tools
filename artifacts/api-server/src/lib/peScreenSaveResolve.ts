import { servedVerdictForNodeId } from "./servedLookupGate";
import {
  lookupParcelNodeForScreen,
  searchPlaceByPrefix,
} from "./txgioAddressResolve";
import type { NodeLookup, QueryResolver, ResolveHit } from "./peScreenSave";
import { resolveScreenQuery } from "./peScreenSaveResolveCore";

/** Existing situs resolver. Does not expand street-type abbreviations. */
export function cortexQueryResolver(): QueryResolver {
  return async (query: string): Promise<ResolveHit[]> =>
    resolveScreenQuery(
      query,
      async (input) => {
        const result = await searchPlaceByPrefix(input);
        return result.hits;
      },
      async (parcelNodeId) => {
        // Served-county gate (owner ruling 2026-12-19): an id in an unserved county is an unresolved
        // row; an unreadable registry throws (the route's 503), never an unresolved claim.
        const verdict = await servedVerdictForNodeId(parcelNodeId);
        if (verdict.kind === "unavailable") throw new Error(`coverage_check_unavailable: ${verdict.reason}`);
        if (verdict.kind === "unserved") return null;
        return lookupParcelNodeForScreen({ parcelNodeId });
      },
    );
}

/** add_to_screen existence check. Same lookup as create_screen node ids. */
export function cortexNodeLookup(): NodeLookup {
  return (parcelNodeId) => lookupParcelNodeForScreen({ parcelNodeId });
}
