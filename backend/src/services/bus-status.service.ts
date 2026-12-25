import {
  buildScheduledBusInfo,
  buildTimelineWindow,
  calculateWalkMinutes,
  computeAspectCorrectedBbox,
  projectCoordinatesToBbox,
  resolveRenderMode,
  selectCatchableVehicle
} from './eta.service.js';
import { fetchRealNearbyCafes } from './places.service.js';
import { redisService } from './redis.service.js';
import { scheduleService } from './schedule.service.js';
import { buildStaticMapUrl } from './static-map.service.js';
import { fetchLiveVehiclesFromStride } from './stride.service.js';
import { supabaseService, type RouteStopCoord } from './supabase.service.js';
import type {
  CachedRouteState,
  LiveBusStatusResponse,
  NearestBusInfo,
  NoServiceInfo
} from '../types/bus.types.js';

export interface GetLiveBusStatusParams {
  lineNumber: string;
  userLat: number;
  userLon: number;
  destinationHint?: string;
  includeNearbyPlaces?: boolean;
  preferredDirection?: 0 | 1;
  allowColdBootstrap?: boolean;
  routeId?: string;
}

/**
 * Resolves live bus status strictly from Redis cache on client polling requests
 * (`allowColdBootstrap = false`), or bootstraps Redis + registers active tracking
 * on initial MCP tool invocation (`allowColdBootstrap = true`).
 */
