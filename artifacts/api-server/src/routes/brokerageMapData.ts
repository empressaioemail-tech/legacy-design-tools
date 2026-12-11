/**
 * Max-tier map-data consume ??? gate-fronted map-layers assemble + GIS GeoJSON proxy.
 *
 *   POST /api/brokerage/v1/map-data
 *   POST /api/brokerage/v1/map-data/gis-layer
 *   GET  /api/brokerage/v1/map-data/gis-layers
 *   POST /api/brokerage/v1/map-data/composite-layer
 *   GET  /api/brokerage/v1/map-data/composite-layers
 */

import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, brokerageUserProfiles } from "@workspace/db";
import { resolveJurisdiction } from "@workspace/adapters";
import { AdapterRunError } from "@workspace/adapters/types";
import { HostUnavailableError } from "@workspace/adapters/hostBreaker";
import { logger } from "../lib/logger";
import { installIdFromRequest } from "../lib/brokerageInstallId";
import { resolveRequestJurisdictionTenant } from "../lib/gateFrontSeam";
import { resolveInvestorPackageTier } from "../lib/brokerageTierGate";
import { packageTierFromProfile } from "../lib/brokerageUserProfile";
import {
  routeAssembleMapLayers,
  defaultCatchmentBbox,
  type MapLayersAssembleRequest,
} from "../lib/engineSpineMapLayers";
import {
  formatEngineSpineFailure,
  isEngineSpineConfigured,
} from "../lib/engineSpineClient";
import { buildMapReasoningOverlays } from "../lib/brokerageMapReasoningOverlays";
import { buildInvestorVerdict } from "../lib/brokerageInvestorVerdict";
import type { BrokerageSiteContextLayer } from "../lib/brokerageSiteContext";
import {
  entitlementPackageTier,
  resolveEntitlementSnapshot,
} from "../lib/brokerageEntitlement";
import {
  listGisLayerEndpoints,
  queryGisLayerGeoJson,
  normalizeGisLayerBbox,
  type GisProxyLayerKey,
} from "../lib/brokerageGisLayers";
import {
  gisFixtureRequested,
  loadGisLayerFixture,
} from "../lib/brokerageGisLayerFixtures";
import {
  listCompositeLayerEndpoints,
  queryCompositeLayer,
} from "../lib/brokerageGisCompositeLayers";
import {
  federalGisLayerFixtureGeoJson,
  isFederalGisProxyLayer,
} from "../lib/brokerageGisFederalLayers";
import {
  RENT_AREA_LAYER_KEY,
  isRentAreaLayer,
  listRentAreaLayerEndpoints,
  queryRentAreaLayerGeoJson,
  rentAreaLayerFixtureResult,
} from "../lib/brokerageGisRentAreaLayers";
import { isBrokerageServiceCaller } from "../middlewares/brokerageServiceAuth";
import { isBrowserProxyCaller } from "../middlewares/browserProxyEndUser";
import { grantsOwnerCoGatedFields } from "../lib/peEntitlement";
import { gateOwnerCoGatedFields } from "../lib/ownerCoGatedMapFields";
import { isValidParcelNodeId, resolveOwnerFactCaller } from "./brokerageNodeFacets";

function mapDataMaxInstallOverride(
  installId: string | null,
): "max" | null {
  const raw = process.env.BROKERAGE_MAP_DATA_MAX_INSTALL_IDS?.trim();
  if (!raw || !installId) return null;
  const allowed = new Set(
    raw
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );
  return allowed.has(installId) ? "max" : null;
}

async function resolveMapDataPackageTier(
  req: Request,
  installId: string | null,
): Promise<{
  packageTier: ReturnType<typeof resolveInvestorPackageTier>;
  profileRow: typeof brokerageUserProfiles.$inferSelect | null;
}> {
  if (isBrokerageServiceCaller(req)) {
    return { packageTier: "max", profileRow: null };
  }

  const subjectId = req.session?.requestor?.id ?? null;
  let profileRow: typeof brokerageUserProfiles.$inferSelect | null = null;
  if (subjectId) {
    const rows = await db
      .select()
      .from(brokerageUserProfiles)
      .where(eq(brokerageUserProfiles.ownerUserId, subjectId))
      .limit(1);
    profileRow = rows[0] ?? null;
  }

  const entitlementSnapshot = await resolveEntitlementSnapshot(req);
  const entitlementTier = entitlementSnapshot
    ? entitlementPackageTier(entitlementSnapshot)
    : null;

  const packageTier = resolveInvestorPackageTier({
    brokerageAuthTier: req.brokerageAuth?.tier ?? null,
    profileTier: packageTierFromProfile(profileRow),
    entitlementTier,
    tier: mapDataMaxInstallOverride(installId),
  });

  return { packageTier, profileRow };
}

