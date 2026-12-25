import './config/env.js';
import cors from 'cors';
import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { z } from 'zod';
import { handleMcpPostRequest } from './mcp/server.js';
import { getLiveBusStatus } from './services/bus-status.service.js';
import { PlaceNotFoundError } from './services/geocoding.service.js';
import { dispatchSearchIntent } from './services/intent-router.service.js';
import { redisService } from './services/redis.service.js';
import { generateStaticStreetMapSvg } from './services/static-map.service.js';
import { supabaseService } from './services/supabase.service.js';
import { planBestBusesToDestination } from './services/trip-planner.service.js';
import {
  deleteUserHistory,
  getLocalStopSuggestions,
  getReturningRoutesForLocation,
  recordSearchResultForUser
} from './services/user-context.service.js';
import type { EntryContext } from './types/bus.types.js';
import { pollingWorker } from './workers/polling.worker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
const port = Number(process.env.PORT ?? 3000);

app.use(cors());
app.use(express.json({ limit: '1mb' }));

// Lightweight gzip/brotli for JSON API payloads (full stop timelines are 20-80 KB raw and
// compress ~8-10x), built on node:zlib so no extra dependency is needed. Live endpoints
// are also marked no-store so a proxy never serves a stale ETA.
const COMPRESS_MIN_BYTES = 1024;
app.use('/api', (req: Request, res: Response, next) => {
  const originalJson = res.json.bind(res);
  res.json = (body: unknown) => {
    if (!res.getHeader('Cache-Control')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    const payload = Buffer.from(JSON.stringify(body));
    const accept = String(req.headers['accept-encoding'] ?? '');
    if (payload.length < COMPRESS_MIN_BYTES || res.headersSent) {
      return originalJson(body);
    }
    const useBrotli = /\bbr\b/.test(accept);
    if (!useBrotli && !/\bgzip\b/.test(accept)) {
      return originalJson(body);
    }
    const compressed = useBrotli
      ? zlib.brotliCompressSync(payload, {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 }
        })
      : zlib.gzipSync(payload, { level: 6 });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Encoding', useBrotli ? 'br' : 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Content-Length', compressed.length);
    res.end(compressed);
    return res;
  };
  next();
});

function resolveRepoPath(...segments: string[]): string {
  const fromDist = path.resolve(__dirname, '../..', ...segments);
  if (fs.existsSync(fromDist)) {
    return fromDist;
  }
  return path.resolve(process.cwd(), ...segments);
}

// 1. Health check endpoint
app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', service: 'nextBus', timestamp: new Date().toISOString() });
});

// 2. Google Connected Apps domain verification endpoint
app.get('/.well-known/google-connected-apps', (_req: Request, res: Response) => {
  const verificationToken = process.env.GOOGLE_VERIFICATION_TOKEN ?? '';
  res.json({
    service: 'nextBus',
    protocol: 'mcp',
    mcp_endpoint: '/mcp',
    verification_token: verificationToken,
    privacy_policy_url: '/privacy',
    terms_of_service_url: '/terms',
    supported_tools: ['get_live_bus_status', 'find_best_buses_to_destination']
  });
});

// 2a. Google Play Trusted Web Activity (TWA) Digital Asset Links endpoint
app.get('/.well-known/assetlinks.json', (_req: Request, res: Response) => {
  const packageName = process.env.ANDROID_PACKAGE_NAME?.trim() || 'app.nextbus.twa';
  const rawFingerprints = process.env.ANDROID_SHA256_CERT_FINGERPRINTS?.trim() || '';
  const fingerprints = rawFingerprints
    .split(',')
    .map((fp) => fp.trim())
    .filter(Boolean);

  res.type('application/json').json([
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: packageName,
        sha256_cert_fingerprints: fingerprints
      }
    }
  ]);
});