export async function getLiveBusStatus(
  params: GetLiveBusStatusParams
): Promise<LiveBusStatusResponse> {
  const nearestStop = await supabaseService.findNearestStopForLine(
    params.lineNumber,
    params.userLat,
    params.userLon,
    params.preferredDirection,
    params.destinationHint,
    params.routeId
  );

  const directionId = nearestStop.direction_id;
  const otherDirectionId: 0 | 1 = directionId === 0 ? 1 : 0;

  // Register/refresh sliding 15m TTL in bus:active_routes for the background worker.
  // Static topology (both directions) is loaded in parallel with the live Redis state.
  const [, initialState, allStops, otherDirStops] = await Promise.all([
    redisService.touchActiveRoute(nearestStop.route_id, directionId),
    redisService.getBusState(nearestStop.route_id, directionId),
    supabaseService.getDirectionStopCoords(nearestStop.route_id, directionId),
    supabaseService.getDirectionStopCoords(nearestStop.route_id, otherDirectionId)
  ]);

  let cachedState: CachedRouteState | null = initialState;
  const cacheHit = cachedState !== null;

  if (!cachedState && params.allowColdBootstrap) {
    cachedState = await fetchLiveVehiclesFromStride(nearestStop.route_id, directionId);
    await redisService.setBusState(nearestStop.route_id, directionId, cachedState);
  }

  // Prefer the first live bus the user can still reach on foot; otherwise fall back to GTFS schedule.
  const now = new Date();
  const walkToStopMin = calculateWalkMinutes(nearestStop.distance_meters);
  const liveEstimate =
    cachedState?.source === 'stride'
      ? selectCatchableVehicle(
          cachedState.vehicles,
          allStops,
          nearestStop.stop_sequence,
          nearestStop.stop_lat,
          nearestStop.stop_lon,
          walkToStopMin
        )
      : null;

  const scheduled =
    !liveEstimate || !liveEstimate.catchable
      ? scheduleService.getNextScheduledDeparture(
          nearestStop.route_id,
          directionId,
          nearestStop.stop_sequence,
          now,
          walkToStopMin
        )
      : null;

  let nearestBus: NearestBusInfo | null = null;
  let noServiceNow: NoServiceInfo | undefined;

  if (liveEstimate?.catchable || (liveEstimate && !scheduled)) {
    const vehicle = liveEstimate.vehicle;
    const currentStop = allStops.find((s) => s.stop_sequence === vehicle.current_stop_sequence);
    nearestBus = {
      ...vehicle,
      last_updated_sec_ago: vehicle.last_updated_sec_ago ?? 0,
      is_realtime: true,
      eta_source: 'realtime',
      route_distance_meters: liveEstimate.routeDistanceMeters,
      stops_away: liveEstimate.stopsAway,
      eta_minutes: liveEstimate.etaMinutes,
      current_stop_code: currentStop?.stop_code,
      current_stop_name: currentStop?.stop_name,
      current_stop_name_he: currentStop?.stop_name_he
    };
  } else if (scheduled) {
    nearestBus = buildScheduledBusInfo(
      nearestStop.stop_sequence,
      nearestStop.stop_lat,
      nearestStop.stop_lon,
      scheduled.etaMinutes
    );
  } else {
    const next = scheduleService.getNextServiceDeparture(
      nearestStop.route_id,
      directionId,
      nearestStop.stop_sequence,
      now
    );
    noServiceNow = {
      ...(next ? { next_departure_at: next.departureAt } : {}),
      line_number: nearestStop.route_short_name,
      stop_name: nearestStop.stop_name,
      stop_name_he: nearestStop.stop_name_he
    };
  }

  const etaMinutes = nearestBus?.eta_minutes ?? 0;
  const renderMode = resolveRenderMode(etaMinutes, Boolean(params.includeNearbyPlaces));

  const busLat = nearestBus?.lat ?? nearestStop.stop_lat;
  const busLon = nearestBus?.lon ?? nearestStop.stop_lon;

  const timelineStops = supabaseService.buildStopsTimeline(
    allStops,
    nearestStop.stop_sequence,
    nearestBus?.current_stop_sequence ?? 1
  );

  const timelineWindow = buildTimelineWindow(
    timelineStops,
    nearestStop.stop_sequence,
    nearestBus?.current_stop_sequence
  );

  const formatEndpointLabel = (stops: RouteStopCoord[], isHe: boolean): string => {
    if (stops.length < 2) return nearestStop.route_long_name;
    const first = isHe ? stops[0].stop_name_he : stops[0].stop_name;
    const last = isHe ? stops[stops.length - 1].stop_name_he : stops[stops.length - 1].stop_name;
    return `${first} -> ${last}`;
  };

  const dir0Stops = directionId === 0 ? allStops : otherDirStops;
  const dir1Stops = directionId === 1 ? allStops : otherDirStops;

  // Only show cafes if user has to wait > 10 minutes for the bus!
  const hasLongWait =
    nearestBus?.eta_minutes !== undefined && nearestBus.eta_minutes > 10;

  const nearbyOffers =
    (params.includeNearbyPlaces || renderMode === 'interactive') && hasLongWait
      ? await fetchRealNearbyCafes(nearestStop.stop_lat, nearestStop.stop_lon)
      : [];

  // Focus bbox on the approaching bus, user stop, user GPS, and timeline stops between them
  const focusPoints: Array<{ lat: number; lon: number }> = [
    { lat: params.userLat, lon: params.userLon },
    { lat: nearestStop.stop_lat, lon: nearestStop.stop_lon },
    { lat: busLat, lon: busLon },
    ...timelineStops
      .filter(
        (s) =>
          s.stop_sequence >= Math.min(nearestStop.stop_sequence, nearestBus?.current_stop_sequence ?? 1) - 1 &&
          s.stop_sequence <= Math.max(nearestStop.stop_sequence, nearestBus?.current_stop_sequence ?? 1) + 1
      )
      .map((s) => ({ lat: s.lat, lon: s.lon }))
  ];

  const bbox = computeAspectCorrectedBbox(focusPoints);

  return {
    intent_type: 'LINE_LOOKUP',
    ...(noServiceNow ? { no_service_now: noServiceNow } : {}),
    render_mode: renderMode,
    updated_at: cachedState?.updated_at ?? new Date().toISOString(),
    cache_hit: cacheHit,
    user_location: { lat: params.userLat, lon: params.userLon },
    route: {
      route_id: nearestStop.route_id,
      short_name: nearestStop.route_short_name,
      long_name: nearestStop.route_long_name,
      direction_id: directionId,
      direction_label: formatEndpointLabel(allStops, false),
      available_directions: [
        {
          direction_id: 0,
          label: formatEndpointLabel(dir0Stops, false),
          label_he: formatEndpointLabel(dir0Stops, true)
        },
        {
          direction_id: 1,
          label: formatEndpointLabel(dir1Stops, false),
          label_he: formatEndpointLabel(dir1Stops, true)
        }
      ]
    },
    user_stop: {
      stop_id: nearestStop.stop_id,
      stop_code: nearestStop.stop_code,
      stop_name: nearestStop.stop_name,
      stop_name_he: nearestStop.stop_name_he,
      stop_sequence: nearestStop.stop_sequence,
      lat: nearestStop.stop_lat,
      lon: nearestStop.stop_lon,
      distance_meters: nearestStop.distance_meters
    },
    nearest_bus: nearestBus,
    timeline_stops: timelineStops,
    timeline_window: timelineWindow,
    lite_map: {
      static_image_url: buildStaticMapUrl(bbox, nearestStop.route_id, directionId),
      bbox,
      bus_projection: projectCoordinatesToBbox(busLat, busLon, bbox),
      user_projection: projectCoordinatesToBbox(
        nearestStop.stop_lat,
        nearestStop.stop_lon,
        bbox
      )
    },
    nearby_offers: nearbyOffers
  };
}
