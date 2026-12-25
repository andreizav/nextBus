import { networkService } from './network.service.js';
import {
  buildScheduledBusInfo,
  buildTimelineWindow,
  calculateRoutePathDistanceMeters,
  calculateWalkMinutes,
  computeAspectCorrectedBbox,
  haversineDistanceMeters,
  projectCoordinatesToBbox,
  selectCatchableVehicle
} from './eta.service.js';
import { fetchRealNearbyCafes } from './places.service.js';
import {
  ROUTE_PAIR_TTL_SECONDS,
  buildRoutePairCacheKey,
  redisService
} from './redis.service.js';
import { scheduleService } from './schedule.service.js';
import { buildStaticMapUrl } from './static-map.service.js';
import { fetchLiveVehiclesFromStride } from './stride.service.js';
import {
  supabaseService,
  type RouteStopCoord,
  type TwoTransferTripMatch
} from './supabase.service.js';
import type {
  CachedRouteState,
  DirectRouteMatch,
  EntryContext,
  GeocodedDestination,
  LiveBusStatusResponse,
  NearestBusInfo,
  RecommendedBusOption,
  RoutingNotice,
  TransferRouteMatch,
  TripLeg,
  TripOption,
  UserStopInfo,
  NoServiceInfo,
  VehicleTelemetry
} from '../types/bus.types.js';

const MINUTES_PER_STOP_AVG = 1.8;

export function formatTimeHHMM(date: Date): string {
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Jerusalem'
  }).format(date);
}

/**
 * Enforces strict directional validity for direct routes:
 * boarding stop sequence must be strictly smaller than alighting stop sequence.
 */
export function filterValidDirectionMatches(
  matches: DirectRouteMatch[]
): DirectRouteMatch[] {
  return matches.filter(
    (m) => m.origin_stop_sequence < m.dest_stop_sequence && m.stops_between > 0
  );
}

/**
 * Enforces strict directional validity for 1-transfer routes on both legs
 * and guarantees Leg 1 and Leg 2 are distinct routes.
 */
export function filterValidTransferMatches(
  matches: TransferRouteMatch[]
): TransferRouteMatch[] {
  return matches.filter(
    (m) =>
      m.leg1_route_id !== m.leg2_route_id &&
      m.origin_stop_sequence < m.xfer_alight_stop_sequence &&
      m.leg1_stops_between > 0 &&
      m.xfer_board_stop_sequence < m.dest_stop_sequence &&
      m.leg2_stops_between > 0
  );
}

/**
 * Enforces strict directional validity for 2-transfer routes across all 3 legs
 * and verifies all 3 route IDs are pairwise distinct.
 */
export function filterValidTwoTransferMatches(
  rows: TwoTransferTripMatch[]
): TwoTransferTripMatch[] {
  return rows.filter(
    (r) =>
      Number(r.transfers_count ?? 1) === 2 &&
      Boolean(r.leg3_route_id) &&
      Boolean(r.xfer2_alight_stop_id) &&
      Boolean(r.xfer2_board_stop_id) &&
      r.leg1_route_id !== r.leg2_route_id &&
      r.leg2_route_id !== r.leg3_route_id &&
      r.leg1_route_id !== r.leg3_route_id &&
      r.origin_stop_sequence < r.xfer1_alight_stop_sequence &&
      r.leg1_stops_between > 0 &&
      r.xfer1_board_stop_sequence < (r.xfer2_alight_stop_sequence ?? 0) &&
      r.leg2_stops_between > 0 &&
      (r.xfer2_board_stop_sequence ?? 0) < r.dest_stop_sequence &&
      r.leg3_stops_between > 0
  );
}

/**
 * Filters vehicles that have NOT yet passed the boarding stop.
 */
export function filterApproachingVehicles(
  vehicles: VehicleTelemetry[],
  originStopSequence: number
): VehicleTelemetry[] {
  return vehicles.filter((v) => v.current_stop_sequence <= originStopSequence);
}

/**
 * Computes ride duration (`stops_between * 1.8`), total arrival minutes, and formatted HH:MM arrival time.
 */
export function calculateTripMetrics(
  etaToBoardingMin: number,
  stopsBetween: number,
  now: Date = new Date(),
  distanceMeters = 0,
  walkToDestMin = 0,
  scheduledRideMin?: number
): {
  ride_duration_min: number;
  total_arrival_min: number;
  estimated_arrival_time: string;
} {
  let ride_duration_min: number;
  if (typeof scheduledRideMin === 'number' && Number.isFinite(scheduledRideMin) && scheduledRideMin > 0) {
    ride_duration_min = Math.max(1, Math.round(scheduledRideMin));
  } else {
    ride_duration_min = Math.max(1, Math.round(Math.max(1, stopsBetween) * MINUTES_PER_STOP_AVG));
    const distKm = distanceMeters / 1000;
    if (distKm > 15) {
      ride_duration_min = Math.max(ride_duration_min, Math.round(distKm * 0.85));
    }
  }
  const finalWalk = Math.max(0, Math.round(walkToDestMin));
  const total_arrival_min = Math.max(ride_duration_min, etaToBoardingMin + ride_duration_min) + finalWalk;
  const arrivalDate = new Date(now.getTime() + total_arrival_min * 60_000);

  return {
    ride_duration_min,
    total_arrival_min,
    estimated_arrival_time: formatTimeHHMM(arrivalDate)
  };
}

/**
 * Computes full transfer timings: arrival at transfer hub, walk/wait duration,
 * Bus 2 boarding HH:MM, and final arrival HH:MM.
 */
export function calculateTransferTripMetrics(params: {
  etaToBoardingMin: number;
  leg1Stops: number;
  transferWalkMeters: number;
  leg2BusEtaMin: number;
  leg2Stops: number;
  now?: Date;
  leg1DistanceMeters?: number;
  leg2DistanceMeters?: number;
  walkToDestMin?: number;
  leg1ScheduledRideMin?: number;
  leg2ScheduledRideMin?: number;
}): {
  leg1_ride_min: number;
  walk_min: number;
  wait_minutes: number;
  arrive_at_hub_min: number;
  arrive_at_hub_time: string;
  next_bus_board_min: number;
  next_bus_board_time: string;
  leg2_ride_min: number;
  total_arrival_min: number;
  estimated_arrival_time: string;
} {
  const now = params.now ?? new Date();
  let leg1_ride_min: number;
  if (
    typeof params.leg1ScheduledRideMin === 'number' &&
    Number.isFinite(params.leg1ScheduledRideMin) &&
    params.leg1ScheduledRideMin > 0
  ) {
    leg1_ride_min = Math.max(1, Math.round(params.leg1ScheduledRideMin));
  } else {
    const leg1DistKm = (params.leg1DistanceMeters ?? 0) / 1000;
    leg1_ride_min = Math.max(1, Math.round(Math.max(1, params.leg1Stops) * MINUTES_PER_STOP_AVG));
    if (leg1DistKm > 15) {
      leg1_ride_min = Math.max(leg1_ride_min, Math.round(leg1DistKm * 0.85));
    }
  }
  const walk_min = calculateTransferWalkMinutes(params.transferWalkMeters);
  const arrive_at_hub_min = params.etaToBoardingMin + leg1_ride_min;

  const minBoardOffset = arrive_at_hub_min + walk_min + 1;
  const wait_minutes = Math.max(
    walk_min + 1,
    params.leg2BusEtaMin >= minBoardOffset
      ? params.leg2BusEtaMin - arrive_at_hub_min
      : (((params.leg2BusEtaMin + 10 - arrive_at_hub_min) % 8) + 8) % 8 + walk_min + 1
  );

  const next_bus_board_min = arrive_at_hub_min + wait_minutes;
  let leg2_ride_min: number;
  if (
    typeof params.leg2ScheduledRideMin === 'number' &&
    Number.isFinite(params.leg2ScheduledRideMin) &&
    params.leg2ScheduledRideMin > 0
  ) {
    leg2_ride_min = Math.max(1, Math.round(params.leg2ScheduledRideMin));
  } else {
    const leg2DistKm = (params.leg2DistanceMeters ?? 0) / 1000;
    leg2_ride_min = Math.max(1, Math.round(Math.max(1, params.leg2Stops) * MINUTES_PER_STOP_AVG));
    if (leg2DistKm > 15) {
      leg2_ride_min = Math.max(leg2_ride_min, Math.round(leg2DistKm * 0.85));
    }
  }
  const finalWalk = Math.max(0, Math.round(params.walkToDestMin ?? 0));
  const total_arrival_min = next_bus_board_min + leg2_ride_min + finalWalk;

  return {
    leg1_ride_min,
    walk_min,
    wait_minutes,
    arrive_at_hub_min,
    arrive_at_hub_time: formatTimeHHMM(new Date(now.getTime() + arrive_at_hub_min * 60_000)),
    next_bus_board_min,
    next_bus_board_time: formatTimeHHMM(new Date(now.getTime() + next_bus_board_min * 60_000)),
    leg2_ride_min,
    total_arrival_min,
    estimated_arrival_time: formatTimeHHMM(new Date(now.getTime() + total_arrival_min * 60_000))
  };
}

/** Transfer walks are short, on-platform hops: 80 m/min, rounded up to whole minutes. */
export function calculateTransferWalkMinutes(walkMeters: number): number {
  return Math.ceil(Math.max(0, walkMeters) / 80);
}

export const MAX_ROUTE_ORIGIN_DISTANCE_METERS = 600;
const FALLBACK_ORIGIN_SEARCH_RADIUS_METERS = 1600;
const EXTRA_TRANSFER_MIN_SAVING = 10;

function isWithinOriginRadius(
  opt: RecommendedBusOption,
  maxDistanceMeters: number = MAX_ROUTE_ORIGIN_DISTANCE_METERS
): boolean {
  return (
    opt.origin_stop.distance_meters === undefined ||
    opt.origin_stop.distance_meters <= maxDistanceMeters
  );
}

function compareBusOptionsByDistanceThenTime(
  a: RecommendedBusOption,
  b: RecommendedBusOption
): number {
  const aDirect = !a.is_transfer;
  const bDirect = !b.is_transfer;
  if (aDirect !== bDirect && isWithinOriginRadius(a) && isWithinOriginRadius(b)) {
    const directOpt = aDirect ? a : b;
    const transferOpt = aDirect ? b : a;
    if (directOpt.total_arrival_min <= transferOpt.total_arrival_min + 8) {
      return aDirect ? -1 : 1;
    }
  }
  const distA = a.origin_stop.distance_meters ?? 0;
  const distB = b.origin_stop.distance_meters ?? 0;
  if (distA !== distB) {
    return distA - distB;
  }
  if (a.total_arrival_min !== b.total_arrival_min) {
    return a.total_arrival_min - b.total_arrival_min;
  }
  if ((a.is_transfer ? 1 : 0) !== (b.is_transfer ? 1 : 0)) {
    return a.is_transfer ? 1 : -1;
  }
  return a.eta_to_boarding_min - b.eta_to_boarding_min;
}