// 2b. Progressive Web App (PWA) Manifest for standalone & TWA installability
app.get('/manifest.webmanifest', (_req: Request, res: Response) => {
  res.type('application/manifest+json').json({
    id: '/',
    name: 'nextBus',
    short_name: 'nextBus',
    description:
      'Bus times, trips with transfers and a live map for Israel. Independent app, not affiliated with any government body.',
    start_url: '/?entry_context=standalone',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#181e24',
    theme_color: '#f3f5f8',
    lang: 'en',
    dir: 'auto',
    icons: [
      { src: '/assets/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/assets/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      {
        src: '/assets/icon.svg',
        sizes: 'any',
        type: 'image/svg+xml',
        purpose: 'any maskable'
      }
    ]
  });
});

// 3. MCP Streamable HTTP endpoint (POST /mcp)
app.post('/mcp', async (req: Request, res: Response) => {
  try {
    await handleMcpPostRequest(req, res);
  } catch (error) {
    console.error('[MCP] Request failed:', error);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal MCP server error' },
        id: null
      });
    }
  }
});

const searchRoutesBodySchema = z.object({
  query: z.string().trim().min(1),
  user_location: z.object({
    lat: z.number().min(-90).max(90),
    lon: z.number().min(-180).max(180)
  }),
  user_id: z.string().trim().max(128).optional(),
  route_id: z.string().trim().optional(),
  direction_id: z.union([z.literal(0), z.literal(1)]).optional(),
  include_nearby_places: z.boolean().optional(),
  ignore_user_location: z.boolean().optional(),
  explicit_origin: z
    .object({
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
      label: z.string().trim().optional(),
      stop_id: z.string().trim().optional()
    })
    .optional(),
  preferred_dest_stop_id: z.string().trim().optional()
});

// 4. Standalone Smart Search & Intent Routing endpoint (lines, disambiguation, A->B transfers)
app.post('/api/search-routes', async (req: Request, res: Response) => {
  try {
    const parsed = searchRoutesBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid search payload', details: parsed.error.flatten() });
      return;
    }

    const {
      query,
      user_location,
      user_id,
      route_id,
      direction_id,
      include_nearby_places,
      ignore_user_location,
      explicit_origin,
      preferred_dest_stop_id
    } = parsed.data;
    const result = await dispatchSearchIntent({
      query,
      userLocation: user_location,
      entryContext: 'standalone',
      routeId: route_id,
      directionId: direction_id,
      includeNearbyPlaces: include_nearby_places ?? false,
      allowColdBootstrap: true,
      ignoreUserLocation: ignore_user_location ?? false,
      explicitOrigin: explicit_origin,
      preferredDestStopId: preferred_dest_stop_id
    });

    if (user_id && !result.requires_confirmation && !result.no_verified_route) {
      await recordSearchResultForUser(user_id, user_location, result).catch(() => undefined);
    }

    res.json({
      ...result,
      ...(user_id ? { user_id } : {})
    });
  } catch (error) {
    if (error instanceof PlaceNotFoundError) {
      res.status(404).json({ error: 'place_not_found', query: error.query });
      return;
    }
    console.error('[REST] /api/search-routes error:', error);
    res.status(500).json({ error: 'Failed to search A-to-B routes' });
  }
});

// 4.1 Returning user routes (~250m) and PostGIS nearby stop lines/termini
app.get('/api/local-suggestions', async (req: Request, res: Response) => {
  try {
    const lat = Number(req.query.lat ?? 32.7895);
    const lon = Number(req.query.lon ?? 34.9640);
    if (Number.isNaN(lat) || Number.isNaN(lon)) {
      res.status(400).json({ error: 'Invalid lat or lon query parameter' });
      return;
    }

    const userId = req.query.user_id ? String(req.query.user_id).trim() : '';
    const radiusRaw = Number(req.query.radius ?? 600);
    const radiusMeters =
      !Number.isNaN(radiusRaw) && radiusRaw > 0 ? Math.min(600, radiusRaw) : 600;

    const [returningRoutes, localLines] = await Promise.all([
      userId ? getReturningRoutesForLocation(userId, lat, lon, 250) : Promise.resolve([]),
      getLocalStopSuggestions(lat, lon, radiusMeters, 8)
    ]);

    // Lines without a live ETA were just registered as active routes: warm their Redis state
    // now instead of waiting up to 15 s for the next worker tick.
    if (localLines.some((l) => l.eta_minutes === undefined)) {
      void pollingWorker.runCycle();
    }

    res.json({
      user_location: { lat, lon },
      returning_routes: returningRoutes,
      local_lines: localLines
    });
  } catch (error) {
    console.error('[REST] /api/local-suggestions error:', error);
    res.status(500).json({ error: 'Failed to load local stop suggestions' });
  }
});

