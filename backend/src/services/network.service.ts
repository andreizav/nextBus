import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import type {
  DirectRouteMatch,
  ResolvedStopOption,
  TransferRouteMatch,
  UserStopInfo
} from '../types/bus.types.js';
import { haversineDistanceMeters } from './eta.service.js';
import { scheduleService } from './schedule.service.js';
import type {
  NearbyLineRpcRow,
  NearbyLineTerminusRow,
  NearestStopRpcRow,
  RouteStopCoord,
  TwoTransferTripMatch
} from './supabase.service.js';

/**
 * The whole bus network of the timetable, kept in memory. It is built by
 * `database/import-gtfs-schedules.ts` from the same feed as the timetable, so stop numbers always
 * match the departure offsets, and a search takes milliseconds instead of seconds in PostGIS.
 */
export interface NetworkFile {
  /** [code, Hebrew name, English name or 0, lat, lon] */
  stops: Array<[string, string, string | 0, number, number]>;
  /** `<route_id>:<direction>` -> [short name, long name, indexes into `stops`] */
  routes: Record<string, [string, string, number[]]>;
}

interface Pattern {
  routeId: string;
  directionId: 0 | 1;
  shortName: string;
  longName: string;
  stops: number[];
}

interface Visit {
  pattern: Pattern;
  /** Position in `pattern.stops`; the stop sequence is one more. */
  at: number;
}

interface Network {
  stops: NetworkFile['stops'];
  patterns: Map<string, Pattern>;
  visits: Visit[][];
  grid: Map<string, number[]>;
  /** Stops within a transfer walk, filled when first needed. */
  transfers: Map<number, NearStop[]>;
}

interface NearStop {
  stop: number;
  meters: number;
}

interface NearVisit extends Visit {
  meters: number;
}

const CELL_DEG = 0.005;
const WALK_METERS_PER_MIN = 75;
const TRANSFER_MARGIN_MIN = 2;
const TRANSFER_WALK_METERS = 300;
const FALLBACK_MIN_PER_STOP = 1.5;
/** Used to order trips that have no departure in the coming hours after those that do. */
const NO_DEPARTURE_PENALTY_MIN = 10_000;
const MAX_DIRECT = 12;
const MAX_TRANSFER_PAIRS_TIMED = 250;
const MAX_TRANSFERS = 16;
const MAX_TRANSFERS_PER_FIRST_LEG = 3;
const MAX_END_WALK_METERS = 1100;
const CITY_STATION_RADIUS = 1500;
const HUB_NAME = /מרכזית|מסוף|רכבת|סבידור|חוף הכרמל/;
const HUB_MIN_ROUTES = 8;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let network: Network | null | undefined;

const cellKey = (lat: number, lon: number): string => `${Math.floor(lat / CELL_DEG)}:${Math.floor(lon / CELL_DEG)}`;

function index(file: NetworkFile): Network {
  const grid = new Map<string, number[]>();
  file.stops.forEach(([, , , lat, lon], stop) => {
    const key = cellKey(lat, lon);
    const cell = grid.get(key);
    if (cell) cell.push(stop);
    else grid.set(key, [stop]);
  });
  const patterns = new Map<string, Pattern>();
  const visits: Visit[][] = file.stops.map(() => []);
  for (const [key, [shortName, longName, stops]] of Object.entries(file.routes)) {
    const sep = key.lastIndexOf(':');
    const pattern: Pattern = {
      routeId: key.slice(0, sep),
      directionId: key.slice(sep + 1) === '1' ? 1 : 0,
      shortName,
      longName,
      stops
    };
    patterns.set(key, pattern);
    stops.forEach((stop, at) => visits[stop].push({ pattern, at }));
  }
  return { stops: file.stops, patterns, visits, grid, transfers: new Map() };
}