/**
 * Filters candidate bus options to within MAX_ROUTE_ORIGIN_DISTANCE_METERS (600m),
 * sorts from closest boarding stop ascending (then total arrival time), and returns Top-N.
 * If NO option exists within 600m, falls back to returning strictly the 1 closest option
 * so at least one route is always shown while alternatives never exceed 600m.
 */
export function rankTopBusOptions(
  options: RecommendedBusOption[],
  topN: number = 3
): RecommendedBusOption[] {
  const withinRadius = options
    .filter((opt) => isWithinOriginRadius(opt))
    .sort(compareBusOptionsByDistanceThenTime);

  if (withinRadius.length > 0) {
    return withinRadius.slice(0, topN).map((opt, idx) => ({
      ...opt,
      rank: (idx + 1) as 1 | 2 | 3
    }));
  }

  // Fallback: always show at least the single closest route, no alternatives > 600m
  const closestFallback = [...options].sort(compareBusOptionsByDistanceThenTime).slice(0, 1);
  return closestFallback.map((opt) => ({
    ...opt,
    rank: 1 as const
  }));
}

const MAX_EXTRA_TRIP_MINUTES = 60;

function keepReasonableArrivals(options: RecommendedBusOption[]): Set<RecommendedBusOption> {
  const best = Math.min(...options.map((o) => o.total_arrival_min));
  return new Set(options.filter((o) => o.total_arrival_min <= best + MAX_EXTRA_TRIP_MINUTES));
}

/**
 * Selects Top-3 combined direct & transfer options within 600m sorted from closest
 * boarding stop ascending (with total_arrival_min as tie-breaker).
 * If NO option exists within 600m, falls back to returning strictly the 1 closest option.
 */
export function selectTop3MixedOptions(
  directOptions: RecommendedBusOption[],
  transferOptions: RecommendedBusOption[],
  topN: number = 3
): RecommendedBusOption[] {
  const sortedDirect = directOptions
    .filter((opt) => isWithinOriginRadius(opt))
    .sort(compareBusOptionsByDistanceThenTime);
  const sortedTransfer = transferOptions
    .filter((opt) => isWithinOriginRadius(opt))
    .sort(compareBusOptionsByDistanceThenTime);

  if (sortedDirect.length === 0 && sortedTransfer.length === 0) {
    const allFallback = [...directOptions, ...transferOptions].sort(
      compareBusOptionsByDistanceThenTime
    );
    return allFallback.slice(0, 1).map((opt) => ({
      ...opt,
      rank: 1 as const
    }));
  }

  if (sortedDirect.length === 0) {
    return rankTopBusOptions(sortedTransfer, topN);
  }
  if (sortedTransfer.length === 0) {
    return rankTopBusOptions(sortedDirect, topN);
  }

  let selected: RecommendedBusOption[];
  if (sortedDirect.length < topN) {
    selected = [...sortedDirect, ...sortedTransfer]
      .sort(compareBusOptionsByDistanceThenTime)
      .slice(0, topN);
  } else {
    const combinedTop = [...sortedDirect, ...sortedTransfer]
      .sort(compareBusOptionsByDistanceThenTime)
      .slice(0, topN);
    const hasTransferInTop = combinedTop.some((o) => o.is_transfer);
    selected = hasTransferInTop
      ? combinedTop
      : [...combinedTop.slice(0, topN - 1), sortedTransfer[0]];
  }

  return selected.map((opt, idx) => ({
    ...opt,
    rank: (idx + 1) as 1 | 2 | 3
  }));
}

/**
 * Picks the single best route option (preferring within 600m, closest boarding stop first;
 * falls back to closest overall if none are within 600m), excluding redundant transfers.
 */
export function selectBestSingleOption(
  directOptions: RecommendedBusOption[],
  transferOptions: RecommendedBusOption[]
): RecommendedBusOption | null {
  const directWithin = directOptions.filter((opt) => isWithinOriginRadius(opt));
  const transferWithin = transferOptions.filter((opt) => isWithinOriginRadius(opt));

  const usePoolDirect = directWithin.length > 0 || transferWithin.length > 0 ? directWithin : directOptions;
  const usePoolTransfer = directWithin.length > 0 || transferWithin.length > 0 ? transferWithin : transferOptions;

  const directRouteIds = new Set(usePoolDirect.map((o) => o.route.route_id));
  const validTransfers = usePoolTransfer.filter(
    (t) =>
      !directRouteIds.has(t.route.route_id) &&
      (!t.second_leg || !directRouteIds.has(t.second_leg.route.route_id))
  );

  const sortedDirect = [...usePoolDirect].sort(compareBusOptionsByDistanceThenTime);
  const sortedTransfer = [...validTransfers].sort(compareBusOptionsByDistanceThenTime);

  const bestDirect = sortedDirect[0] ?? null;
  const bestTransfer = sortedTransfer[0] ?? null;

  if (!bestDirect && !bestTransfer) return null;
  if (!bestDirect) return { ...bestTransfer!, rank: 1 };
  if (!bestTransfer) return { ...bestDirect, rank: 1 };

  const winner =
    compareBusOptionsByDistanceThenTime(bestTransfer, bestDirect) < 0
      ? bestTransfer
      : bestDirect;
  return { ...winner, rank: 1 };
}

/**
 * Converts ranked RecommendedBusOptions into clean step-by-step TripOption contracts
 * with ordered `legs[]` (`BOARD_AND_RIDE` / `TRANSFER`) for the mobile UI and MCP consumers.
 */
export function sliceTimelineStopsForLeg(
  fullStops: TripLeg['timeline_stops'],
  startSeq?: number,
  endSeq?: number
): TripLeg['timeline_stops'] {
  if (!fullStops || fullStops.length === 0) return [];
  if (startSeq === undefined || endSeq === undefined || endSeq < startSeq) {
    return fullStops;
  }
  const sliced = fullStops.filter(
    (s) => s.stop_sequence >= startSeq && s.stop_sequence <= endSeq
  );
  return sliced.length > 0 ? sliced : fullStops;
}

export function buildTripOptions(
  options: RecommendedBusOption[],
  now: Date = new Date(),
  extraThreeLegOptions: Map<string, TripLeg[]> = new Map()
): TripOption[] {
  return options.slice(0, 3).map((opt, idx) => {
    const walkMeta = {
      ...(opt.walk_to_dest_meters !== undefined ? { walk_to_dest_meters: opt.walk_to_dest_meters } : {}),
      ...(opt.walk_to_dest_min !== undefined ? { walk_to_dest_min: opt.walk_to_dest_min } : {})
    };
    const detailedKey = `${opt.route.route_id}:${opt.second_leg?.route.route_id ?? ''}:${opt.third_leg?.route.route_id ?? ''}:${opt.dest_stop.stop_id}`;
    const customLegs =
      extraThreeLegOptions.get(detailedKey) ??
      extraThreeLegOptions.get(`${opt.route.route_id}:${opt.dest_stop.stop_id}`);
    if (customLegs && customLegs.length > 0) {
      return {
        rank: (idx + 1) as 1 | 2 | 3,
        total_duration_min: opt.total_arrival_min,
        estimated_arrival_time: opt.estimated_arrival_time,
        ...walkMeta,
        transfers_count: Math.max(0, customLegs.length - 1),
        legs: customLegs
      };
    }

    const boardTime = formatTimeHHMM(new Date(now.getTime() + opt.eta_to_boarding_min * 60_000));
    const isTransfer = Boolean(opt.is_transfer && opt.transfer_info && opt.second_leg);

    if (!isTransfer) {
      const legStops = sliceTimelineStopsForLeg(
        opt.timeline_stops,
        opt.origin_stop.stop_sequence,
        opt.dest_stop.stop_sequence
      );
      const leg: TripLeg = {
        leg_type: 'BOARD_AND_RIDE',
        line_number: opt.route.short_name,
        route_id: opt.route.route_id,
        direction_id: opt.route.direction_id,
        board_stop: {
          stop_id: opt.origin_stop.stop_id,
          stop_code: opt.origin_stop.stop_code,
          stop_name: opt.origin_stop.stop_name,
          stop_name_he: opt.origin_stop.stop_name_he,
          stop_sequence: opt.origin_stop.stop_sequence,
          eta_minutes: opt.eta_to_boarding_min,
          scheduled_time: boardTime,
          eta_source: opt.bus.eta_source,
          lat: opt.origin_stop.lat,
          lon: opt.origin_stop.lon
        },
        alight_stop: {
          stop_id: opt.dest_stop.stop_id,
          stop_code: opt.dest_stop.stop_code,
          stop_name: opt.dest_stop.stop_name,
          stop_name_he: opt.dest_stop.stop_name_he,
          stop_sequence: opt.dest_stop.stop_sequence,
          stops_count: opt.stops_between,
          lat: opt.dest_stop.lat,
          lon: opt.dest_stop.lon
        },
        ride_duration_min: opt.ride_duration_min,
        timeline_stops: legStops
      };

      return {
        rank: (idx + 1) as 1 | 2 | 3,
        total_duration_min: opt.total_arrival_min,
        estimated_arrival_time: opt.estimated_arrival_time,
        ...walkMeta,
        transfers_count: 0,
        legs: [leg]
      };
    }

    const xfer = opt.transfer_info!;
    const sec = opt.second_leg!;
    const leg1RideMin = Math.max(1, opt.ride_duration_min - sec.ride_duration_min);
    const leg1StopsCount = Math.max(1, opt.stops_between - sec.stops_between);

    const leg1Timeline = sliceTimelineStopsForLeg(
      opt.timeline_stops,
      opt.origin_stop.stop_sequence,
      xfer.alight_stop.stop_sequence
    );
    const leg2Timeline = sliceTimelineStopsForLeg(
      sec.timeline_stops,
      sec.board_stop.stop_sequence,
      sec.alight_stop?.stop_sequence ?? opt.dest_stop.stop_sequence
    );

    const leg1: TripLeg = {
      leg_type: 'BOARD_AND_RIDE',
      line_number: opt.route.short_name,
      route_id: opt.route.route_id,
      direction_id: opt.route.direction_id,
      board_stop: {
        stop_id: opt.origin_stop.stop_id,
        stop_code: opt.origin_stop.stop_code,
        stop_name: opt.origin_stop.stop_name,
        stop_name_he: opt.origin_stop.stop_name_he,
        stop_sequence: opt.origin_stop.stop_sequence,
        eta_minutes: opt.eta_to_boarding_min,
        scheduled_time: boardTime,
        eta_source: opt.bus.eta_source,
        lat: opt.origin_stop.lat,
        lon: opt.origin_stop.lon
      },
      alight_stop: {
        stop_id: xfer.alight_stop.stop_id,
        stop_code: xfer.alight_stop.stop_code,
        stop_name: xfer.alight_stop.stop_name,
        stop_name_he: xfer.alight_stop.stop_name_he,
        stop_sequence: xfer.alight_stop.stop_sequence,
        stops_count: leg1StopsCount,
        lat: xfer.alight_stop.lat,
        lon: xfer.alight_stop.lon
      },
      ride_duration_min: leg1RideMin,
      timeline_stops: leg1Timeline
    };

    const leg2: TripLeg = {
      leg_type: 'TRANSFER',
      line_number: sec.route.short_name,
      route_id: sec.route.route_id,
      direction_id: sec.route.direction_id,
      board_stop: {
        stop_id: sec.board_stop.stop_id,
        stop_code: sec.board_stop.stop_code,
        stop_name: sec.board_stop.stop_name,
        stop_name_he: sec.board_stop.stop_name_he,
        stop_sequence: sec.board_stop.stop_sequence,
        eta_minutes: sec.bus.eta_minutes,
        scheduled_time: xfer.next_bus_board_time,
        eta_source: sec.bus.eta_source,
        lat: sec.board_stop.lat,
        lon: sec.board_stop.lon
      },
      alight_stop: {
        stop_id: sec.alight_stop?.stop_id ?? opt.dest_stop.stop_id,
        stop_code: sec.alight_stop?.stop_code ?? opt.dest_stop.stop_code,
        stop_name: sec.alight_stop?.stop_name ?? opt.dest_stop.stop_name,
        stop_name_he: sec.alight_stop?.stop_name_he ?? opt.dest_stop.stop_name_he,
        stop_sequence: sec.alight_stop?.stop_sequence ?? opt.dest_stop.stop_sequence,
        stops_count: sec.stops_between,
        lat: sec.alight_stop?.lat ?? opt.dest_stop.lat,
        lon: sec.alight_stop?.lon ?? opt.dest_stop.lon
      },
      transfer_wait_min: xfer.wait_minutes,
      transfer_walk_meters: xfer.walk_meters,
      ride_duration_min: sec.ride_duration_min,
      timeline_stops: leg2Timeline
    };

    return {
      rank: (idx + 1) as 1 | 2 | 3,
      total_duration_min: opt.total_arrival_min,
      estimated_arrival_time: opt.estimated_arrival_time,
      ...walkMeta,
      transfers_count: 1,
      legs: [leg1, leg2]
    };
  });
}

