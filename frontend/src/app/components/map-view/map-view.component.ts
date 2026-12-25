import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  ViewEncapsulation,
  computed,
  effect,
  input,
  viewChild
} from '@angular/core';
import * as L from 'leaflet';
import type {
  LiveBusStatusResponse,
  NearestBusInfo,
  StopTimelineItem,
  TripLeg,
  WidgetLang
} from '../../models/bus.models';
import { distanceText, escapeHtml, etaText, isLive, placeName, stopName, tripChoices } from '../../shared/format';
import { MESSAGES } from '../../shared/i18n';
import { IconComponent } from '../icon/icon.component';

interface LatLon {
  lat: number;
  lon: number;
}

const LEG_COLORS = ['#1668dc', '#b45309', '#0f766e'];

const PIN_PATHS = {
  bus: 'M6 4h12a2 2 0 0 1 2 2v11H4V6a2 2 0 0 1 2-2Zm-2 8h16M7 17v3m10-3v3',
  swap: 'M7 4v15m0 0-3-3m3 3 3-3M17 20V5m0 0-3 3m3-3 3 3',
  flag: 'M6 21V4m0 1h12l-3 4 3 4H6',
  cafe: 'M5 9h12v5a5 5 0 0 1-5 5h-2a5 5 0 0 1-5-5V9Zm12 1h1.500a2.500 2.500 0 0 1 0 5H17'
};

function svg(path: string): string {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
}

function metersBetween(a: LatLon, b: LatLon): number {
  return L.latLng(a.lat, a.lon).distanceTo([b.lat, b.lon]);
}

/** Map of the chosen trip or line. A bus is drawn only where live GPS has seen it. */
@Component({
  selector: 'nb-map-view',
  standalone: true,
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  styleUrls: ['../../../../node_modules/leaflet/dist/leaflet.css', './map-view.component.css'],
  template: `
    <div class="nb-map" dir="ltr">
      <div #host class="nb-map-host"></div>
      <div class="nb-map-tools">
        @if (state().user_location) {
          <button type="button" (click)="showMe()" [attr.aria-label]="t().myLocation" [title]="t().myLocation">
            <nb-icon name="locate" />
          </button>
        }
        <button type="button" (click)="fit()" [attr.aria-label]="t().mapFit" [title]="t().mapFit">
          <nb-icon name="fit" />
        </button>
      </div>
    </div>
  `
})
export class MapViewComponent implements AfterViewInit, OnDestroy {
  readonly state = input.required<LiveBusStatusResponse>();
  readonly lang = input.required<WidgetLang>();
  readonly selectedKey = input<string | null>(null);

  protected readonly t = computed(() => MESSAGES[this.lang()]);
  private readonly host = viewChild.required<ElementRef<HTMLDivElement>>('host');
  private readonly choice = computed(() => {
    const choices = tripChoices(this.state());
    return choices.find((c) => c.key === this.selectedKey()) ?? choices[0] ?? null;
  });

  private map: L.Map | null = null;
  private readonly layer = L.layerGroup();
  private readonly busLayer = L.layerGroup();
  private readonly buses = new Map<string, L.Marker>();
  private bounds = L.latLngBounds([]);
  private fittedKey = '';

  constructor() {
    effect(() => {
      this.state();
      this.lang();
      this.choice();
      this.render();
    });
  }