function getNetwork(): Network | null {
  if (network !== undefined) return network;
  const file = [
    path.resolve(__dirname, '../../data/gtfs-network.json.gz'),
    path.resolve(process.cwd(), 'data/gtfs-network.json.gz')
  ].find((p) => fs.existsSync(p));
  if (!file) {
    console.warn('[Network] gtfs-network.json.gz is missing, searches go to the database');
    network = null;
    return network;
  }
  network = index(JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8')) as NetworkFile);
  return network;
}

export function setNetworkForTests(file: NetworkFile | null | undefined): void {
  network = file ? index(file) : file;
}

function stopsWithin(net: Network, lat: number, lon: number, radius: number): NearStop[] {
  const rows = Math.ceil(radius / (111_320 * CELL_DEG));
  const cols = Math.ceil(radius / (111_320 * Math.cos((lat * Math.PI) / 180) * CELL_DEG));
  const found: NearStop[] = [];
  for (let i = -rows; i <= rows; i++) {
    for (let j = -cols; j <= cols; j++) {
      for (const stop of net.grid.get(cellKey(lat + i * CELL_DEG, lon + j * CELL_DEG)) ?? []) {
        const meters = haversineDistanceMeters(lat, lon, net.stops[stop][3], net.stops[stop][4]);
        if (meters <= radius) found.push({ stop, meters });
      }
    }
  }
  return found.sort((a, b) => a.meters - b.meters);
}

/** For every route and direction, its visits near the point, the closest one first. */
function visitsNear(net: Network, lat: number, lon: number, radius: number): Map<Pattern, NearVisit[]> {
  const result = new Map<Pattern, NearVisit[]>();
  for (const { stop, meters } of stopsWithin(net, lat, lon, radius)) {
    for (const visit of net.visits[stop]) {
      const list = result.get(visit.pattern);
      if (list) list.push({ ...visit, meters });
      else result.set(visit.pattern, [{ ...visit, meters }]);
    }
  }
  return result;
}

function stopFields(net: Network, stop: number) {
  const [code, he, en, lat, lon] = net.stops[stop];
  return { stop_id: `stop-${code}`, stop_code: code, stop_name: en || he, stop_name_he: he, lat, lon };
}

function rideMinutes(pattern: Pattern, from: number, to: number): number {
  return (
    scheduleService.getScheduledRideDuration(pattern.routeId, pattern.directionId, from + 1, to + 1) ??
    (to - from) * FALLBACK_MIN_PER_STOP
  );
}

/** Minutes until the bus, not earlier than the person can be at the stop. */
function boardMinutes(pattern: Pattern, at: number, readyIn: number, now: Date): number | null {
  return (
    scheduleService.getNextScheduledDeparture(pattern.routeId, pattern.directionId, at + 1, now, readyIn)?.etaMinutes ??
    null
  );
}

/** The stop where the earliest bus of the line can still be caught; the closest one if it is the same bus. */
function bestBoarding(pattern: Pattern, boards: NearVisit[], now: Date): NearVisit {
  const last = pattern.stops.length - 1;
  let best = boards[0];
  let earliest = Infinity;
  for (const board of boards) {
    if (board.at >= last) continue;
    const eta = boardMinutes(pattern, board.at, board.meters / WALK_METERS_PER_MIN, now);
    const end = eta === null ? Infinity : eta + rideMinutes(pattern, board.at, last);
    if (end < earliest) {
      best = board;
      earliest = end;
    }
  }
  return best;
}

function nearestVisit(net: Network, pattern: Pattern, lat: number, lon: number): NearVisit {
  let best: NearVisit = { pattern, at: 0, meters: Infinity };
  // Nobody boards at the last stop.
  pattern.stops.slice(0, -1).forEach((stop, at) => {
    const meters = haversineDistanceMeters(lat, lon, net.stops[stop][3], net.stops[stop][4]);
    if (meters < best.meters) best = { pattern, at, meters };
  });
  return best;
}

function matchesNumber(pattern: Pattern, line: string): 'exact' | 'variant' | null {
  const name = pattern.shortName.toLowerCase();
  if (name === line) return 'exact';
  // "82" also finds "82א", but never "825".
  return name.startsWith(line) && !/^\d/.test(name.slice(line.length)) ? 'variant' : null;
}

function patternsByNumber(net: Network, lineNumber: string): Pattern[] {
  const line = lineNumber.trim().toLowerCase();
  if (!line) return [];
  const exact: Pattern[] = [];
  const variants: Pattern[] = [];
  for (const pattern of net.patterns.values()) {
    if (pattern.stops.length < 2) continue;
    const match = matchesNumber(pattern, line);
    if (match === 'exact') exact.push(pattern);
    else if (match === 'variant') variants.push(pattern);
  }
  return [...exact, ...variants];
}

function asResolvedStop(net: Network, { stop, meters }: NearStop): ResolvedStopOption {
  return {
    ...stopFields(net, stop),
    routes_count: new Set(net.visits[stop].map((v) => v.pattern.shortName)).size,
    distance_meters: Math.round(meters)
  };
}

/** A bus ride of a found trip; stops are positions in `pattern.stops`. */
interface Ride {
  pattern: Pattern;
  from: number;
  to: number;
}

interface Label {
  minutes: number;
  /** Null when the stop is reached on foot from the start. */
  ride: Ride | null;
}

/**
 * Earliest arrival with exactly `maxRides` buses: in every round each line that passes a reached
 * stop is followed once, always on the first bus that can be caught.
 */
function fastestRides(
  net: Network,
  starts: NearStop[],
  ends: NearStop[],
  maxRides: number,
  before: number,
  now: Date
): Ride[] | null {
  const nextBus = scheduleService.createDepartureLookup(now);
  const best = new Map<number, number>();
  const endWalk = new Map(ends.map(({ stop, meters }) => [stop, meters / WALK_METERS_PER_MIN]));
  let limit = before;
  let reached = new Map<number, Label>();
  for (const { stop, meters } of starts) {
    reached.set(stop, { minutes: meters / WALK_METERS_PER_MIN, ride: null });
  }
  const rounds = [reached];

  for (let round = 1; round <= maxRides; round++) {
    const firstVisit = new Map<Pattern, number>();
    for (const stop of reached.keys()) {
      for (const { pattern, at } of net.visits[stop]) {
        if (at < (firstVisit.get(pattern) ?? pattern.stops.length - 1)) firstVisit.set(pattern, at);
      }
    }
    const next = new Map<number, Label>();
    const margin = round > 1 ? TRANSFER_MARGIN_MIN : 0;
    for (const [pattern, first] of firstVisit) {
      let from = -1;
      let boarded = 0;
      for (let at = first; at < pattern.stops.length; at++) {
        const stop = pattern.stops[at];
        const here = from < 0 ? Infinity : boarded + rideMinutes(pattern, from, at);
        if (here < limit && here < (best.get(stop) ?? Infinity)) {
          best.set(stop, here);
          next.set(stop, { minutes: here, ride: { pattern, from, to: at } });
          const end = endWalk.get(stop);
          if (end !== undefined && round === maxRides) limit = Math.min(limit, here + end);
        }
        const label = reached.get(stop);
        if (label && label.minutes + margin < here && at < pattern.stops.length - 1) {
          const leaves = nextBus(pattern.routeId, pattern.directionId, at + 1, label.minutes + margin);
          if (leaves !== null && leaves < here) {
            from = at;
            boarded = leaves;
          }
        }
      }
    }
    if (round < maxRides) {
      for (const [stop, label] of [...next]) {
        for (const near of transferStops(net, stop)) {
          const minutes = label.minutes + near.meters / WALK_METERS_PER_MIN;
          if (minutes >= limit || minutes >= (best.get(near.stop) ?? Infinity)) continue;
          best.set(near.stop, minutes);
          next.set(near.stop, { minutes, ride: label.ride });
        }
      }
    }
    rounds.push(next);
    reached = next;
  }

  let last: { stop: number; minutes: number } | null = null;
  for (const [stop, walk] of endWalk) {
    const label = rounds[maxRides].get(stop);
    if (label && label.minutes + walk < Math.min(before, last?.minutes ?? Infinity)) {
      last = { stop, minutes: label.minutes + walk };
    }
  }
  if (!last) return null;
  const rides: Ride[] = [];
  let stop = last.stop;
  for (let round = maxRides; round > 0; round--) {
    const { ride } = rounds[round].get(stop)!;
    rides.unshift(ride!);
    stop = ride!.pattern.stops[ride!.from];
  }
  return rides;
}

function transferStops(net: Network, stop: number): NearStop[] {
  let near = net.transfers.get(stop);
  if (!near) {
    near = stopsWithin(net, net.stops[stop][3], net.stops[stop][4], TRANSFER_WALK_METERS).filter((n) => n.stop !== stop);
    net.transfers.set(stop, near);
  }
  return near;
}

interface TimedLeg {
  routeId: string;
  directionId: 0 | 1;
  from: number;
  to: number;
  /** Walk before boarding this leg. */
  walkMeters: number;
}

/** Minutes until arrival at the last stop, or null when a leg has no departure in the coming hours. */
function arrivalMinutes(legs: TimedLeg[], now: Date): number | null {
  let ready = 0;
  for (const [i, leg] of legs.entries()) {
    ready += leg.walkMeters / WALK_METERS_PER_MIN + (i ? TRANSFER_MARGIN_MIN : 0);
    const next = scheduleService.getNextScheduledDeparture(leg.routeId, leg.directionId, leg.from, now, ready);
    if (!next) return null;
    ready =
      next.etaMinutes +
      (scheduleService.getScheduledRideDuration(leg.routeId, leg.directionId, leg.from, leg.to) ??
        (leg.to - leg.from) * FALLBACK_MIN_PER_STOP);
  }
  return ready;
}

export const networkService = {
  isLoaded(): boolean {
    return getNetwork() !== null;
  },

  /** Physical stops around the point, the closest first. */
  stopsNear(lat: number, lon: number, radius: number, limit: number): ResolvedStopOption[] {
    const net = getNetwork();
    if (!net) return [];
    return stopsWithin(net, lat, lon, radius)
      .slice(0, limit)
      .map((s) => asResolvedStop(net, s));
  },

  /** Closest station or terminal that many lines go through. */
  nearestHub(lat: number, lon: number, radius = 30_000): UserStopInfo | null {
    const net = getNetwork();
    if (!net) return null;
    for (const near of stopsWithin(net, lat, lon, radius)) {
      if (!HUB_NAME.test(net.stops[near.stop][1])) continue;
      const stop = asResolvedStop(net, near);
      if (stop.routes_count! >= HUB_MIN_ROUTES) return { ...stop, stop_sequence: 1 };
    }
    return null;
  },

  /** The busiest station near the city centre: where a trip "to the city" ends. */
  cityStation(lat: number, lon: number): ResolvedStopOption | null {
    const net = getNetwork();
    if (!net) return null;
    return (
      stopsWithin(net, lat, lon, CITY_STATION_RADIUS)
        .filter(({ stop }) => HUB_NAME.test(net.stops[stop][1]))
        .map((s) => asResolvedStop(net, s))
        .filter((s) => s.routes_count! >= HUB_MIN_ROUTES)
        .sort((a, b) => b.routes_count! - a.routes_count!)[0] ?? null
    );
  },

  /** The fastest trip with two transfers, if it ends earlier than `before` minutes from now. */
  twoTransferTrip(
    fromLat: number,
    fromLon: number,
    toLat: number,
    toLon: number,
    startRadius: number,
    before = Infinity,
    now = new Date()
  ): TwoTransferTripMatch | null {
    const net = getNetwork();
    if (!net) return null;
    const rides = fastestRides(
      net,
      stopsWithin(net, fromLat, fromLon, startRadius),
      stopsWithin(net, toLat, toLon, MAX_END_WALK_METERS),
      3,
      before,
      now
    );
    if (!rides || new Set(rides.map((r) => r.pattern.routeId)).size < 3) return null;
    const [first, second, third] = rides;
    const at = ({ pattern }: Ride, position: number) => stopFields(net, pattern.stops[position]);
    const from = at(first, first.from);
    const off1 = at(first, first.to);
    const on2 = at(second, second.from);
    const off2 = at(second, second.to);
    const on3 = at(third, third.from);
    const to = at(third, third.to);
    return {
      transfers_count: 2,
      leg1_route_id: first.pattern.routeId,
      leg1_route_short_name: first.pattern.shortName,
      leg1_route_long_name: first.pattern.longName,
      leg1_direction_id: first.pattern.directionId,
      origin_stop_id: from.stop_id,
      origin_stop_code: from.stop_code,
      origin_stop_name: from.stop_name,
      origin_stop_name_he: from.stop_name_he,
      origin_stop_sequence: first.from + 1,
      origin_lat: from.lat,
      origin_lon: from.lon,
      xfer1_alight_stop_id: off1.stop_id,
      xfer1_alight_stop_code: off1.stop_code,
      xfer1_alight_stop_name: off1.stop_name,
      xfer1_alight_stop_name_he: off1.stop_name_he,
      xfer1_alight_stop_sequence: first.to + 1,
      xfer1_alight_lat: off1.lat,
      xfer1_alight_lon: off1.lon,
      leg1_stops_between: first.to - first.from,
      xfer1_walk_meters: Math.round(haversineDistanceMeters(off1.lat, off1.lon, on2.lat, on2.lon)),
      leg2_route_id: second.pattern.routeId,
      leg2_route_short_name: second.pattern.shortName,
      leg2_route_long_name: second.pattern.longName,
      leg2_direction_id: second.pattern.directionId,
      xfer1_board_stop_id: on2.stop_id,
      xfer1_board_stop_code: on2.stop_code,
      xfer1_board_stop_name: on2.stop_name,
      xfer1_board_stop_name_he: on2.stop_name_he,
      xfer1_board_stop_sequence: second.from + 1,
      xfer1_board_lat: on2.lat,
      xfer1_board_lon: on2.lon,
      xfer2_alight_stop_id: off2.stop_id,
      xfer2_alight_stop_code: off2.stop_code,
      xfer2_alight_stop_name: off2.stop_name,
      xfer2_alight_stop_name_he: off2.stop_name_he,
      xfer2_alight_stop_sequence: second.to + 1,
      xfer2_alight_lat: off2.lat,
      xfer2_alight_lon: off2.lon,
      leg2_stops_between: second.to - second.from,
      xfer2_walk_meters: Math.round(haversineDistanceMeters(off2.lat, off2.lon, on3.lat, on3.lon)),
      leg3_route_id: third.pattern.routeId,
      leg3_route_short_name: third.pattern.shortName,
      leg3_route_long_name: third.pattern.longName,
      leg3_direction_id: third.pattern.directionId,
      xfer2_board_stop_id: on3.stop_id,
      xfer2_board_stop_code: on3.stop_code,
      xfer2_board_stop_name: on3.stop_name,
      xfer2_board_stop_name_he: on3.stop_name_he,
      xfer2_board_stop_sequence: third.from + 1,
      xfer2_board_lat: on3.lat,
      xfer2_board_lon: on3.lon,
      dest_stop_id: to.stop_id,
      dest_stop_code: to.stop_code,
      dest_stop_name: to.stop_name,
      dest_stop_name_he: to.stop_name_he,
      dest_stop_sequence: third.to + 1,
      dest_lat: to.lat,
      dest_lon: to.lon,
      leg3_stops_between: third.to - third.from
    };
  },

  /**
   * The stop that is called exactly as the person wrote, anywhere in the country: the whole name
   * goes before one side of a crossing, then the closest one.
   */
  stopNamed(text: string, lat: number, lon: number, radius = 500_000): ResolvedStopOption | null {
    const net = getNetwork();
    const wanted = text.trim().toLowerCase();
    if (!net || wanted.length < 5) return null;
    let side: NearStop | null = null;
    for (const near of stopsWithin(net, lat, lon, radius)) {
      const [, he, en] = net.stops[near.stop];
      const names = [he, (en || '').toLowerCase()];
      if (names.includes(wanted)) return asResolvedStop(net, near);
      if (!side && names.some((name) => name.split('/').some((part) => part.trim() === wanted))) side = near;
    }
    return side && asResolvedStop(net, side);
  },

  /** Stops whose name has all the words, the closest first. */
  stopsWithWords(words: string[], lat: number, lon: number, limit = 6): ResolvedStopOption[] {
    const net = getNetwork();
    const wanted = words.map((w) => w.toLowerCase());
    if (!net || wanted.join('').length < 4) return [];
    const has = (name: string): boolean => {
      const parts = name.split(/[\s,/"'״׳()-]+/);
      return wanted.every((w) => parts.includes(w));
    };
    return stopsWithin(net, lat, lon, 500_000)
      .filter(({ stop }) => has(net.stops[stop][1]) || has((net.stops[stop][2] || '').toLowerCase()))
      .slice(0, limit)
      .map((s) => asResolvedStop(net, s));
  },

  /** Stops around the point whose name contains the text, the busiest first. */
  stopsByName(text: string, lat: number, lon: number, radius: number, limit = 6): ResolvedStopOption[] {
    const net = getNetwork();
    const wanted = text.trim().toLowerCase();
    if (!net || wanted.length < 3) return [];
    const seen = new Set<string>();
    return stopsWithin(net, lat, lon, radius)
      .filter(({ stop }) => {
        const [, he, en] = net.stops[stop];
        return he.includes(wanted) || (en || '').toLowerCase().includes(wanted);
      })
      .map((s) => asResolvedStop(net, s))
      .sort((a, b) => b.routes_count! - a.routes_count!)
      .filter((s) => !seen.has(s.stop_name_he) && seen.add(s.stop_name_he))
      .slice(0, limit);
  },

  transferArrival(m: TransferRouteMatch, now = new Date()): number | null {
    return arrivalMinutes(
      [
        { routeId: m.leg1_route_id, directionId: m.leg1_direction_id, from: m.origin_stop_sequence, to: m.xfer_alight_stop_sequence, walkMeters: 0 },
        { routeId: m.leg2_route_id, directionId: m.leg2_direction_id, from: m.xfer_board_stop_sequence, to: m.dest_stop_sequence, walkMeters: m.transfer_walk_meters_actual }
      ],
      now
    );
  },

  getRoute(routeId: string): { short: string; long: string } | null {
    const net = getNetwork();
    const pattern = net?.patterns.get(`${routeId}:0`) ?? net?.patterns.get(`${routeId}:1`);
    return pattern ? { short: pattern.shortName, long: pattern.longName } : null;
  },

  getDirectionStops(routeId: string, directionId: 0 | 1): RouteStopCoord[] | null {
    const net = getNetwork();
    const pattern = net?.patterns.get(`${routeId}:${directionId}`);
    if (!net || !pattern) return null;
    return pattern.stops.map((stop, at) => ({ ...stopFields(net, stop), stop_sequence: at + 1 }));
  },

  nearestStopForLine(
    lineNumber: string,
    lat: number,
    lon: number,
    directionId?: 0 | 1
  ): NearestStopRpcRow | null {
    const net = getNetwork();
    if (!net) return null;
    const line = lineNumber.trim().toLowerCase();
    const best = patternsByNumber(net, lineNumber)
      .filter((p) => directionId === undefined || p.directionId === directionId)
      .map((p) => nearestVisit(net, p, lat, lon))
      .sort(
        (a, b) =>
          Number(matchesNumber(b.pattern, line) === 'exact') - Number(matchesNumber(a.pattern, line) === 'exact') ||
          a.meters - b.meters
      )[0];
    if (!best) return null;
    const { lat: stop_lat, lon: stop_lon, ...stop } = stopFields(net, best.pattern.stops[best.at]);
    return {
      route_id: best.pattern.routeId,
      direction_id: best.pattern.directionId,
      ...stop,
      stop_sequence: best.at + 1,
      stop_lat,
      stop_lon,
      route_short_name: best.pattern.shortName,
      route_long_name: best.pattern.longName,
      distance_meters: Math.round(best.meters)
    };
  },

  linesByNumber(lineNumber: string, lat: number, lon: number, radius: number): NearbyLineRpcRow[] {
    const net = getNetwork();
    if (!net) return [];
    return patternsByNumber(net, lineNumber)
      .map((p) => nearestVisit(net, p, lat, lon))
      .filter((v) => v.meters <= radius)
      .sort((a, b) => a.meters - b.meters)
      .map(({ pattern, at, meters }) => {
        const near = stopFields(net, pattern.stops[at]);
        return {
          route_id: pattern.routeId,
          line_number: pattern.shortName,
          route_long_name: pattern.longName,
          direction_id: pattern.directionId,
          origin_he: net.stops[pattern.stops[0]][1],
          destination_he: net.stops[pattern.stops.at(-1)!][1],
          nearest_stop_id: near.stop_id,
          nearest_stop_code: near.stop_code,
          nearest_stop_name: near.stop_name,
          nearest_stop_name_he: near.stop_name_he,
          nearest_stop_sequence: at + 1,
          stop_lat: near.lat,
          stop_lon: near.lon,
          distance_meters: Math.round(meters)
        };
      });
  },

  /** Lines at the closest stops; a line that runs in the coming hours goes before one that does not. */
  nearbyLines(lat: number, lon: number, radius: number, maxLines: number, now = new Date()): NearbyLineTerminusRow[] {
    const net = getNetwork();
    if (!net) return [];
    const rows: Array<{ visit: NearVisit; eta: number | null }> = [];
    for (const [pattern, near] of visitsNear(net, lat, lon, radius)) {
      const visit = near.find((v) => v.at < pattern.stops.length - 1);
      if (visit) rows.push({ visit, eta: boardMinutes(pattern, visit.at, 0, now) });
    }
    rows.sort(
      (a, b) => Number(a.eta === null) - Number(b.eta === null) || a.visit.meters - b.visit.meters || a.eta! - b.eta!
    );
    // Variants of one line to the same place are one row for the passenger.
    const seen = new Set<string>();
    return rows
      .filter(({ visit: { pattern } }) => {
        const key = `${pattern.shortName}>${pattern.stops.at(-1)}`;
        return !seen.has(key) && seen.add(key);
      })
      .slice(0, maxLines)
      .map(({ visit: { pattern, at, meters } }) => {
        const near = stopFields(net, pattern.stops[at]);
        const last = stopFields(net, pattern.stops.at(-1)!);
        return {
          route_id: pattern.routeId,
          line_number: pattern.shortName,
          route_long_name: pattern.longName,
          direction_id: pattern.directionId,
          nearest_stop_id: near.stop_id,
          nearest_stop_code: near.stop_code,
          nearest_stop_name: near.stop_name,
          nearest_stop_name_he: near.stop_name_he,
          nearest_stop_sequence: at + 1,
          stop_lat: near.lat,
          stop_lon: near.lon,
          distance_meters: Math.round(meters),
          destination_name: last.stop_name,
          destination_he: last.stop_name_he
        };
      });
  },

  /** Direct buses, the earliest arrival first. */
  directTrips(
    fromLat: number,
    fromLon: number,
    toLat: number,
    toLon: number,
    radius: number,
    now = new Date()
  ): DirectRouteMatch[] {
    const net = getNetwork();
    if (!net) return [];
    const trip = haversineDistanceMeters(fromLat, fromLon, toLat, toLon);
    const starts = visitsNear(net, fromLat, fromLon, Math.min(radius, trip));
    const ends = visitsNear(net, toLat, toLon, Math.min(radius, trip));
    const found: Array<{ cost: number; board: NearVisit; alight: NearVisit }> = [];
    for (const [pattern, boards] of starts) {
      let best: (typeof found)[number] | null = null;
      for (const board of boards) {
        for (const alight of ends.get(pattern) ?? []) {
          if (alight.at <= board.at) continue;
          const walk = board.meters / WALK_METERS_PER_MIN;
          const wait = boardMinutes(pattern, board.at, walk, now) ?? NO_DEPARTURE_PENALTY_MIN;
          const cost = wait + rideMinutes(pattern, board.at, alight.at) + alight.meters / WALK_METERS_PER_MIN;
          // A shorter walk is worth a few minutes.
          const score = cost + walk;
          if (!best || score < best.cost) best = { cost: score, board, alight };
        }
      }
      if (best) found.push(best);
    }
    return found
      .sort((a, b) => a.cost - b.cost)
      .slice(0, MAX_DIRECT)
      .map(({ board, alight }) => {
        const { pattern } = board;
        const from = stopFields(net, pattern.stops[board.at]);
        const to = stopFields(net, pattern.stops[alight.at]);
        return {
          route_id: pattern.routeId,
          route_short_name: pattern.shortName,
          route_long_name: pattern.longName,
          direction_id: pattern.directionId,
          origin_stop_id: from.stop_id,
          origin_stop_code: from.stop_code,
          origin_stop_name: from.stop_name,
          origin_stop_name_he: from.stop_name_he,
          origin_stop_sequence: board.at + 1,
          origin_lat: from.lat,
          origin_lon: from.lon,
          dest_stop_id: to.stop_id,
          dest_stop_code: to.stop_code,
          dest_stop_name: to.stop_name,
          dest_stop_name_he: to.stop_name_he,
          dest_stop_sequence: alight.at + 1,
          dest_lat: to.lat,
          dest_lon: to.lon,
          stops_between: alight.at - board.at
        };
      });
  },

  /** Trips with one transfer, the earliest arrival first. */
  transferTrips(
    fromLat: number,
    fromLon: number,
    toLat: number,
    toLon: number,
    radius: number,
    transferWalk: number,
    now = new Date()
  ): TransferRouteMatch[] {
    const net = getNetwork();
    if (!net) return [];
    const starts = visitsNear(net, fromLat, fromLon, radius);
    const ends = visitsNear(net, toLat, toLon, radius);

    // Stops from which a second bus reaches the destination without a transfer.
    const second = new Map<number, Array<{ board: Visit; alight: NearVisit }>>();
    for (const [pattern, alights] of ends) {
      const alight = alights[0];
      for (let at = 0; at < alight.at; at++) {
        const stop = pattern.stops[at];
        const list = second.get(stop);
        if (list) list.push({ board: { pattern, at }, alight });
        else second.set(stop, [{ board: { pattern, at }, alight }]);
      }
    }

    interface Pair {
      cost: number;
      board: NearVisit;
      change: number;
      walk: number;
      next: Visit;
      alight: NearVisit;
    }
    const near = new Map<number, NearStop[]>();
    const pairs = new Map<Pattern, Map<Pattern, Pair>>();
    for (const [pattern, boards] of starts) {
      const board = bestBoarding(pattern, boards, now);
      // This bus already goes to the destination: no reason to leave it.
      if ((ends.get(pattern)?.[0].at ?? -1) > board.at) continue;
      const byNext = new Map<Pattern, Pair>();
      for (let change = board.at + 1; change < pattern.stops.length; change++) {
        const stop = pattern.stops[change];
        let around = near.get(stop);
        if (!around) {
          around = stopsWithin(net, net.stops[stop][3], net.stops[stop][4], transferWalk);
          near.set(stop, around);
        }
        const ride = rideMinutes(pattern, board.at, change);
        for (const { stop: nextStop, meters } of around) {
          for (const { board: next, alight } of second.get(nextStop) ?? []) {
            if (next.pattern.routeId === pattern.routeId) {
              continue;
            }
            const cost =
              ride +
              rideMinutes(next.pattern, next.at, alight.at) +
              // Walking between stops is less pleasant than riding for the same time.
              (2 * meters) / WALK_METERS_PER_MIN;
            const known = byNext.get(next.pattern);
            if (!known || cost < known.cost) {
              byNext.set(next.pattern, { cost, board, change, walk: meters, next, alight });
            }
          }
        }
      }
      if (byNext.size) pairs.set(pattern, byNext);
    }

    const timed = [...pairs.values()]
      .flatMap((byNext) => [...byNext.values()])
      .map((pair) => ({
        pair,
        cost: pair.cost + (pair.board.meters + pair.alight.meters) / WALK_METERS_PER_MIN
      }))
      .sort((a, b) => a.cost - b.cost)
      .slice(0, MAX_TRANSFER_PAIRS_TIMED)
      .map(({ pair, cost }) => {
        const { board, next, alight, change, walk } = pair;
        const boardIn = boardMinutes(board.pattern, board.at, board.meters / WALK_METERS_PER_MIN, now);
        if (boardIn === null) return { pair, arrival: NO_DEPARTURE_PENALTY_MIN + cost };
        const ready =
          boardIn +
          rideMinutes(board.pattern, board.at, change) +
          walk / WALK_METERS_PER_MIN +
          TRANSFER_MARGIN_MIN;
        const nextIn = boardMinutes(next.pattern, next.at, ready, now);
        if (nextIn === null) return { pair, arrival: NO_DEPARTURE_PENALTY_MIN + cost };
        return {
          pair,
          arrival:
            nextIn + rideMinutes(next.pattern, next.at, alight.at) + (alight.meters + board.meters) / WALK_METERS_PER_MIN
        };
      })
      .sort((a, b) => a.arrival - b.arrival);

    const perFirstLeg = new Map<string, number>();
    return timed
      .filter(({ pair }) => {
        const used = perFirstLeg.get(pair.board.pattern.shortName) ?? 0;
        perFirstLeg.set(pair.board.pattern.shortName, used + 1);
        return used < MAX_TRANSFERS_PER_FIRST_LEG;
      })
      .slice(0, MAX_TRANSFERS)
      .map(({ pair: { board, change, walk, next, alight } }) => {
        const first = board.pattern;
        const from = stopFields(net, first.stops[board.at]);
        const off = stopFields(net, first.stops[change]);
        const on = stopFields(net, next.pattern.stops[next.at]);
        const to = stopFields(net, next.pattern.stops[alight.at]);
        return {
          leg1_route_id: first.routeId,
          leg1_route_short_name: first.shortName,
          leg1_route_long_name: first.longName,
          leg1_direction_id: first.directionId,
          origin_stop_id: from.stop_id,
          origin_stop_code: from.stop_code,
          origin_stop_name: from.stop_name,
          origin_stop_name_he: from.stop_name_he,
          origin_stop_sequence: board.at + 1,
          origin_lat: from.lat,
          origin_lon: from.lon,
          xfer_alight_stop_id: off.stop_id,
          xfer_alight_stop_code: off.stop_code,
          xfer_alight_stop_name: off.stop_name,
          xfer_alight_stop_name_he: off.stop_name_he,
          xfer_alight_stop_sequence: change + 1,
          xfer_alight_lat: off.lat,
          xfer_alight_lon: off.lon,
          leg1_stops_between: change - board.at,
          transfer_walk_meters_actual: Math.round(walk),
          leg2_route_id: next.pattern.routeId,
          leg2_route_short_name: next.pattern.shortName,
          leg2_route_long_name: next.pattern.longName,
          leg2_direction_id: next.pattern.directionId,
          xfer_board_stop_id: on.stop_id,
          xfer_board_stop_code: on.stop_code,
          xfer_board_stop_name: on.stop_name,
          xfer_board_stop_name_he: on.stop_name_he,
          xfer_board_stop_sequence: next.at + 1,
          xfer_board_lat: on.lat,
          xfer_board_lon: on.lon,
          dest_stop_id: to.stop_id,
          dest_stop_code: to.stop_code,
          dest_stop_name: to.stop_name,
          dest_stop_name_he: to.stop_name_he,
          dest_stop_sequence: alight.at + 1,
          dest_lat: to.lat,
          dest_lon: to.lon,
          leg2_stops_between: alight.at - next.at
        };
      });
  }
};