async function resolveRouteLiveState(
  routeId: string,
  directionId: 0 | 1,
  allowColdBootstrap: boolean
): Promise<{ state: CachedRouteState | null; cacheHit: boolean }> {
  await redisService.touchActiveRoute(routeId, directionId);
  const cached = await redisService.getBusState(routeId, directionId);
  if (cached) {
    return { state: cached, cacheHit: true };
  }
  if (allowColdBootstrap) {
    const bootstrapped = await fetchLiveVehiclesFromStride(routeId, directionId);
    await redisService.setBusState(routeId, directionId, bootstrapped);
    return { state: bootstrapped, cacheHit: false };
  }
  return { state: null, cacheHit: false };
}

/**
 * Resolves the bus a passenger should take from `boardStopSeq`.
 * `minEtaMinutes` is when the passenger can be at the stop (walk to the stop, or arrival at a
 * transfer hub + transfer walk): the first live vehicle arriving at/after it is preferred, so the
 * plan never relies on a bus that will have left before the passenger gets there.
 * Returns null when neither live GPS nor the timetable has a bus: such a leg must not be offered.
 */
function buildBusInfoForStop(
  allStops: RouteStopCoord[],
  cached: CachedRouteState | null,
  boardStopSeq: number,
  boardLat: number,
  boardLon: number,
  directionId: 0 | 1,
  minEtaMinutes: number,
  routeId: string,
  now: Date
): { busInfo: NearestBusInfo; etaMinutes: number } | null {
  const live =
    cached?.source === 'stride'
      ? selectCatchableVehicle(
          cached.vehicles,
          allStops,
          boardStopSeq,
          boardLat,
          boardLon,
          minEtaMinutes
        )
      : null;

  if (!live?.catchable) {
    const scheduled = scheduleService.getNextScheduledDeparture(
      routeId,
      directionId,
      boardStopSeq,
      now,
      minEtaMinutes
    );
    return scheduled
      ? {
          busInfo: buildScheduledBusInfo(boardStopSeq, boardLat, boardLon, scheduled.etaMinutes),
          etaMinutes: scheduled.etaMinutes
        }
      : null;
  }

  const currentStop = allStops.find(
    (stop) => stop.stop_sequence === live.vehicle.current_stop_sequence
  );
  return {
    busInfo: {
      ...live.vehicle,
      last_updated_sec_ago: live.vehicle.last_updated_sec_ago ?? 0,
      is_realtime: true,
      eta_source: 'realtime',
      route_distance_meters: live.routeDistanceMeters,
      stops_away: live.stopsAway,
      eta_minutes: live.etaMinutes,
      current_stop_code: currentStop?.stop_code,
      current_stop_name: currentStop?.stop_name,
      current_stop_name_he: currentStop?.stop_name_he
    },
    etaMinutes: live.etaMinutes
  };
}

function findClosestValidOriginStop(
  allStops: RouteStopCoord[],
  userLat: number,
  userLon: number,
  maxStopSequence: number,
  maxRadiusMeters = FALLBACK_ORIGIN_SEARCH_RADIUS_METERS,
  excludeStopId?: string
): (RouteStopCoord & { distance_meters: number }) | null {
  let best: (RouteStopCoord & { distance_meters: number }) | null = null;
  for (const stop of allStops) {
    if (stop.stop_sequence >= maxStopSequence) continue;
    if (excludeStopId && stop.stop_id === excludeStopId) continue;
    const distance = haversineDistanceMeters(userLat, userLon, stop.lat, stop.lon);
    if (distance <= maxRadiusMeters && (!best || distance < best.distance_meters)) {
      best = { ...stop, distance_meters: Math.round(distance) };
    }
  }
  return best;
}

export interface CachedRoutePairPayload {
  cached_at: string;
  direct_matches: DirectRouteMatch[];
  transfer_matches: TransferRouteMatch[];
  two_transfer_matches: TwoTransferTripMatch[];
  direction_stops_cache: Record<string, RouteStopCoord[]>;
}

async function buildLegTimelineSlice(
  routeId: string,
  directionId: 0 | 1,
  startSequence: number,
  _endSequence: number,
  busSequence: number,
  loadStops: (r: string, d: 0 | 1) => Promise<RouteStopCoord[]> = (r, d) =>
    supabaseService.getDirectionStopCoords(r, d)
) {
  const allStops = await loadStops(routeId, directionId);
  const orderedStops = [...allStops].sort((a, b) => a.stop_sequence - b.stop_sequence);

  return orderedStops.map((stop) => {
    let status: 'passed' | 'approaching' | 'user_stop' | 'upcoming' = 'upcoming';
    if (stop.stop_sequence < busSequence) {
      status = 'passed';
    } else if (stop.stop_sequence === startSequence) {
      status = 'user_stop';
    } else if (stop.stop_sequence >= busSequence && stop.stop_sequence < startSequence) {
      status = 'approaching';
    }

    return {
      stop_id: stop.stop_id,
      stop_code: stop.stop_code,
      stop_name: stop.stop_name,
      stop_name_he: stop.stop_name_he,
      stop_sequence: stop.stop_sequence,
      lat: stop.lat,
      lon: stop.lon,
      status
    };
  });
}

export interface PlanBestBusesParams {
  userLocation: { lat: number; lon: number };
  destination: GeocodedDestination;
  entryContext: EntryContext;
  routeIdsFilter?: string[];
  preferredDestStopId?: string;
  allowColdBootstrap?: boolean;
}