/**
 * Owner co-gate for every map-data response body (see
 * lib/ownerCoGatedMapFields.ts). The Max package gate above decides whether
 * the caller gets map data at all; it says NOTHING about owner fields — the
 * hauska-map same-origin proxy resolves to Max for anonymous browsers. Owner
 * name / mailing / exemptions / CAD dollar values leave only when the
 * owner-fact gate grants: Studio|Team for every parcel, or an active
 * Property Unlock for that one parcel. Default deny, key omitted.
 */
async function gateMapDataOwnerFields<T>(
  req: Request,
  body: T,
  contextParcelNodeId?: string | null,
): Promise<T> {
  const caller = await resolveOwnerFactCaller(req);
  return gateOwnerCoGatedFields(body, {
    caller,
    grant: grantsOwnerCoGatedFields,
    contextParcelNodeId,
  });
}

export const brokerageMapDataRouter: IRouter = Router();

const MAP_DATA_BODY = z
  .object({
    latitude: z.number().finite(),
    longitude: z.number().finite(),
    address: z.string().nullable().optional(),
    parcelKey: z.string().min(1).optional(),
    jurisdictionCity: z.string().nullable().optional(),
    jurisdictionState: z.string().nullable().optional(),
    layers: z
      .array(
        z.enum([
          "parcel-polygon",
          "flood-zone",
          "floodway",
          "dem",
          "topography",
          "opportunity-zone-tract",
          "zoning",
        ]),
      )
      .optional(),
    forceRefresh: z.boolean().optional(),
    /** Optional brief layers for reasoning overlay projection. */
    contextLayers: z.array(z.record(z.unknown())).optional(),
  })
  .strict();

const GIS_BBOX_BODY = z
  .object({
    westLng: z.number().finite(),
    southLat: z.number().finite(),
    eastLng: z.number().finite(),
    northLat: z.number().finite(),
  })
  .strict();

const GIS_BBOX_CARDINAL_BODY = z
  .object({
    west: z.number().finite(),
    south: z.number().finite(),
    east: z.number().finite(),
    north: z.number().finite(),
  })
  .strict();

const GIS_BBOX_ESRI_BODY = z
  .object({
    xmin: z.number().finite(),
    ymin: z.number().finite(),
    xmax: z.number().finite(),
    ymax: z.number().finite(),
  })
  .strict();

const GIS_LAYER_KEYS = [
  "fema",
  "parcels",
  "ssurgo-soils",
  "groundwater",
  "mud-pid",
  "edwards-aquifer",
  "texas-rrc",
  RENT_AREA_LAYER_KEY,
] as const;

const GIS_LAYER_BODY = z
  .object({
    layer: z.enum(GIS_LAYER_KEYS),
    latitude: z.number().finite().optional(),
    longitude: z.number().finite().optional(),
    fixture: z.boolean().optional(),
    forceRefresh: z.boolean().optional(),
    bbox: z
      .union([GIS_BBOX_BODY, GIS_BBOX_CARDINAL_BODY, GIS_BBOX_ESRI_BODY])
      .optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    if (body.bbox) return;
    if (isFederalGisProxyLayer(body.layer) || isRentAreaLayer(body.layer)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "bbox is required for federal / rent-area GIS layer viewport queries",
        path: ["bbox"],
      });
      return;
    }
    if (body.latitude == null || body.longitude == null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "Provide bbox for viewport query or latitude+longitude for pin-intersect",
        path: ["bbox"],
      });
    }
  });

const COMPOSITE_LAYER_BODY = z
  .object({
    layer: z.enum([
      "buildable-envelope",
      "constraint-density",
      "oz-deal-crossfilter",
      "motivated-seller",
    ]),
    fixture: z.boolean().optional(),
    bbox: z.union([GIS_BBOX_BODY, GIS_BBOX_CARDINAL_BODY, GIS_BBOX_ESRI_BODY]),
  })
  .strict();