// 4.2 The passenger removes their recent trips from the server
app.delete('/api/history', async (req: Request, res: Response) => {
  const userId = String(req.query.user_id ?? '').trim();
  if (!userId || userId.length > 128) {
    res.status(400).json({ error: 'user_id is required' });
    return;
  }
  try {
    await deleteUserHistory(userId);
    res.status(204).end();
  } catch (error) {
    console.error('[REST] /api/history error:', error);
    res.status(500).json({ error: 'Failed to delete history' });
  }
});

// 4a. REST polling endpoint for Angular widget (15s interval)
// Strictly reads from Redis cache; NEVER calls Open Bus Stride API directly.
app.get('/api/live-status', async (req: Request, res: Response) => {
  try {
    const lat = Number(req.query.lat ?? 32.7895);
    const lon = Number(req.query.lon ?? 34.9640);
    if (Number.isNaN(lat) || Number.isNaN(lon)) {
      res.status(400).json({ error: 'Invalid lat or lon query parameter' });
      return;
    }

    const entryContext: EntryContext =
      req.query.entry_context === 'mcp' ? 'mcp' : 'standalone';
    const userId = req.query.user_id ? String(req.query.user_id).trim() : undefined;

    const destLatRaw = req.query.dest_lat;
    const destLonRaw = req.query.dest_lon;
    if (destLatRaw !== undefined && destLonRaw !== undefined) {
      const destLat = Number(destLatRaw);
      const destLon = Number(destLonRaw);
      if (Number.isNaN(destLat) || Number.isNaN(destLon)) {
        res.status(400).json({ error: 'Invalid dest_lat or dest_lon query parameter' });
        return;
      }

      const routeIdsParam = String(req.query.route_ids ?? '').trim();
      const routeIdsFilter = routeIdsParam
        ? routeIdsParam.split(',').map((id) => id.trim()).filter(Boolean)
        : undefined;
      const destLabel = String(req.query.dest_label ?? 'Destination');
      const preferredDestStopId = req.query.preferred_dest_stop_id
        ? String(req.query.preferred_dest_stop_id).trim()
        : undefined;
      const allowColdBootstrap = req.query.bootstrap === 'true';

      const tripStatus = await planBestBusesToDestination({
        userLocation: { lat, lon },
        destination: {
          lat: destLat,
          lon: destLon,
          place_name: destLabel,
          formatted_address: destLabel,
          source: entryContext === 'mcp' ? 'mcp' : 'cache'
        },
        entryContext,
        routeIdsFilter,
        preferredDestStopId,
        allowColdBootstrap
      });

      if (!tripStatus.cache_hit) {
        void pollingWorker.runCycle();
      }

      if (userId && allowColdBootstrap && !tripStatus.no_verified_route) {
        await recordSearchResultForUser(userId, { lat, lon }, tripStatus).catch(() => undefined);
      }

      res.json({
        ...tripStatus,
        ...(userId ? { user_id: userId } : {})
      });
      return;
    }

    const lineNumber = String(req.query.line_number ?? '49');
    const routeId = req.query.route_id ? String(req.query.route_id) : undefined;
    const dirQuery = req.query.direction_id;
    const preferredDirection: 0 | 1 | undefined =
      dirQuery === '0' ? 0 : dirQuery === '1' ? 1 : undefined;
    const includeNearbyPlaces = req.query.include_nearby_places === 'true';
    const allowColdBootstrap = req.query.bootstrap === 'true';

    const status = await getLiveBusStatus({
      lineNumber,
      userLat: lat,
      userLon: lon,
      preferredDirection,
      includeNearbyPlaces,
      allowColdBootstrap,
      routeId
    });

    if (!status.cache_hit) {
      // Trigger background worker asynchronously without blocking client response
      void pollingWorker.runCycle();
    }

    if (userId && allowColdBootstrap) {
      await recordSearchResultForUser(userId, { lat, lon }, status).catch(() => undefined);
    }

    res.json({
      ...status,
      entry_context: entryContext,
      ...(userId ? { user_id: userId } : {})
    });
  } catch (error) {
    console.error('[REST] /api/live-status error:', error);
    res.status(500).json({ error: 'Failed to retrieve live bus status' });
  }
});