  ngAfterViewInit(): void {
    const center = this.state().user_location ?? this.state().user_stop;
    this.map = L.map(this.host().nativeElement, {
      center: [center.lat, center.lon],
      zoom: 14,
      zoomControl: false
    });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
    }).addTo(this.map);
    this.layer.addTo(this.map);
    this.busLayer.addTo(this.map);
    this.render();
  }

  ngOnDestroy(): void {
    this.map?.remove();
    this.map = null;
  }

  protected showMe(): void {
    const me = this.state().user_location;
    if (me) this.map?.setView([me.lat, me.lon], 16);
  }

  protected fit(): void {
    if (this.bounds.isValid()) this.map?.fitBounds(this.bounds, { padding: [32, 32], maxZoom: 16 });
  }

  private render(): void {
    if (!this.map) return;
    const state = this.state();
    const choice = this.choice();
    this.layer.clearLayers();
    this.bounds = L.latLngBounds([]);
    const seenBuses = new Set<string>();

    if (choice) {
      choice.trip.legs.forEach((leg, i) => this.drawLeg(leg, i, choice.trip.legs[i - 1]));
      const first = choice.trip.legs[0].board_stop;
      const last = choice.trip.legs.at(-1)!.alight_stop;
      if (state.user_location) this.drawWalk(state.user_location, first);
      if (state.destination) this.drawWalk(last, state.destination);
      const { option } = choice;
      [option, option.second_leg, option.third_leg].forEach((part, i) => {
        if (part) this.drawBus(seenBuses, part.route.route_id, part.route.short_name, part.bus, i);
      });
    } else {
      this.drawStops(state.timeline_stops, 0, state.route.short_name);
      this.extend(state.user_stop);
      this.pin(state.user_stop, 'bus', 'board', this.nameOf(state.user_stop));
      this.drawBus(seenBuses, state.route.route_id, state.route.short_name, state.nearest_bus, 0);
    }

    if (state.destination) {
      this.extend(state.destination);
      this.pin(state.destination, 'flag', 'dest', placeName(state.destination, this.lang()));
    }
    if (state.user_location) {
      this.extend(state.user_location);
      const icon = L.divIcon({ className: 'nb-me', iconSize: [20, 20] });
      this.marker(state.user_location, icon, this.t().mapMe);
    }
    for (const cafe of state.nearby_offers) {
      this.pin(cafe, 'cafe', 'cafe', `${cafe.name} · ${distanceText(cafe.distance_meters, this.lang())}`);
    }

    for (const [key, marker] of this.buses) {
      if (seenBuses.has(key)) continue;
      marker.remove();
      this.buses.delete(key);
    }

    const fitKey = `${choice?.key ?? `${state.route.route_id}:${state.route.direction_id}`}`;
    if (this.fittedKey !== fitKey) {
      this.fittedKey = fitKey;
      this.fit();
    }
  }

  private drawLeg(leg: TripLeg, index: number, previous?: TripLeg): void {
    const from = leg.board_stop.stop_sequence ?? 0;
    const to = leg.alight_stop.stop_sequence ?? Number.MAX_SAFE_INTEGER;
    const stops = (leg.timeline_stops ?? []).filter((s) => s.stop_sequence >= from && s.stop_sequence <= to);
    this.drawStops(stops, index, leg.line_number);
    for (const stop of stops) this.extend(stop);

    const title = previous ? this.t().mapTransfer : this.t().mapBoard;
    this.pin(
      leg.board_stop,
      previous ? 'swap' : 'bus',
      previous ? 'transfer' : 'board',
      `${title} ${leg.line_number} · ${leg.board_stop.scheduled_time} · ${this.nameOf(leg.board_stop)}`
    );
    if (previous) this.drawWalk(previous.alight_stop, leg.board_stop);
  }

  private drawStops(stops: StopTimelineItem[], index: number, line: string): void {
    const color = LEG_COLORS[index % LEG_COLORS.length];
    L.polyline(
      stops.map((s): L.LatLngTuple => [s.lat, s.lon]),
      { color, weight: 5, opacity: 0.9 }
    ).addTo(this.layer);
    for (const stop of stops) {
      L.circleMarker([stop.lat, stop.lon], { radius: 5, color, weight: 2, fillColor: '#fff', fillOpacity: 1 })
        .bindPopup(escapeHtml(`${line} · ${this.nameOf(stop)} · ${stop.stop_code}`))
        .addTo(this.layer);
    }
  }

  private drawWalk(from: Partial<LatLon>, to: Partial<LatLon>): void {
    if (!this.isPoint(from) || !this.isPoint(to) || metersBetween(from, to) < 25) return;
    L.polyline(
      [
        [from.lat, from.lon],
        [to.lat, to.lon]
      ],
      { color: '#475569', weight: 4, dashArray: '1 8' }
    ).addTo(this.layer);
  }

  private drawBus(
    seen: Set<string>,
    routeId: string,
    line: string,
    bus: NearestBusInfo | null,
    index: number
  ): void {
    if (!bus || !isLive(bus)) return;
    const key = `${index}:${routeId}:${line}`;
    seen.add(key);
    const eta = etaText(bus.eta_minutes, this.lang());
    const popup = escapeHtml(`${this.t().line} ${line} · ${eta.value} ${eta.unit}`);
    const existing = this.buses.get(key);
    if (existing) {
      existing.setLatLng([bus.lat, bus.lon]).setPopupContent(popup);
      return;
    }
    const icon = L.divIcon({
      className: 'nb-bus',
      html: `<span style="background:${LEG_COLORS[index % LEG_COLORS.length]}">${svg(PIN_PATHS.bus)}${escapeHtml(line)}</span>`,
      iconSize: [0, 0]
    });
    this.buses.set(
      key,
      L.marker([bus.lat, bus.lon], { icon, zIndexOffset: 1000 }).bindPopup(popup).addTo(this.busLayer)
    );
  }

  private pin(at: Partial<LatLon>, icon: keyof typeof PIN_PATHS, kind: string, text: string): void {
    if (!this.isPoint(at)) return;
    this.marker(
      at,
      L.divIcon({ className: `nb-pin nb-pin-${kind}`, html: svg(PIN_PATHS[icon]), iconSize: [32, 32] }),
      text
    );
  }

  private marker(at: LatLon, icon: L.DivIcon, text: string): void {
    L.marker([at.lat, at.lon], { icon, title: text }).bindPopup(escapeHtml(text)).addTo(this.layer);
  }

  private extend(point: Partial<LatLon>): void {
    if (this.isPoint(point)) this.bounds.extend([point.lat, point.lon]);
  }

  private isPoint(point: Partial<LatLon>): point is LatLon {
    return point.lat !== undefined && point.lon !== undefined;
  }

  private nameOf(stop: { stop_name: string; stop_name_he: string }): string {
    return stopName(stop, this.lang());
  }
}