function reqLog(req: Request): typeof logger {
  return (req as unknown as { log?: typeof logger }).log ?? logger;
}

/**
 * The map-data reads the browser proxy serves below Max: the `fema` flood map
 * layer (public federal polygons, no gated fields) and the `parcels`
 * gis-layer, which the Property Explorer fact-sheet resolver uses for every
 * visitor to draw the parcel's own ring. Parcel boundaries are public record
 * (the same polygons ship to every visitor in the parcels PMTiles), and every
 * owner co-gated property on them (owner, mailing, exemptions, CAD values)
 * is removed per caller by gateMapDataOwnerFields. Until the proxy carried
 * the real end user, anonymous visitors reached this as Max; this keeps the
 * geometry they already had. Every other layer, the
 * composites and the assemble stay Max-only. Scoped to proxy callers only, so
 * no direct-API caller's access changes.
 */
export const BROWSER_PROXY_PUBLIC_GIS_LAYERS: ReadonlySet<string> = new Set([
  "parcels",
  // The FEMA flood map layer: the published plan copy says Free covers the map.
  // Public federal flood-zone polygons carry no owner or CAD fields.
  "fema",
]);

function browserProxyPublicGisLayer(req: Request, layer: string): boolean {
  return isBrowserProxyCaller(req) && BROWSER_PROXY_PUBLIC_GIS_LAYERS.has(layer);
}

function sendTierRequired(
  res: Response,
  packageTier: ReturnType<typeof resolveInvestorPackageTier>,
) {
  res.status(403).json({
    error: "tier_required",
    message: "Max tier subscription required for site map data.",
    packageTier,
  });
}

brokerageMapDataRouter.get("/gis-layers", async (req: Request, res: Response) => {
  const installId = installIdFromRequest(req);
  const { packageTier } = await resolveMapDataPackageTier(req, installId);
  if (packageTier !== "max") {
    sendTierRequired(res, packageTier);
    return;
  }

  res.json({
    layers: [
      ...listGisLayerEndpoints().map((layer) => ({
        layer: layer.layer,
        serviceUrl: layer.serviceUrl,
        provider: layer.provider,
        adapterKey: layer.adapterKey,
        ...(layer.degraded ? { degraded: true } : {}),
        ...(layer.degradedReason
          ? { degradedReason: layer.degradedReason }
          : {}),
      })),
      ...listRentAreaLayerEndpoints().map((layer) => ({
        layer: layer.layer,
        serviceUrl: layer.serviceUrl,
        provider: layer.provider,
        adapterKey: layer.adapterKey,
        description: layer.description,
      })),
    ],
    packageTier,
  });
});

brokerageMapDataRouter.get("/composite-layers", async (req: Request, res: Response) => {
  const installId = installIdFromRequest(req);
  const { packageTier } = await resolveMapDataPackageTier(req, installId);
  if (packageTier !== "max") {
    sendTierRequired(res, packageTier);
    return;
  }

  res.json({
    layers: listCompositeLayerEndpoints(),
    packageTier,
  });
});

brokerageMapDataRouter.post(
  "/composite-layer",
  async (req: Request, res: Response) => {
    const parsed = COMPOSITE_LAYER_BODY.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "invalid_request",
        details: parsed.error.flatten(),
      });
      return;
    }

    const installId = installIdFromRequest(req);
    const { packageTier } = await resolveMapDataPackageTier(req, installId);
    if (packageTier !== "max") {
      sendTierRequired(res, packageTier);
      return;
    }

    const bbox = normalizeGisLayerBbox(parsed.data.bbox);
    const useFixture =
      gisFixtureRequested(req, parsed.data) || parsed.data.fixture === true;

    const envelope = await queryCompositeLayer({
      layer: parsed.data.layer,
      bbox,
      fixture: useFixture,
    });

    res.json(
      await gateMapDataOwnerFields(req, {
        ...envelope,
        packageTier,
      }),
    );
  },
);