// 4b. Static street map SVG endpoint for Lite Mode (real street tiles + route path)
app.get('/api/static-map', async (req: Request, res: Response) => {
  try {
    const minLat = Number(req.query.minLat ?? 32.76);
    const maxLat = Number(req.query.maxLat ?? 32.796);
    const minLon = Number(req.query.minLon ?? 34.95);
    const maxLon = Number(req.query.maxLon ?? 34.99);
    const routeId = String(req.query.route_id ?? 'stride-10049');
    const directionId: 0 | 1 = req.query.direction_id === '1' ? 1 : 0;

    if (
      [minLat, maxLat, minLon, maxLon].some((n) => Number.isNaN(n)) ||
      maxLat <= minLat ||
      maxLon <= minLon
    ) {
      res.status(400).send('Invalid bounding box parameters');
      return;
    }

    const stops = await supabaseService.getDirectionStopCoords(routeId, directionId);
    const svg = await generateStaticStreetMapSvg(
      { minLat, maxLat, minLon, maxLon },
      stops
    );

    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.send(svg);
  } catch (error) {
    console.error('[REST] /api/static-map error:', error);
    res.status(500).send('Failed to generate static map');
  }
});

// 5. Legal pages required for Google Connected Console moderation
app.get('/privacy', (_req: Request, res: Response) => {
  const filePath = resolveRepoPath('docs', 'privacy.html');
  if (fs.existsSync(filePath)) {
    res.sendFile(filePath);
    return;
  }
  res.status(404).send('Privacy policy not found');
});

app.get('/terms', (_req: Request, res: Response) => {
  const filePath = resolveRepoPath('docs', 'terms.html');
  if (fs.existsSync(filePath)) {
    res.sendFile(filePath);
    return;
  }
  res.status(404).send('Terms of service not found');
});

// 6. Serve compiled Angular 20 widget static bundle
const frontendDistDir = [
  resolveRepoPath('frontend', 'dist', 'frontend', 'browser'),
  resolveRepoPath('public')
].find((candidate) => fs.existsSync(candidate));

if (frontendDistDir) {
  app.use(express.static(frontendDistDir));
  app.get('/{*splat}', (_req: Request, res: Response) => {
    const indexPath = path.join(frontendDistDir, 'index.html');
    if (fs.existsSync(indexPath)) {
      res.sendFile(indexPath);
      return;
    }
    res.status(404).json({ error: 'Frontend bundle not found' });
  });
}

const server = app.listen(port, () => {
  console.log(`[nextBus] Server listening on http://localhost:${port}`);
  void Promise.all([
    redisService.verifyConnection(),
    supabaseService.verifyConnection()
  ]);
  pollingWorker.start();
});

async function shutdown(): Promise<void> {
  pollingWorker.stop();
  await redisService.disconnect();
  server.close(() => process.exit(0));
}

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

export { app };