export async function planBestBusesToDestination(
  params: PlanBestBusesParams
): Promise<LiveBusStatusResponse> {
  const {
    userLocation,
    destination,
    entryContext,
    routeIdsFilter,
    preferredDestStopId,
    allowColdBootstrap = true
  } = params;

  const pairCacheKey = buildRoutePairCacheKey(
    userLocation.lat,
    userLocation.lon,
    destination.lat,
    destination.lon
  );
  // Trips from the in-memory network depend on the time of day and cost nothing to find again.
  const cachedPair = networkService.isLoaded()
    ? null
    : await redisService.getCachedRoutePair<CachedRoutePairPayload>(pairCacheKey);

  const directionStopsMap = new Map<string, RouteStopCoord[]>();
  if (cachedPair?.direction_stops_cache) {
    for (const [k, v] of Object.entries(cachedPair.direction_stops_cache)) {
      directionStopsMap.set(k, v);
    }
  }

  const getDirectionStops = async (
    routeId: string,
    directionId: 0 | 1
  ): Promise<RouteStopCoord[]> => {
    const key = `${routeId}:${directionId}`;
    const cached = directionStopsMap.get(key);
    if (cached) return cached;
    const loaded = await supabaseService.getDirectionStopCoords(routeId, directionId);
    directionStopsMap.set(key, loaded);
    return loaded;
  };

  let routePairCacheHit = false;
  let directMatches: DirectRouteMatch[] = [];
  let transferMatches: TransferRouteMatch[] = [];
  let twoTransferRows: TwoTransferTripMatch[] = [];

  if (cachedPair) {
    routePairCacheHit = true;
    directMatches = filterValidDirectionMatches(cachedPair.direct_matches ?? []);
    transferMatches = filterValidTransferMatches(cachedPair.transfer_matches ?? []);
    twoTransferRows = filterValidTwoTransferMatches(cachedPair.two_transfer_matches ?? []);
  } else {
    let [rawDirect, rawTransfersAll] = await Promise.all([
      supabaseService.findDirectTrips(
        userLocation.lat,
        userLocation.lon,
        destination.lat,
        destination.lon,
        MAX_ROUTE_ORIGIN_DISTANCE_METERS
      ),
      supabaseService.findTransferTrips(
        userLocation.lat,
        userLocation.lon,
        destination.lat,
        destination.lon,
        MAX_ROUTE_ORIGIN_DISTANCE_METERS,
        2
      )
    ]);

    // If no route starts within 600m, expand search once so at least 1 closest route is shown
    if (rawDirect.length === 0 && rawTransfersAll.length === 0) {
      [rawDirect, rawTransfersAll] = await Promise.all([
        supabaseService.findDirectTrips(
          userLocation.lat,
          userLocation.lon,
          destination.lat,
          destination.lon,
          FALLBACK_ORIGIN_SEARCH_RADIUS_METERS
        ),
        supabaseService.findTransferTrips(
          userLocation.lat,
          userLocation.lon,
          destination.lat,
          destination.lon,
          FALLBACK_ORIGIN_SEARCH_RADIUS_METERS,
          2
        )
      ]);
    }

    const rawTransfer: TransferRouteMatch[] = rawTransfersAll
      .filter((t) => Number(t.transfers_count ?? 1) === 1)
      .map((t) => ({
        leg1_route_id: t.leg1_route_id,
        leg1_route_short_name: t.leg1_route_short_name,
        leg1_route_long_name: t.leg1_route_long_name,
        leg1_direction_id: t.leg1_direction_id,
        origin_stop_id: t.origin_stop_id,
        origin_stop_code: t.origin_stop_code,
        origin_stop_name: t.origin_stop_name,
        origin_stop_name_he: t.origin_stop_name_he,
        origin_stop_sequence: t.origin_stop_sequence,
        origin_lat: t.origin_lat,
        origin_lon: t.origin_lon,
        xfer_alight_stop_id: t.xfer1_alight_stop_id,
        xfer_alight_stop_code: t.xfer1_alight_stop_code,
        xfer_alight_stop_name: t.xfer1_alight_stop_name,
        xfer_alight_stop_name_he: t.xfer1_alight_stop_name_he,
        xfer_alight_stop_sequence: t.xfer1_alight_stop_sequence,
        xfer_alight_lat: t.xfer1_alight_lat,
        xfer_alight_lon: t.xfer1_alight_lon,
        leg1_stops_between: t.leg1_stops_between,
        transfer_walk_meters_actual: t.xfer1_walk_meters,
        leg2_route_id: t.leg2_route_id,
        leg2_route_short_name: t.leg2_route_short_name,
        leg2_route_long_name: t.leg2_route_long_name,
        leg2_direction_id: t.leg2_direction_id,
        xfer_board_stop_id: t.xfer1_board_stop_id,
        xfer_board_stop_code: t.xfer1_board_stop_code,
        xfer_board_stop_name: t.xfer1_board_stop_name,
        xfer_board_stop_name_he: t.xfer1_board_stop_name_he,
        xfer_board_stop_sequence: t.xfer1_board_stop_sequence,
        xfer_board_lat: t.xfer1_board_lat,
        xfer_board_lon: t.xfer1_board_lon,
        dest_stop_id: t.dest_stop_id,
        dest_stop_code: t.dest_stop_code,
        dest_stop_name: t.dest_stop_name,
        dest_stop_name_he: t.dest_stop_name_he,
        dest_stop_sequence: t.dest_stop_sequence,
        dest_lat: t.dest_lat,
        dest_lon: t.dest_lon,
        leg2_stops_between: t.leg2_stops_between
      }));

    directMatches = filterValidDirectionMatches(rawDirect);
    transferMatches = filterValidTransferMatches(rawTransfer);
    twoTransferRows = filterValidTwoTransferMatches(rawTransfersAll);
  }

  const unfilteredDirect = directMatches;
  const unfilteredTransfer = transferMatches;
  const unfilteredTwoTransfer = twoTransferRows;

  const targetDestStopId =
    preferredDestStopId ||
    (destination.destination_granularity === 'street' ? destination.resolved_stop?.stop_id : undefined);
  if (targetDestStopId) {
    const exactDestDirect = directMatches.filter((m) => m.dest_stop_id === targetDestStopId);
    const exactDestXfer = transferMatches.filter((m) => m.dest_stop_id === targetDestStopId);
    const exactDestTwoXfer = twoTransferRows.filter((m) => m.dest_stop_id === targetDestStopId);
    if (exactDestDirect.length > 0 || exactDestXfer.length > 0 || exactDestTwoXfer.length > 0) {
      if (exactDestDirect.length > 0) directMatches = exactDestDirect;
      if (exactDestXfer.length > 0) transferMatches = exactDestXfer;
      if (exactDestTwoXfer.length > 0) twoTransferRows = exactDestTwoXfer;
    }
  }

  if (routeIdsFilter && routeIdsFilter.length > 0) {
    const filteredDirect = directMatches.filter((m) => routeIdsFilter.includes(m.route_id));
    const filteredTransfer = transferMatches.filter((m) => routeIdsFilter.includes(m.leg1_route_id));
    if (filteredDirect.length > 0 || filteredTransfer.length > 0) {
      directMatches = filteredDirect;
      transferMatches = filteredTransfer;
    }
  }

  // Deduplicate active route state lookups across both legs
  const stateCacheMap = new Map<string, CachedRouteState | null>();
  let anyCacheHit = false;

  const uniqueRouteDirs = new Map<string, { routeId: string; directionId: 0 | 1 }>();
  for (const m of directMatches) {
    uniqueRouteDirs.set(`${m.route_id}:${m.direction_id}`, {
      routeId: m.route_id,
      directionId: m.direction_id
    });
  }
  for (const m of transferMatches) {
    uniqueRouteDirs.set(`${m.leg1_route_id}:${m.leg1_direction_id}`, {
      routeId: m.leg1_route_id,
      directionId: m.leg1_direction_id
    });
    uniqueRouteDirs.set(`${m.leg2_route_id}:${m.leg2_direction_id}`, {
      routeId: m.leg2_route_id,
      directionId: m.leg2_direction_id
    });
  }

  await Promise.all(
    Array.from(uniqueRouteDirs.entries()).map(async ([key, ref]) => {
      const resolved = await resolveRouteLiveState(ref.routeId, ref.directionId, allowColdBootstrap);
      if (resolved.cacheHit) anyCacheHit = true;
      stateCacheMap.set(key, resolved.state);
    })
  );

  const now = new Date();
  const directCandidates: RecommendedBusOption[] = [];
  // Routes that exist but have no bus now: remember when the first of them runs again.
  let nextService: (NoServiceInfo & { minutes: number }) | null = null;
  let connectionMissed = false;
  const noteNextService = (
    routeId: string,
    directionId: 0 | 1,
    stopSequence: number,
    lineNumber: string,
    stop: { stop_name: string; stop_name_he: string }
  ): void => {
    connectionMissed = true;
    const next = scheduleService.getNextServiceDeparture(routeId, directionId, stopSequence, now);
    if (next && (!nextService || next.minutesFromNow < nextService.minutes)) {
      nextService = {
        minutes: next.minutesFromNow,
        next_departure_at: next.departureAt,
        line_number: lineNumber,
        ...stop
      };
    }
  };

  for (const match of directMatches) {
    const allStops = await getDirectionStops(match.route_id, match.direction_id);
    const closestOrigin = !routePairCacheHit ? null : findClosestValidOriginStop(
      allStops,
      userLocation.lat,
      userLocation.lon,
      match.dest_stop_sequence,
      FALLBACK_ORIGIN_SEARCH_RADIUS_METERS,
      match.dest_stop_id
    );
    const originStopId = closestOrigin?.stop_id ?? match.origin_stop_id;
    const originStopCode = closestOrigin?.stop_code ?? match.origin_stop_code;
    const originStopName = closestOrigin?.stop_name ?? match.origin_stop_name;
    const originStopNameHe = closestOrigin?.stop_name_he ?? match.origin_stop_name_he;
    const originSeq = closestOrigin?.stop_sequence ?? match.origin_stop_sequence;
    const originLat = closestOrigin?.lat ?? match.origin_lat;
    const originLon = closestOrigin?.lon ?? match.origin_lon;
    const stopsBetween = Math.max(1, match.dest_stop_sequence - originSeq);

    const originDistMeters = Math.round(
      haversineDistanceMeters(userLocation.lat, userLocation.lon, originLat, originLon)
    );
    const walkToOriginMin = calculateWalkMinutes(originDistMeters);
    const destDistMeters = Math.round(
      haversineDistanceMeters(destination.lat, destination.lon, match.dest_lat, match.dest_lon)
    );
    const walkToDestMin = calculateWalkMinutes(destDistMeters);
    const scheduledRideMin =
      scheduleService.getScheduledRideDuration(
        match.route_id,
        match.direction_id,
        originSeq,
        match.dest_stop_sequence
      ) ?? undefined;

    const cached = stateCacheMap.get(`${match.route_id}:${match.direction_id}`) ?? null;
    const directBus = buildBusInfoForStop(
      allStops,
      cached,
      originSeq,
      originLat,
      originLon,
      match.direction_id,
      walkToOriginMin,
      match.route_id,
      now
    );
    if (!directBus) {
      noteNextService(match.route_id, match.direction_id, originSeq, match.route_short_name, {
        stop_name: originStopName,
        stop_name_he: originStopNameHe
      });
      continue;
    }
    const { busInfo, etaMinutes } = directBus;
    const distM = calculateRoutePathDistanceMeters(
      allStops,
      originSeq,
      match.dest_stop_sequence,
      originLat,
      originLon,
      match.dest_lat,
      match.dest_lon
    );
    const metrics = calculateTripMetrics(
      Math.max(etaMinutes, walkToOriginMin),
      stopsBetween,
      now,
      distM,
      walkToDestMin,
      scheduledRideMin
    );
    const timelineStops = await buildLegTimelineSlice(
      match.route_id,
      match.direction_id,
      originSeq,
      match.dest_stop_sequence,
      busInfo.current_stop_sequence,
      getDirectionStops
    );

    directCandidates.push({
      rank: 1,
      is_transfer: false,
      route: {
        route_id: match.route_id,
        short_name: match.route_short_name,
        long_name: match.route_long_name,
        direction_id: match.direction_id,
        direction_label: `${originStopName} -> ${match.dest_stop_name}`,
        available_directions: [
          {
            direction_id: match.direction_id,
            label: `${originStopName} -> ${match.dest_stop_name}`,
            label_he: `${originStopNameHe} -> ${match.dest_stop_name_he}`
          }
        ]
      },
      origin_stop: {
        stop_id: originStopId,
        stop_code: originStopCode,
        stop_name: originStopName,
        stop_name_he: originStopNameHe,
        stop_sequence: originSeq,
        lat: originLat,
        lon: originLon,
        distance_meters: originDistMeters
      },
      dest_stop: {
        stop_id: match.dest_stop_id,
        stop_code: match.dest_stop_code,
        stop_name: match.dest_stop_name,
        stop_name_he: match.dest_stop_name_he,
        stop_sequence: match.dest_stop_sequence,
        lat: match.dest_lat,
        lon: match.dest_lon,
        distance_meters: destDistMeters
      },
      bus: busInfo,
      eta_to_boarding_min: Math.max(etaMinutes, walkToOriginMin),
      stops_between: stopsBetween,
      ride_duration_min: metrics.ride_duration_min,
      total_arrival_min: metrics.total_arrival_min,
      estimated_arrival_time: metrics.estimated_arrival_time,
      walk_to_dest_meters: destDistMeters,
      walk_to_dest_min: walkToDestMin,
      timeline_stops: timelineStops
    });
  }

  // Order transfer matches to prioritize distinct leg1_route_id corridors first
  const seenLeg1Routes = new Set<string>();
  const primaryTransferMatches: TransferRouteMatch[] = [];
  const secondaryTransferMatches: TransferRouteMatch[] = [];
  for (const m of transferMatches) {
    if (!seenLeg1Routes.has(m.leg1_route_id)) {
      seenLeg1Routes.add(m.leg1_route_id);
      primaryTransferMatches.push(m);
    } else {
      secondaryTransferMatches.push(m);
    }
  }
  const orderedTransferMatches = [...primaryTransferMatches, ...secondaryTransferMatches].slice(0, 8);

  const transferCandidates: RecommendedBusOption[] = [];
  for (const match of orderedTransferMatches) {
    const [leg1AllStops, leg2AllStops] = await Promise.all([
      getDirectionStops(match.leg1_route_id, match.leg1_direction_id),
      getDirectionStops(match.leg2_route_id, match.leg2_direction_id)
    ]);

    const closestOrigin = !routePairCacheHit ? null : findClosestValidOriginStop(
      leg1AllStops,
      userLocation.lat,
      userLocation.lon,
      match.xfer_alight_stop_sequence,
      FALLBACK_ORIGIN_SEARCH_RADIUS_METERS,
      match.xfer_alight_stop_id
    );
    const originStopId = closestOrigin?.stop_id ?? match.origin_stop_id;
    const originStopCode = closestOrigin?.stop_code ?? match.origin_stop_code;
    const originStopName = closestOrigin?.stop_name ?? match.origin_stop_name;
    const originStopNameHe = closestOrigin?.stop_name_he ?? match.origin_stop_name_he;
    const originSeq = closestOrigin?.stop_sequence ?? match.origin_stop_sequence;
    const originLat = closestOrigin?.lat ?? match.origin_lat;
    const originLon = closestOrigin?.lon ?? match.origin_lon;
    const leg1StopsBetween = Math.max(1, match.xfer_alight_stop_sequence - originSeq);

    const cachedLeg1 = stateCacheMap.get(`${match.leg1_route_id}:${match.leg1_direction_id}`) ?? null;
    const cachedLeg2 = stateCacheMap.get(`${match.leg2_route_id}:${match.leg2_direction_id}`) ?? null;

    const originDistMeters = Math.round(
      haversineDistanceMeters(userLocation.lat, userLocation.lon, originLat, originLon)
    );
    const walkToOriginMin = calculateWalkMinutes(originDistMeters);
    const destDistMeters = Math.round(
      haversineDistanceMeters(destination.lat, destination.lon, match.dest_lat, match.dest_lon)
    );
    const walkToDestMin = calculateWalkMinutes(destDistMeters);

    const leg1Bus = buildBusInfoForStop(
      leg1AllStops,
      cachedLeg1,
      originSeq,
      originLat,
      originLon,
      match.leg1_direction_id,
      walkToOriginMin,
      match.leg1_route_id,
      now
    );
    if (!leg1Bus) {
      noteNextService(
        match.leg1_route_id,
        match.leg1_direction_id,
        originSeq,
        match.leg1_route_short_name,
        { stop_name: originStopName, stop_name_he: originStopNameHe }
      );
      continue;
    }

    const leg1DistM = calculateRoutePathDistanceMeters(
      leg1AllStops,
      originSeq,
      match.xfer_alight_stop_sequence,
      originLat,
      originLon,
      match.xfer_alight_lat,
      match.xfer_alight_lon
    );
    const leg2DistM = calculateRoutePathDistanceMeters(
      leg2AllStops,
      match.xfer_board_stop_sequence,
      match.dest_stop_sequence,
      match.xfer_board_lat,
      match.xfer_board_lon,
      match.dest_lat,
      match.dest_lon
    );

    const leg1ScheduledRide =
      scheduleService.getScheduledRideDuration(
        match.leg1_route_id,
        match.leg1_direction_id,
        originSeq,
        match.xfer_alight_stop_sequence
      ) ?? undefined;
    const leg2ScheduledRide =
      scheduleService.getScheduledRideDuration(
        match.leg2_route_id,
        match.leg2_direction_id,
        match.xfer_board_stop_sequence,
        match.dest_stop_sequence
      ) ?? undefined;

    // Leg 2 must be a bus that reaches the hub AFTER the passenger arrives and walks across.
    const leg1Board = Math.max(leg1Bus.etaMinutes, walkToOriginMin);
    const leg1RideEst = calculateTripMetrics(
      0,
      leg1StopsBetween,
      now,
      leg1DistM,
      0,
      leg1ScheduledRide
    ).ride_duration_min;
    const passengerAtHubMin =
      leg1Board +
      leg1RideEst +
      calculateTransferWalkMinutes(match.transfer_walk_meters_actual) +
      1;
    const leg2Bus = buildBusInfoForStop(
      leg2AllStops,
      cachedLeg2,
      match.xfer_board_stop_sequence,
      match.xfer_board_lat,
      match.xfer_board_lon,
      match.leg2_direction_id,
      passengerAtHubMin,
      match.leg2_route_id,
      now
    );
    if (!leg2Bus) {
      connectionMissed = true;
      continue;
    }

    const metrics = calculateTransferTripMetrics({
      etaToBoardingMin: leg1Board,
      leg1Stops: leg1StopsBetween,
      transferWalkMeters: match.transfer_walk_meters_actual,
      leg2BusEtaMin: leg2Bus.etaMinutes,
      leg2Stops: match.leg2_stops_between,
      now,
      leg1DistanceMeters: leg1DistM,
      leg2DistanceMeters: leg2DistM,
      walkToDestMin,
      leg1ScheduledRideMin: leg1ScheduledRide,
      leg2ScheduledRideMin: leg2ScheduledRide
    });

    const [leg1Timeline, leg2Timeline] = await Promise.all([
      buildLegTimelineSlice(
        match.leg1_route_id,
        match.leg1_direction_id,
        originSeq,
        match.xfer_alight_stop_sequence,
        leg1Bus.busInfo.current_stop_sequence,
        getDirectionStops
      ),
      buildLegTimelineSlice(
        match.leg2_route_id,
        match.leg2_direction_id,
        match.xfer_board_stop_sequence,
        match.dest_stop_sequence,
        leg2Bus.busInfo.current_stop_sequence,
        getDirectionStops
      )
    ]);

    const alightStop: UserStopInfo = {
      stop_id: match.xfer_alight_stop_id,
      stop_code: match.xfer_alight_stop_code,
      stop_name: match.xfer_alight_stop_name,
      stop_name_he: match.xfer_alight_stop_name_he,
      stop_sequence: match.xfer_alight_stop_sequence,
      lat: match.xfer_alight_lat,
      lon: match.xfer_alight_lon
    };

    const boardStop: UserStopInfo = {
      stop_id: match.xfer_board_stop_id,
      stop_code: match.xfer_board_stop_code,
      stop_name: match.xfer_board_stop_name,
      stop_name_he: match.xfer_board_stop_name_he,
      stop_sequence: match.xfer_board_stop_sequence,
      lat: match.xfer_board_lat,
      lon: match.xfer_board_lon
    };

    const walkNoteRu =
      match.transfer_walk_meters_actual > 15
        ? ` (пешком ${match.transfer_walk_meters_actual} м до ост. #${boardStop.stop_code})`
        : '';
    const walkNoteEn =
      match.transfer_walk_meters_actual > 15
        ? ` (walk ${match.transfer_walk_meters_actual}m to #${boardStop.stop_code})`
        : '';
    const walkNoteHe =
      match.transfer_walk_meters_actual > 15
        ? ` (הליכה ${match.transfer_walk_meters_actual} מ׳ לתחנה #${boardStop.stop_code})`
        : '';

    transferCandidates.push({
      rank: 1,
      is_transfer: true,
      route: {
        route_id: match.leg1_route_id,
        short_name: match.leg1_route_short_name,
        long_name: match.leg1_route_long_name,
        direction_id: match.leg1_direction_id,
        direction_label: `${originStopName} -> ${match.xfer_alight_stop_name}`,
        available_directions: []
      },
      origin_stop: {
        stop_id: originStopId,
        stop_code: originStopCode,
        stop_name: originStopName,
        stop_name_he: originStopNameHe,
        stop_sequence: originSeq,
        lat: originLat,
        lon: originLon,
        distance_meters: originDistMeters
      },
      dest_stop: {
        stop_id: match.dest_stop_id,
        stop_code: match.dest_stop_code,
        stop_name: match.dest_stop_name,
        stop_name_he: match.dest_stop_name_he,
        stop_sequence: match.dest_stop_sequence,
        lat: match.dest_lat,
        lon: match.dest_lon,
        distance_meters: destDistMeters
      },
      bus: leg1Bus.busInfo,
      eta_to_boarding_min: leg1Board,
      stops_between: leg1StopsBetween + match.leg2_stops_between,
      ride_duration_min: metrics.leg1_ride_min + metrics.leg2_ride_min,
      total_arrival_min: metrics.total_arrival_min,
      estimated_arrival_time: metrics.estimated_arrival_time,
      walk_to_dest_meters: destDistMeters,
      walk_to_dest_min: walkToDestMin,
      leg1_alight_time: metrics.arrive_at_hub_time,
      timeline_stops: leg1Timeline,
      transfer_info: {
        alight_stop: alightStop,
        board_stop: boardStop,
        walk_meters: match.transfer_walk_meters_actual,
        wait_minutes: metrics.wait_minutes,
        arrive_at_hub_time: metrics.arrive_at_hub_time,
        next_bus_board_time: metrics.next_bus_board_time,
        instruction_ru: `Выйти в ${metrics.arrive_at_hub_time} на ост. «${alightStop.stop_name}» (#${alightStop.stop_code})${walkNoteRu} → сесть на авт. №${match.leg2_route_short_name} в ${metrics.next_bus_board_time}`,
        instruction_en: `Exit at ${metrics.arrive_at_hub_time} at "${alightStop.stop_name}" (#${alightStop.stop_code})${walkNoteEn} → board Line ${match.leg2_route_short_name} at ${metrics.next_bus_board_time}`,
        instruction_he: `לרדת ב-${metrics.arrive_at_hub_time} בתחנת "${alightStop.stop_name_he}" (#${alightStop.stop_code})${walkNoteHe} ← להחליף לקו ${match.leg2_route_short_name} ב-${metrics.next_bus_board_time}`
      },
      second_leg: {
        route: {
          route_id: match.leg2_route_id,
          short_name: match.leg2_route_short_name,
          long_name: match.leg2_route_long_name,
          direction_id: match.leg2_direction_id,
          direction_label: `${match.xfer_board_stop_name} -> ${match.dest_stop_name}`,
          available_directions: []
        },
        board_stop: boardStop,
        alight_stop: {
          stop_id: match.dest_stop_id,
          stop_code: match.dest_stop_code,
          stop_name: match.dest_stop_name,
          stop_name_he: match.dest_stop_name_he,
          stop_sequence: match.dest_stop_sequence,
          lat: match.dest_lat,
          lon: match.dest_lon
        },
        bus: leg2Bus.busInfo,
        stops_between: match.leg2_stops_between,
        ride_duration_min: metrics.leg2_ride_min,
        timeline_stops: leg2Timeline
      }
    });
  }

  const extraThreeLegOptions = new Map<string, TripLeg[]>();

  const simpler = [...directCandidates, ...transferCandidates];
  if (networkService.isLoaded() && !routeIdsFilter?.length) {
    // One more change is worth it only when it saves real time.
    const before = Math.min(...simpler.map((o) => o.total_arrival_min)) - EXTRA_TRANSFER_MIN_SAVING;
    const { lat, lon } = userLocation;
    const fastest =
      networkService.twoTransferTrip(lat, lon, destination.lat, destination.lon, MAX_ROUTE_ORIGIN_DISTANCE_METERS, before, now) ??
      (simpler.length === 0
        ? networkService.twoTransferTrip(lat, lon, destination.lat, destination.lon, FALLBACK_ORIGIN_SEARCH_RADIUS_METERS, before, now)
        : null);
    twoTransferRows = fastest ? [fastest] : [];
  } else if (simpler.length > 0) {
    twoTransferRows = [];
  }

  if (twoTransferRows.length > 0) {
    for (const row of twoTransferRows.slice(0, 2)) {
      if (!row.leg3_route_id || !row.leg3_route_short_name || !row.xfer2_board_stop_id || !row.xfer2_alight_stop_id) {
        continue;
      }
      const leg1Dir: 0 | 1 = Number(row.leg1_direction_id) === 1 ? 1 : 0;
      const leg2Dir: 0 | 1 = Number(row.leg2_direction_id) === 1 ? 1 : 0;
      const leg3Dir: 0 | 1 = Number(row.leg3_direction_id) === 1 ? 1 : 0;

      const [leg1Stops, leg2Stops, leg3Stops, leg1Resolved, leg2State, leg3State] = await Promise.all([
        getDirectionStops(row.leg1_route_id, leg1Dir),
        getDirectionStops(row.leg2_route_id, leg2Dir),
        getDirectionStops(row.leg3_route_id, leg3Dir),
        resolveRouteLiveState(row.leg1_route_id, leg1Dir, allowColdBootstrap),
        redisService.getBusState(row.leg2_route_id, leg2Dir),
        redisService.getBusState(row.leg3_route_id, leg3Dir)
      ]);
      const leg1State = leg1Resolved.state;

      const originDistMeters = Math.round(
        haversineDistanceMeters(userLocation.lat, userLocation.lon, row.origin_lat, row.origin_lon)
      );
      const walkToOriginMin = calculateWalkMinutes(originDistMeters);
      const destDistMeters = Math.round(
        haversineDistanceMeters(destination.lat, destination.lon, row.dest_lat, row.dest_lon)
      );
      const walkToDestMin = calculateWalkMinutes(destDistMeters);

      const leg1Bus = buildBusInfoForStop(
        leg1Stops,
        leg1State,
        row.origin_stop_sequence,
        row.origin_lat,
        row.origin_lon,
        leg1Dir,
        walkToOriginMin,
        row.leg1_route_id,
        now
      );
      if (!leg1Bus) {
        noteNextService(
          row.leg1_route_id,
          leg1Dir,
          row.origin_stop_sequence,
          row.leg1_route_short_name,
          { stop_name: row.origin_stop_name, stop_name_he: row.origin_stop_name_he }
        );
        continue;
      }
      const leg1Board = Math.max(leg1Bus.etaMinutes, walkToOriginMin);

      const leg1DistKm =
        haversineDistanceMeters(row.origin_lat, row.origin_lon, row.xfer1_alight_lat, row.xfer1_alight_lon) / 1000;
      const leg2DistKm =
        haversineDistanceMeters(
          row.xfer1_board_lat,
          row.xfer1_board_lon,
          row.xfer2_alight_lat ?? row.dest_lat,
          row.xfer2_alight_lon ?? row.dest_lon
        ) / 1000;
      const leg3DistKm =
        haversineDistanceMeters(
          row.xfer2_board_lat ?? row.xfer1_board_lat,
          row.xfer2_board_lon ?? row.xfer1_board_lon,
          row.dest_lat,
          row.dest_lon
        ) / 1000;

      const leg1RideMin =
        scheduleService.getScheduledRideDuration(
          row.leg1_route_id,
          leg1Dir,
          row.origin_stop_sequence,
          row.xfer1_alight_stop_sequence
        ) ??
        Math.max(
          2,
          Math.round(Math.max(1, row.leg1_stops_between) * MINUTES_PER_STOP_AVG),
          leg1DistKm > 15 ? Math.round(leg1DistKm * 0.85) : 0
        );
      const arriveHub1Min = leg1Board + leg1RideMin;
      const walk1Min = calculateTransferWalkMinutes(row.xfer1_walk_meters);
      const minBoard2Min = arriveHub1Min + walk1Min + 1;

      const leg2Bus = buildBusInfoForStop(
        leg2Stops,
        leg2State,
        row.xfer1_board_stop_sequence,
        row.xfer1_board_lat,
        row.xfer1_board_lon,
        leg2Dir,
        minBoard2Min,
        row.leg2_route_id,
        now
      );
      if (!leg2Bus) {
        connectionMissed = true;
        continue;
      }
      const wait1Min = Math.max(walk1Min + 1, leg2Bus.etaMinutes - arriveHub1Min);
      const board2Min = arriveHub1Min + wait1Min;

      const leg2RideMin =
        scheduleService.getScheduledRideDuration(
          row.leg2_route_id,
          leg2Dir,
          row.xfer1_board_stop_sequence,
          row.xfer2_alight_stop_sequence ?? row.dest_stop_sequence
        ) ??
        Math.max(
          3,
          Math.round(Math.max(1, row.leg2_stops_between) * MINUTES_PER_STOP_AVG),
          leg2DistKm > 15 ? Math.round(leg2DistKm * 0.85) : 0
        );
      const arriveHub2Min = board2Min + leg2RideMin;
      const walk2Min = calculateTransferWalkMinutes(row.xfer2_walk_meters);
      const minBoard3Min = arriveHub2Min + walk2Min + 1;

      const leg3Bus = buildBusInfoForStop(
        leg3Stops,
        leg3State,
        row.xfer2_board_stop_sequence ?? 1,
        row.xfer2_board_lat ?? row.dest_lat,
        row.xfer2_board_lon ?? row.dest_lon,
        leg3Dir,
        minBoard3Min,
        row.leg3_route_id,
        now
      );
      if (!leg3Bus) {
        connectionMissed = true;
        continue;
      }
      const wait2Min = Math.max(walk2Min + 1, leg3Bus.etaMinutes - arriveHub2Min);
      const board3Min = arriveHub2Min + wait2Min;

      const leg3RideMin =
        scheduleService.getScheduledRideDuration(
          row.leg3_route_id,
          leg3Dir,
          row.xfer2_board_stop_sequence ?? 1,
          row.dest_stop_sequence
        ) ??
        Math.max(
          2,
          Math.round(Math.max(1, row.leg3_stops_between) * MINUTES_PER_STOP_AVG),
          leg3DistKm > 15 ? Math.round(leg3DistKm * 0.85) : 0
        );
      const totalMin = board3Min + leg3RideMin + walkToDestMin;
      const arrivalDate = new Date(now.getTime() + totalMin * 60_000);

      const board1Time = formatTimeHHMM(new Date(now.getTime() + leg1Board * 60_000));
      const board2Time = formatTimeHHMM(new Date(now.getTime() + board2Min * 60_000));
      const board3Time = formatTimeHHMM(new Date(now.getTime() + board3Min * 60_000));

      const leg1Timeline = await buildLegTimelineSlice(
        row.leg1_route_id,
        leg1Dir,
        row.origin_stop_sequence,
        row.xfer1_alight_stop_sequence,
        leg1Bus.busInfo.current_stop_sequence,
        getDirectionStops
      );
      const leg2Timeline = await buildLegTimelineSlice(
        row.leg2_route_id,
        leg2Dir,
        row.xfer1_board_stop_sequence,
        row.xfer2_alight_stop_sequence ?? row.dest_stop_sequence,
        leg2Bus.busInfo.current_stop_sequence,
        getDirectionStops
      );
      const leg3Timeline = await buildLegTimelineSlice(
        row.leg3_route_id,
        leg3Dir,
        row.xfer2_board_stop_sequence ?? 1,
        row.dest_stop_sequence,
        leg3Bus.busInfo.current_stop_sequence,
        getDirectionStops
      );

      const legs: TripLeg[] = [
        {
          leg_type: 'BOARD_AND_RIDE',
          line_number: row.leg1_route_short_name,
          route_id: row.leg1_route_id,
          direction_id: leg1Dir,
          board_stop: {
            stop_id: row.origin_stop_id,
            stop_code: row.origin_stop_code,
            stop_name: row.origin_stop_name,
            stop_name_he: row.origin_stop_name_he,
            stop_sequence: row.origin_stop_sequence,
            eta_minutes: leg1Board,
            scheduled_time: board1Time,
            eta_source: leg1Bus.busInfo.eta_source,
            lat: row.origin_lat,
            lon: row.origin_lon
          },
          alight_stop: {
            stop_id: row.xfer1_alight_stop_id,
            stop_code: row.xfer1_alight_stop_code,
            stop_name: row.xfer1_alight_stop_name,
            stop_name_he: row.xfer1_alight_stop_name_he,
            stop_sequence: row.xfer1_alight_stop_sequence,
            stops_count: row.leg1_stops_between,
            lat: row.xfer1_alight_lat,
            lon: row.xfer1_alight_lon
          },
          ride_duration_min: leg1RideMin,
          timeline_stops: sliceTimelineStopsForLeg(
            leg1Timeline,
            row.origin_stop_sequence,
            row.xfer1_alight_stop_sequence
          )
        },
        {
          leg_type: 'TRANSFER',
          line_number: row.leg2_route_short_name,
          route_id: row.leg2_route_id,
          direction_id: leg2Dir,
          board_stop: {
            stop_id: row.xfer1_board_stop_id,
            stop_code: row.xfer1_board_stop_code,
            stop_name: row.xfer1_board_stop_name,
            stop_name_he: row.xfer1_board_stop_name_he,
            stop_sequence: row.xfer1_board_stop_sequence,
            eta_minutes: leg2Bus.etaMinutes,
            scheduled_time: board2Time,
            eta_source: leg2Bus.busInfo.eta_source,
            lat: row.xfer1_board_lat,
            lon: row.xfer1_board_lon
          },
          alight_stop: {
            stop_id: row.xfer2_alight_stop_id ?? row.xfer2_board_stop_id ?? row.dest_stop_id,
            stop_code: row.xfer2_alight_stop_code ?? row.xfer2_board_stop_code ?? row.dest_stop_code,
            stop_name: row.xfer2_alight_stop_name ?? row.xfer2_board_stop_name ?? row.dest_stop_name,
            stop_name_he: row.xfer2_alight_stop_name_he ?? row.xfer2_board_stop_name_he ?? row.dest_stop_name_he,
            stop_sequence: row.xfer2_alight_stop_sequence ?? row.dest_stop_sequence,
            stops_count: row.leg2_stops_between,
            lat: row.xfer2_alight_lat ?? row.xfer2_board_lat ?? row.dest_lat,
            lon: row.xfer2_alight_lon ?? row.xfer2_board_lon ?? row.dest_lon
          },
          transfer_wait_min: wait1Min,
          transfer_walk_meters: row.xfer1_walk_meters,
          ride_duration_min: leg2RideMin,
          timeline_stops: sliceTimelineStopsForLeg(
            leg2Timeline,
            row.xfer1_board_stop_sequence,
            row.xfer2_alight_stop_sequence ?? row.dest_stop_sequence
          )
        },
        {
          leg_type: 'TRANSFER',
          line_number: row.leg3_route_short_name,
          route_id: row.leg3_route_id,
          direction_id: leg3Dir,
          board_stop: {
            stop_id: row.xfer2_board_stop_id,
            stop_code: row.xfer2_board_stop_code ?? row.xfer2_board_stop_id,
            stop_name: row.xfer2_board_stop_name ?? row.xfer2_board_stop_id,
            stop_name_he: row.xfer2_board_stop_name_he ?? row.xfer2_board_stop_name ?? row.xfer2_board_stop_id,
            stop_sequence: row.xfer2_board_stop_sequence ?? 1,
            eta_minutes: leg3Bus.etaMinutes,
            scheduled_time: board3Time,
            eta_source: leg3Bus.busInfo.eta_source,
            lat: row.xfer2_board_lat ?? row.xfer2_alight_lat ?? row.dest_lat,
            lon: row.xfer2_board_lon ?? row.xfer2_alight_lon ?? row.dest_lon
          },
          alight_stop: {
            stop_id: row.dest_stop_id,
            stop_code: row.dest_stop_code,
            stop_name: row.dest_stop_name,
            stop_name_he: row.dest_stop_name_he,
            stop_sequence: row.dest_stop_sequence,
            stops_count: row.leg3_stops_between,
            lat: row.dest_lat,
            lon: row.dest_lon
          },
          transfer_wait_min: wait2Min,
          transfer_walk_meters: row.xfer2_walk_meters,
          ride_duration_min: leg3RideMin,
          timeline_stops: sliceTimelineStopsForLeg(
            leg3Timeline,
            row.xfer2_board_stop_sequence ?? 1,
            row.dest_stop_sequence
          )
        }
      ];

      extraThreeLegOptions.set(
        `${row.leg1_route_id}:${row.leg2_route_id}:${row.leg3_route_id}:${row.dest_stop_id}`,
        legs
      );

      transferCandidates.push({
        rank: 1,
        is_transfer: true,
        route: {
          route_id: row.leg1_route_id,
          short_name: row.leg1_route_short_name,
          long_name: row.leg1_route_long_name,
          direction_id: leg1Dir,
          direction_label: `${row.origin_stop_name} -> ${row.dest_stop_name}`,
          available_directions: []
        },
        origin_stop: {
          stop_id: row.origin_stop_id,
          stop_code: row.origin_stop_code,
          stop_name: row.origin_stop_name,
          stop_name_he: row.origin_stop_name_he,
          stop_sequence: row.origin_stop_sequence,
          lat: row.origin_lat,
          lon: row.origin_lon,
          distance_meters: originDistMeters
        },
        dest_stop: {
          stop_id: row.dest_stop_id,
          stop_code: row.dest_stop_code,
          stop_name: row.dest_stop_name,
          stop_name_he: row.dest_stop_name_he,
          stop_sequence: row.dest_stop_sequence,
          lat: row.dest_lat,
          lon: row.dest_lon,
          distance_meters: destDistMeters
        },
        bus: leg1Bus.busInfo,
        eta_to_boarding_min: leg1Board,
        stops_between: row.leg1_stops_between + row.leg2_stops_between + row.leg3_stops_between,
        ride_duration_min: leg1RideMin + leg2RideMin + leg3RideMin,
        total_arrival_min: totalMin,
        estimated_arrival_time: formatTimeHHMM(arrivalDate),
        walk_to_dest_meters: destDistMeters,
        walk_to_dest_min: walkToDestMin,
        timeline_stops: leg1Timeline,
        transfer_info: {
          alight_stop: {
            stop_id: row.xfer1_alight_stop_id,
            stop_code: row.xfer1_alight_stop_code,
            stop_name: row.xfer1_alight_stop_name,
            stop_name_he: row.xfer1_alight_stop_name_he,
            stop_sequence: row.xfer1_alight_stop_sequence,
            lat: row.xfer1_alight_lat,
            lon: row.xfer1_alight_lon
          },
          board_stop: {
            stop_id: row.xfer1_board_stop_id,
            stop_code: row.xfer1_board_stop_code,
            stop_name: row.xfer1_board_stop_name,
            stop_name_he: row.xfer1_board_stop_name_he,
            stop_sequence: row.xfer1_board_stop_sequence,
            lat: row.xfer1_board_lat,
            lon: row.xfer1_board_lon
          },
          walk_meters: row.xfer1_walk_meters,
          wait_minutes: wait1Min,
          arrive_at_hub_time: formatTimeHHMM(new Date(now.getTime() + arriveHub1Min * 60_000)),
          next_bus_board_time: board2Time,
          instruction_ru: `Пересадки: №${row.leg1_route_short_name} -> №${row.leg2_route_short_name} -> №${row.leg3_route_short_name}`,
          instruction_en: `Transfers: Line ${row.leg1_route_short_name} -> Line ${row.leg2_route_short_name} -> Line ${row.leg3_route_short_name}`,
          instruction_he: `החלפות: קו ${row.leg1_route_short_name} <- קו ${row.leg2_route_short_name} <- קו ${row.leg3_route_short_name}`
        },
        second_leg: {
          route: {
            route_id: row.leg2_route_id,
            short_name: row.leg2_route_short_name,
            long_name: row.leg2_route_long_name,
            direction_id: leg2Dir,
            direction_label: row.xfer2_alight_stop_name ?? row.dest_stop_name,
            available_directions: []
          },
          board_stop: {
            stop_id: row.xfer1_board_stop_id,
            stop_code: row.xfer1_board_stop_code,
            stop_name: row.xfer1_board_stop_name,
            stop_name_he: row.xfer1_board_stop_name_he,
            stop_sequence: row.xfer1_board_stop_sequence,
            lat: row.xfer1_board_lat,
            lon: row.xfer1_board_lon,
            distance_meters: row.xfer1_walk_meters
          },
          alight_stop: {
            stop_id: row.xfer2_alight_stop_id ?? row.dest_stop_id,
            stop_code: row.xfer2_alight_stop_code ?? row.dest_stop_code,
            stop_name: row.xfer2_alight_stop_name ?? row.dest_stop_name,
            stop_name_he: row.xfer2_alight_stop_name_he ?? row.dest_stop_name_he,
            stop_sequence: row.xfer2_alight_stop_sequence ?? row.dest_stop_sequence,
            lat: row.xfer2_alight_lat ?? row.dest_lat,
            lon: row.xfer2_alight_lon ?? row.dest_lon,
            distance_meters: 0
          },
          bus: leg2Bus.busInfo,
          stops_between: row.leg2_stops_between,
          ride_duration_min: leg2RideMin,
          timeline_stops: leg2Timeline
        },
        third_leg: {
          route: {
            route_id: row.leg3_route_id,
            short_name: row.leg3_route_short_name,
            long_name: row.leg3_route_long_name ?? `Line ${row.leg3_route_short_name}`,
            direction_id: leg3Dir,
            direction_label: row.dest_stop_name,
            available_directions: []
          },
          board_stop: {
            stop_id: row.xfer2_board_stop_id,
            stop_code: row.xfer2_board_stop_code ?? row.xfer2_board_stop_id,
            stop_name: row.xfer2_board_stop_name ?? row.xfer2_board_stop_id,
            stop_name_he: row.xfer2_board_stop_name_he ?? row.xfer2_board_stop_name ?? row.xfer2_board_stop_id,
            stop_sequence: row.xfer2_board_stop_sequence ?? 1,
            lat: row.xfer2_board_lat ?? row.dest_lat,
            lon: row.xfer2_board_lon ?? row.dest_lon,
            distance_meters: row.xfer2_walk_meters
          },
          alight_stop: {
            stop_id: row.dest_stop_id,
            stop_code: row.dest_stop_code,
            stop_name: row.dest_stop_name,
            stop_name_he: row.dest_stop_name_he,
            stop_sequence: row.dest_stop_sequence,
            lat: row.dest_lat,
            lon: row.dest_lon,
            distance_meters: 0
          },
          bus: leg3Bus.busInfo,
          stops_between: row.leg3_stops_between,
          ride_duration_min: leg3RideMin,
          timeline_stops: leg3Timeline
        }
      });
    }
  }

  const directRouteIds = new Set(directCandidates.map((o) => o.route.route_id));
  const nonRedundantTransfers = transferCandidates.filter(
    (t) =>
      !directRouteIds.has(t.route.route_id) &&
      (!t.second_leg || !directRouteIds.has(t.second_leg.route.route_id))
  );

  const sortedNonRedundant = [...nonRedundantTransfers].sort(
    compareBusOptionsByDistanceThenTime
  );
  const uniquePairTransfers: RecommendedBusOption[] = [];
  const seenRoutePairs = new Set<string>();
  for (const t of sortedNonRedundant) {
    const pairKey = `${t.route.route_id}:${t.second_leg?.route.route_id ?? ''}`;
    if (!seenRoutePairs.has(pairKey)) {
      seenRoutePairs.add(pairKey);
      uniquePairTransfers.push(t);
    }
  }

  const distinctStopRouteTransfers: RecommendedBusOption[] = [];
  const secondaryTransfers: RecommendedBusOption[] = [];
  const seenStopRoutes = new Set<string>();
  for (const t of uniquePairTransfers) {
    const key = `${t.origin_stop.stop_id}:${t.route.route_id}`;
    if (!seenStopRoutes.has(key)) {
      seenStopRoutes.add(key);
      distinctStopRouteTransfers.push(t);
    } else {
      secondaryTransfers.push(t);
    }
  }

  const directWithinOrigin = directCandidates.filter((d) => isWithinOriginRadius(d));
  const bestDirectArrival =
    directWithinOrigin.length > 0
      ? Math.min(...directWithinOrigin.map((d) => d.total_arrival_min))
      : undefined;

  const rawTransferPool =
    directCandidates.length + distinctStopRouteTransfers.length >= 3
      ? distinctStopRouteTransfers
      : [
          ...distinctStopRouteTransfers,
          ...secondaryTransfers.slice(
            0,
            Math.max(0, 3 - directCandidates.length - distinctStopRouteTransfers.length)
          )
        ];

  const transferPool =
    bestDirectArrival !== undefined
      ? rawTransferPool.filter((t) => t.total_arrival_min <= bestDirectArrival + 12)
      : rawTransferPool;

  // A bus in five hours is not an alternative to a trip that ends in half an hour.
  const reasonable = keepReasonableArrivals([...directCandidates, ...transferPool]);
  const closest = selectTop3MixedOptions(
    directCandidates.filter((o) => reasonable.has(o)),
    transferPool.filter((o) => reasonable.has(o)),
    3
  );
  // The options are chosen by the closest stop, but the fastest trip is always one of them.
  const fastestOption = [...reasonable].sort((a, b) => a.total_arrival_min - b.total_arrival_min)[0];
  const isFastest = (o: RecommendedBusOption): boolean =>
    o.bus === fastestOption.bus && o.total_arrival_min === fastestOption.total_arrival_min;
  const selectedOptions = (
    !fastestOption || closest.some(isFastest) ? closest : [...closest.slice(0, 2), fastestOption]
  )
    .sort((a, b) => a.total_arrival_min - b.total_arrival_min)
    .map((option, i) => ({ ...option, rank: (i + 1) as 1 | 2 | 3 }));
  const best = selectedOptions[0] ?? selectBestSingleOption(directCandidates, transferCandidates);

  if (
    !routePairCacheHit &&
    (unfilteredDirect.length > 0 ||
      unfilteredTransfer.length > 0 ||
      unfilteredTwoTransfer.length > 0)
  ) {
    const directionStopsCache: Record<string, RouteStopCoord[]> = {};
    for (const [k, v] of directionStopsMap.entries()) {
      directionStopsCache[k] = v;
    }

    const cachePayload: CachedRoutePairPayload = {
      cached_at: now.toISOString(),
      direct_matches: unfilteredDirect,
      transfer_matches: unfilteredTransfer,
      two_transfer_matches: unfilteredTwoTransfer,
      direction_stops_cache: directionStopsCache
    };

    await redisService.setCachedRoutePair(pairCacheKey, cachePayload, ROUTE_PAIR_TTL_SECONDS);
  }

  const rawOptionsList =
    selectedOptions.length > 0 ? selectedOptions : best ? [best] : [];
  const recommendedOptions = rawOptionsList.map((opt) => ({
    ...opt,
    timeline_window: buildTimelineWindow(
      opt.timeline_stops,
      opt.origin_stop.stop_sequence,
      opt.bus.current_stop_sequence
    )
  }));
  const primary = recommendedOptions[0] ?? null;
  const tripOptions = buildTripOptions(recommendedOptions, now, extraThreeLegOptions);

  let noVerifiedRoute = false;
  let routingNotice: RoutingNotice | undefined;
  let fallbackHub: UserStopInfo | null = null;
  let noServiceNow: NoServiceInfo | undefined;
  if (recommendedOptions.length === 0 && connectionMissed) {
    const { minutes: _minutes, ...info } = (nextService ?? {}) as NoServiceInfo & { minutes?: number };
    noServiceNow = info;
  } else if (recommendedOptions.length === 0) {
    noVerifiedRoute = true;
    fallbackHub =
      (await supabaseService.findNearestConfirmedHub(userLocation.lat, userLocation.lon)) ??
      (await supabaseService.findNearestConfirmedHub(destination.lat, destination.lon));

    const hubNameRu = fallbackHub ? (fallbackHub.stop_name || fallbackHub.stop_name_he) : 'ближайший транспортный узел';
    const hubNameHe = fallbackHub ? (fallbackHub.stop_name_he || fallbackHub.stop_name) : 'מרכז תחבורה קרוב';
    const hubNameEn = fallbackHub ? (fallbackHub.stop_name || fallbackHub.stop_name_he) : 'nearest transit hub';

    routingNotice = {
      message_ru: `Подтверждённой автобусной связки GTFS до «${destination.place_name}» с текущей точки пока нет в базе. Рекомендуем начать от ближайшего подтверждённого узла: ${hubNameRu}.`,
      message_he: `לא נמצא מסלול אוטובוס מאומת בנתוני GTFS אל "${destination.place_name}". באפשרותך לבדוק קווים מתחנת המרכז הקרובה: ${hubNameHe}.`,
      message_en: `No verified GTFS bus connection to "${destination.place_name}" was found in the database. Nearest confirmed transit hub: ${hubNameEn}.`,
      ...(fallbackHub ? { nearest_confirmed_hub: fallbackHub } : {})
    };
  }

  // Only fetch nearby cafes if there is a long wait (> 10 minutes) at a waiting or transfer point!
  let nearbyOffers: Awaited<ReturnType<typeof fetchRealNearbyCafes>> = [];
  if (primary) {
    if (primary.is_transfer && primary.transfer_info) {
      if (primary.transfer_info.wait_minutes > 10) {
        // Long wait at transfer hub: show cafes around the transfer point
        nearbyOffers = await fetchRealNearbyCafes(
          primary.transfer_info.alight_stop.lat,
          primary.transfer_info.alight_stop.lon
        );
      }
    } else if (primary.eta_to_boarding_min > 10) {
      // Long wait before first bus: show cafes around the origin boarding stop
      nearbyOffers = await fetchRealNearbyCafes(
        primary.origin_stop.lat,
        primary.origin_stop.lon
      );
    }
  }

  const focusPoints: Array<{ lat: number; lon: number }> = [
    userLocation,
    { lat: destination.lat, lon: destination.lon }
  ];
  if (primary) {
    focusPoints.push(
      { lat: primary.bus.lat, lon: primary.bus.lon },
      { lat: primary.origin_stop.lat, lon: primary.origin_stop.lon }
    );
  }
  if (primary?.transfer_info) {
    focusPoints.push({
      lat: primary.transfer_info.alight_stop.lat,
      lon: primary.transfer_info.alight_stop.lon
    });
  }
  if (primary?.second_leg) {
    focusPoints.push({
      lat: primary.second_leg.bus.lat,
      lon: primary.second_leg.bus.lon
    });
  }

  const bbox = computeAspectCorrectedBbox(focusPoints);
  const primaryBusLat = primary?.bus.lat ?? userLocation.lat;
  const primaryBusLon = primary?.bus.lon ?? userLocation.lon;

  return {
    entry_context: entryContext,
    intent_type: 'TRIP_PLANNER',
    ...(noVerifiedRoute ? { no_verified_route: true, routing_notice: routingNotice } : {}),
    ...(noServiceNow ? { no_service_now: noServiceNow } : {}),
    trip_options: tripOptions,
    render_mode: 'interactive',
    updated_at: now.toISOString(),
    cache_hit: routePairCacheHit || anyCacheHit,
    user_location: userLocation,
    destination,
    recommended_options: recommendedOptions,
    route: primary?.route ?? {
      route_id: 'no-verified-route',
      short_name: '—',
      long_name: destination.place_name,
      direction_id: 0,
      direction_label: destination.place_name,
      available_directions: []
    },
    user_stop: primary?.origin_stop ?? fallbackHub ?? {
      stop_id: 'origin-current',
      stop_code: 'GPS',
      stop_name: 'Current Location',
      stop_name_he: 'מיקום נוכחי',
      stop_sequence: 1,
      lat: userLocation.lat,
      lon: userLocation.lon
    },
    nearest_bus: primary?.bus ?? null,
    timeline_stops: primary?.timeline_stops ?? [],
    timeline_window:
      primary?.timeline_window ??
      buildTimelineWindow(
        primary?.timeline_stops ?? [],
        primary?.origin_stop.stop_sequence ?? 1,
        primary?.bus?.current_stop_sequence
      ),
    lite_map: {
      static_image_url: buildStaticMapUrl(
        bbox,
        primary?.route.route_id ?? 'stride-10024',
        primary?.route.direction_id ?? 0
      ),
      bbox,
      bus_projection: projectCoordinatesToBbox(primaryBusLat, primaryBusLon, bbox),
      user_projection: projectCoordinatesToBbox(
        primary?.origin_stop.lat ?? userLocation.lat,
        primary?.origin_stop.lon ?? userLocation.lon,
        bbox
      )
    },
    nearby_offers: nearbyOffers
  };
}