brokerageMapDataRouter.post("/gis-layer", async (req: Request, res: Response) => {
  const parsed = GIS_LAYER_BODY.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_request", details: parsed.error.flatten() });
    return;
  }

  const log = reqLog(req);
  const installId = installIdFromRequest(req);
  const { packageTier } = await resolveMapDataPackageTier(req, installId);
  if (
    packageTier !== "max" &&
    !browserProxyPublicGisLayer(req, parsed.data.layer)
  ) {
    sendTierRequired(res, packageTier);
    return;
  }

  try {
    if (gisFixtureRequested(req, parsed.data)) {
      if (isFederalGisProxyLayer(parsed.data.layer)) {
        const bbox = parsed.data.bbox
          ? normalizeGisLayerBbox(parsed.data.bbox)
          : {
              westLng: -97.32,
              southLat: 30.1,
              eastLng: -97.3,
              northLat: 30.12,
            };
        const geojson = federalGisLayerFixtureGeoJson(parsed.data.layer, bbox);
        const meta = listGisLayerEndpoints().find(
          (l) => l.layer === parsed.data.layer,
        );
        res.json(await gateMapDataOwnerFields(req, {
          layer: parsed.data.layer,
          provider: meta?.provider ?? parsed.data.layer,
          adapterKey: meta?.adapterKey ?? parsed.data.layer,
          serviceUrl: meta?.serviceUrl ?? "",
          featureCount: geojson.features.length,
          queryMode: "bbox",
          truncated: false,
          geojson,
          packageTier,
          fixture: true,
        }));
        return;
      }

      if (isRentAreaLayer(parsed.data.layer)) {
        const bbox = parsed.data.bbox
          ? normalizeGisLayerBbox(parsed.data.bbox)
          : {
              westLng: -97.85,
              southLat: 30.2,
              eastLng: -97.6,
              northLat: 30.4,
            };
        const result = rentAreaLayerFixtureResult(bbox);
        res.json(await gateMapDataOwnerFields(req, {
          layer: result.layer,
          provider: result.provider,
          adapterKey: result.adapterKey,
          serviceUrl: result.serviceUrl,
          featureCount: result.featureCount,
          queryMode: result.queryMode,
          truncated: result.truncated ?? false,
          geojson: result.geojson,
          provenance: result.provenance,
          disclosure: result.disclosure,
          operatorDataPullRequired: result.operatorDataPullRequired,
          packageTier,
          fixture: true,
        }));
        return;
      }

      const fixture = loadGisLayerFixture(parsed.data.layer as GisProxyLayerKey);
      if (!fixture) {
        res.status(503).json({
          error: "fixture_unavailable",
          message:
            "GIS fixture file missing. Run artifacts/api-server/src/captureBrokerageGisFixtureCli.ts when Cotality Spatial Tile quota allows.",
          layer: parsed.data.layer,
        });
        return;
      }
      res.json(
        await gateMapDataOwnerFields(req, {
          ...fixture.result,
          packageTier,
          fixture: true,
          fixtureMeta: fixture.manifest,
        }),
      );
      return;
    }

    if (isRentAreaLayer(parsed.data.layer)) {
      const bbox = parsed.data.bbox
        ? normalizeGisLayerBbox(parsed.data.bbox)
        : undefined;
      const result = await queryRentAreaLayerGeoJson({ bbox });
      res.json(await gateMapDataOwnerFields(req, {
        layer: result.layer,
        provider: result.provider,
        adapterKey: result.adapterKey,
        serviceUrl: result.serviceUrl,
        featureCount: result.featureCount,
        queryMode: result.queryMode,
        truncated: result.truncated ?? false,
        geojson: result.geojson,
        // Mandatory honesty: disclosure + provenance on the payload,
        // mirrored per-feature inside geojson.features[].properties.
        provenance: result.provenance,
        disclosure: result.disclosure,
        operatorDataPullRequired: result.operatorDataPullRequired,
        packageTier,
      }));
      return;
    }

    const refreshQuery = req.query.refresh;
    const forceRefresh =
      parsed.data.forceRefresh === true ||
      refreshQuery === "1" ||
      refreshQuery === "true";

    const result = await queryGisLayerGeoJson({
      layer: parsed.data.layer as GisProxyLayerKey,
      latitude: parsed.data.latitude,
      longitude: parsed.data.longitude,
      bbox: parsed.data.bbox,
      forceRefresh,
    });
    res.json(await gateMapDataOwnerFields(req, {
      layer: result.layer,
      provider: result.provider,
      adapterKey: result.adapterKey,
      serviceUrl: result.serviceUrl,
      featureCount: result.featureCount,
      queryMode: result.queryMode,
      truncated: result.truncated ?? false,
      geojson: result.geojson,
      packageTier,
      // County-GIS-served parcels are informational, not survey grade —
      // surface the provider's honesty fields when present.
      ...(result.notSurveyGrade ? { notSurveyGrade: true } : {}),
      ...(result.disclaimer ? { disclaimer: result.disclaimer } : {}),
      // Declared degradation (additive): the county host was down/skipped and
      // our self-hosted parcel store answered; `provider` names the store.
      ...(result.degraded
        ? {
            degraded: true,
            degradedReason: result.degradedReason,
            degradedDetail: result.degradedDetail,
          }
        : {}),
    }));
  } catch (err) {
    if (err instanceof HostUnavailableError) {
      // Fail fast and SAY WHY: the host timed out / refused / is being
      // skipped by its breaker. 503, not a proxy-timeout hang.
      res.status(503).json({
        error: "upstream_unavailable",
        message: err.message,
        layer: parsed.data.layer,
        degraded: true,
        degradedReason: "COUNTY_HOST_UNAVAILABLE",
        degradedDetail: { host: err.host, hostReason: err.reason, fallback: null },
      });
      return;
    }
    if (err instanceof AdapterRunError) {
      const status = err.code === "no-coverage" ? 404 : 502;
      res.status(status).json({
        error: err.code,
        message: err.message,
        layer: parsed.data.layer,
      });
      return;
    }
    log.warn({ err }, "brokerage map-data: gis-layer proxy failed");
    res.status(502).json({
      error: "gis_layer_proxy_failed",
      message: String((err as Error).message || err),
    });
  }
});

