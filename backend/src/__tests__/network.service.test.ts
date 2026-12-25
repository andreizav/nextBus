import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { networkService, setNetworkForTests, type NetworkFile } from '../services/network.service.js';
import { clearScheduleOverrideForTests, setScheduleOverrideForTests } from '../services/schedule.service.js';

// Stops go north from Haifa, about 1.1 km apart; stop 5 is across the street from stop 2.
const at = (i: number): [number, number] => [32.8 + i * 0.01, 35];
const NETWORK: NetworkFile = {
  stops: [
    ['100', 'הרצל', 'Herzl', ...at(0)],
    ['101', 'ביאליק', 'Bialik', ...at(1)],
    ['102', 'תחנה מרכזית', 'Central Station', ...at(2)],
    ['103', 'הנמל', 0, ...at(3)],
    ['104', 'החוף', 'Beach', ...at(4)],
    ['105', 'תחנה מרכזית/רציפים', 'Central Station/Platforms', at(2)[0], 35.001]
  ],
  routes: {
    'gtfs-1:0': ['10', 'line 10', [0, 1, 2]],
    'gtfs-1:1': ['10', 'line 10 back', [2, 1, 0]],
    'gtfs-2:0': ['20', 'line 20', [5, 3, 4]],
    'gtfs-3:0': ['20א', 'line 20a', [5, 3, 4]],
    'gtfs-4:0': ['200', 'line 200', [0, 1]]
  }
};
const everyDay = (departures: number[], o: number[]) => ({ w: departures, f: departures, s: departures, o });
// Sunday 27 Dec 2026, 08:00 in Israel.
const NOW = new Date('2026-12-27T06:00:00Z');

describe('networkService', () => {
  beforeEach(() => {
    setNetworkForTests(NETWORK);
    setScheduleOverrideForTests(
      new Map([
        ['gtfs-1:0', everyDay([490], [0, 5, 10])],
        ['gtfs-1:1', everyDay([500], [0, 5, 10])],
        ['gtfs-2:0', everyDay([495, 510], [0, 5, 10])],
        ['gtfs-3:0', { ...everyDay([], [0, 5, 10]), f: [600] }],
        ['gtfs-4:0', everyDay([520], [0, 5])]
      ])
    );
  });

  afterEach(() => {
    setNetworkForTests(undefined);
    clearScheduleOverrideForTests();
  });

  it('numbers the stops of a direction and uses the Hebrew name when there is no English one', () => {
    const stops = networkService.getDirectionStops('gtfs-2', 0)!;
    expect(stops.map((s) => s.stop_sequence)).toEqual([1, 2, 3]);
    expect(stops[1]).toMatchObject({ stop_id: 'stop-103', stop_name: 'הנמל', stop_name_he: 'הנמל' });
    expect(networkService.getDirectionStops('unknown', 0)).toBeNull();
  });

  it('finds a direct bus only in the direction in which it goes', () => {
    const there = networkService.directTrips(...at(0), ...at(2), 300, NOW);
    expect(there.map((m) => [m.route_id, m.direction_id, m.stops_between])).toContainEqual(['gtfs-1', 0, 2]);
    expect(there.some((m) => m.direction_id === 1)).toBe(false);
  });

  it('joins two lines by a short walk and puts the pair that runs now first', () => {
    const [first, second] = networkService.transferTrips(...at(0), ...at(4), 300, 300, NOW);
    expect(first).toMatchObject({
      leg1_route_id: 'gtfs-1',
      xfer_alight_stop_id: 'stop-102',
      xfer_board_stop_id: 'stop-105',
      leg2_route_id: 'gtfs-2',
      dest_stop_id: 'stop-104'
    });
    // 08:10 + 10 min ride, the 08:15 bus is missed, 08:30 + 10 min ride = 40 min from now.
    expect(networkService.transferArrival(first, NOW)).toBe(40);
    expect(second.leg2_route_id).toBe('gtfs-3');
    expect(networkService.transferArrival(second, NOW)).toBeNull();
  });

  it('finds the fastest trip with two transfers, on buses that can really be caught', () => {
    setNetworkForTests({
      ...NETWORK,
      routes: {
        'a:0': ['1', 'to the station', [0, 1, 2]],
        'b:0': ['480', 'express', [5, 3]],
        'c:0': ['7', 'last part', [3, 4]],
        'd:0': ['8', 'slower last part', [3, 4]]
      }
    });
    setScheduleOverrideForTests(
      new Map([
        ['a:0', everyDay([490], [0, 5, 10])], // 08:10 - 08:20
        ['b:0', everyDay([495, 510], [0, 20])], // 08:15 is missed, 08:30 - 08:50
        ['c:0', everyDay([525, 540], [0, 5])], // 08:45 is missed, 09:00 - 09:05
        ['d:0', everyDay([550], [0, 5])]
      ])
    );
    const trip = networkService.twoTransferTrip(...at(0), ...at(4), 300, Infinity, NOW)!;
    expect(trip).toMatchObject({
      transfers_count: 2,
      leg1_route_id: 'a',
      xfer1_alight_stop_id: 'stop-102',
      xfer1_board_stop_id: 'stop-105',
      leg2_route_id: 'b',
      xfer2_board_stop_id: 'stop-103',
      leg3_route_id: 'c',
      dest_stop_id: 'stop-104'
    });
    // It ends 65 minutes from now, so it does not beat a trip of 65 minutes.
    expect(networkService.twoTransferTrip(...at(0), ...at(4), 300, 65, NOW)).toBeNull();
    expect(networkService.twoTransferTrip(...at(0), ...at(4), 300, 66, NOW)).not.toBeNull();
    expect(networkService.twoTransferTrip(...at(4), ...at(0), 300, Infinity, NOW)).toBeNull();
  });

  it('finds a line by number with its letter variants but not longer numbers', () => {
    const lines = networkService.linesByNumber('20', ...at(2), 500).map((l) => l.line_number);
    expect(lines).toEqual(['20', '20א']);
    expect(networkService.nearestStopForLine('999', ...at(0))).toBeNull();
  });

  it('lists lines that run in the coming hours before those that do not', () => {
    const lines = networkService.nearbyLines(...at(2), 300, 8, NOW).map((l) => l.line_number);
    expect(lines).toEqual(['10', '20', '20א']);
  });

  it('finds a place by its full name, not by one common word', () => {
    expect(networkService.stopNamed('Central Station', ...at(0))?.stop_id).toBe('stop-102');
    expect(networkService.stopNamed('platforms', ...at(0))?.stop_id).toBe('stop-105');
    expect(networkService.stopNamed('Central', ...at(0))).toBeNull();
    const words = networkService.stopsWithWords(['station', 'central'], ...at(4)).map((s) => s.stop_id);
    expect(words.sort()).toEqual(['stop-102', 'stop-105']);
    expect(networkService.stopsWithWords(['cent'], ...at(0))).toEqual([]);
  });

  it('finds stops by a part of the name in both languages', () => {
    expect(networkService.stopsByName('herzl', ...at(1), 5000)[0].stop_id).toBe('stop-100');
    expect(networkService.stopsByName('הרצל', ...at(1), 5000)[0].stop_id).toBe('stop-100');
    expect(networkService.stopsByName('herzl', 31, 35, 5000)).toEqual([]);
  });
});