brokerageMapDataRouter.post("/", async (req: Request, res: Response) => {
  const parsed = MAP_DATA_BODY.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_request", details: parsed.error.flatten() });
    return;
  }

  const log = reqLog(req);
  const installId = installIdFromRequest(req);
  const { packageTier } = await resolveMapDataPackageTier(req, installId);

  if (packageTier !== "max") {
    sendTierRequired(res, packageTier);
    return;
  }

  if (!isEngineSpineConfigured()) {
    res.status(503).json({
      error: "map_layers_unavailable",
      message: "ENGINE_API_URL is not configured for map-layers assemble.",
    });
    return;
  }

  const jurisdiction = resolveJurisdiction({
    jurisdictionCity: parsed.data.jurisdictionCity ?? null,
    jurisdictionState: parsed.data.jurisdictionState ?? null,
    address: parsed.data.address ?? null,
  });

  const assembleBody: MapLayersAssembleRequest = {
    parcel: {
      latitude: parsed.data.latitude,
      longitude: parsed.data.longitude,
      address: parsed.data.address ?? null,
      parcelKey: parsed.data.parcelKey,
    },
    jurisdiction,
    layers: parsed.data.layers,
    forceRefresh: parsed.data.forceRefresh,
    bbox: defaultCatchmentBbox(parsed.data.latitude, parsed.data.longitude),
  };

  try {
    const { payload, honesty } = await routeAssembleMapLayers(
      assembleBody,
      {
        jurisdictionTenant: resolveRequestJurisdictionTenant(req),
        subjectId: req.session?.requestor?.id ?? undefined,
        accessTier: "public-paid",
      },
      req,
    );

    const contextLayers = (parsed.data.contextLayers ?? []) as unknown as BrokerageSiteContextLayer[];
    const verdict =
      contextLayers.length > 0
        ? buildInvestorVerdict({
            layers: contextLayers,
            corpusStatus: "unknown",
            finishedAt: new Date().toISOString(),
          })
        : null;

    const reasoningOverlays = buildMapReasoningOverlays({
      assemble: payload,
      verdict,
      mudPidLine: verdict?.mudPidLine ?? null,
    });

    const contextParcelNodeId =
      parsed.data.parcelKey && isValidParcelNodeId(parsed.data.parcelKey)
        ? parsed.data.parcelKey
        : null;
    const gated = await gateMapDataOwnerFields(
      req,
      { mapData: payload, reasoningOverlays },
      contextParcelNodeId,
    );
    res.json({
      mapData: gated.mapData,
      reasoningOverlays: gated.reasoningOverlays,
      honesty,
      packageTier,
    });
  } catch (err) {
    const failure = formatEngineSpineFailure(err);
    log.warn({ err, failure }, "brokerage map-data: spine assemble failed");
    res.status(502).json({
      error: "map_layers_assemble_failed",
      ...failure,
    });
  }
});
