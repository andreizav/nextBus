import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  OnInit,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked
} from '@angular/core';
import type {
  EntryContext,
  GeocodedDestination,
  LineCandidate,
  LiveBusStatusResponse,
  LocalLineSuggestion,
  ResolvedStopOption,
  ReturningRouteSuggestion,
  UserStopInfo,
  WidgetLang
} from '../../models/bus.models';
import { Coords, LocationService } from '../../services/location.service';
import { HttpError, SearchRequest, TransitApiService } from '../../services/transit-api.service';
import { cityName } from '../../shared/cities';
import { cleanPlaceName, dayTimeText, distanceText, placeName, stopName } from '../../shared/format';
import { MESSAGES, SUPPORTED_LANGS, detectLang, isRtl, saveLang } from '../../shared/i18n';
import { saveLines, savedLines, visitorId } from '../../shared/visitor';
import { DataSourcesFooterComponent } from '../data-sources-footer/data-sources-footer.component';
import { HomeViewComponent } from '../home-view/home-view.component';
import { IconComponent } from '../icon/icon.component';
import { LineViewComponent } from '../line-view/line-view.component';
import { MapViewComponent } from '../map-view/map-view.component';
import { SearchBarComponent } from '../search-bar/search-bar.component';
import { TripViewComponent } from '../trip-view/trip-view.component';

const POLL_MS = 15_000;
const HOME_POLL_MS = 30_000;
/** The server warms live data for nearby lines after the first answer. */
const WARM_UP_MS = 5_000;
const LOCATION_WAIT_MS = 4_000;
/** Start of a search when the location is unknown; the screen says so. */
const DEFAULT_ORIGIN: Coords = { lat: 32.7895, lon: 34.964 };

type Failure = 'offline' | 'server' | 'no-place';

function numberParam(params: URLSearchParams, name: string): number | null {
  const raw = params.get(name);
  return raw && Number.isFinite(Number(raw)) ? Number(raw) : null;
}

@Component({
  selector: 'nb-next-bus-widget',
  standalone: true,
  imports: [
    DataSourcesFooterComponent,
    HomeViewComponent,
    IconComponent,
    LineViewComponent,
    MapViewComponent,
    SearchBarComponent,
    TripViewComponent
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './next-bus-widget.component.html',
  styleUrl: './next-bus-widget.component.css',
  host: { '[attr.dir]': 'rtl() ? "rtl" : "ltr"', '[attr.lang]': 'lang()', '[class.embedded]': 'embedded()' }
})
export class NextBusWidgetComponent implements OnInit {
  private readonly api = inject(TransitApiService);
  private readonly location = inject(LocationService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly params = new URLSearchParams(window.location.search);

  readonly initialState = input<LiveBusStatusResponse | null>(null);

  protected readonly langs = SUPPORTED_LANGS;
  protected readonly lang = signal<WidgetLang>(detectLang(this.params.get('lang')));
  protected readonly t = computed(() => MESSAGES[this.lang()]);
  protected readonly rtl = computed(() => isRtl(this.lang()));
  protected readonly embedded = signal(false);

  /** Start screen or a result; the result may still be loading or may have failed. */
  protected readonly active = signal(false);
  protected readonly label = signal('');
  protected readonly state = signal<LiveBusStatusResponse | null>(null);
  protected readonly busy = signal(false);
  protected readonly failure = signal<Failure | null>(null);
  protected readonly refreshFailed = signal(false);
  protected readonly tab = signal<'route' | 'map'>('route');
  protected readonly selectedKey = signal<string | null>(null);
  protected readonly reversed = signal(false);

  protected readonly recent = signal<ReturningRouteSuggestion[]>([]);
  protected readonly lines = signal<LocalLineSuggestion[]>([]);
  protected readonly nearbyLoading = signal(true);
  protected readonly nearbyFailure = signal<Failure | null>(null);
  protected readonly locationStatus = this.location.status;
  protected readonly locationDenied = this.location.denied;

  /** Where the trip starts when it is not the place of the person. */
  private readonly origin = signal<Coords | null>(null);
  private readonly destination = signal<GeocodedDestination | null>(null);
  private preferredStopId: string | undefined;
  private direction: 0 | 1 | undefined;
  private userId = '';
  private actionSeq = 0;
  private nearbySeq = 0;
  private polling = false;
  private lastPollAt = 0;
  private visible = true;
  private pushedHistory = false;
  private retryAction: (() => void) | null = null;
  private usedDefaultOrigin = false;

  protected readonly originAssumed = computed(
    () => !this.origin() && !this.location.coords() && this.locationStatus() !== 'locating'
  );
  protected readonly view = computed<'loading' | 'error' | 'no-place' | 'confirm' | 'no-route' | 'no-service' | 'trip' | 'line'>(
    () => {
      const state = this.state();
      if (this.failure()) return this.failure() === 'no-place' ? 'no-place' : 'error';
      if (!state) return 'loading';
      if (state.requires_confirmation) return 'confirm';
      if (state.no_service_now) return 'no-service';
      if (state.no_verified_route) return 'no-route';
      return state.recommended_options?.length ? 'trip' : 'line';
    }
  );
  protected readonly hasMap = computed(() => this.view() === 'trip' || this.view() === 'line');
  protected readonly canReverse = computed(
    () => !!this.destination() && !['confirm', 'error', 'no-place', 'loading'].includes(this.view())
  );
  /** The map marks "you are here" only at the real place of the person. */
  protected readonly mapState = computed(() => {
    const state = this.state()!;
    return this.location.coords() && !this.origin() && !this.reversed()
      ? state
      : { ...state, user_location: undefined };
  });
  protected readonly destinationName = computed(() => {
    if (this.reversed()) return this.originName();
    const dest = this.destination() ?? this.state()?.destination;
    return dest ? placeName(dest, this.lang(), this.label()) : cleanPlaceName(this.label());
  });
  protected readonly streetStops = computed(() => {
    const dest = this.destination();
    return this.reversed() ? [] : (dest?.alternative_street_stops ?? []);
  });
  protected readonly chosenStopId = computed(() => this.destination()?.resolved_stop?.stop_id);
  protected readonly serviceInfo = computed(() => {
    const info = this.state()?.no_service_now;
    if (!info) return null;
    const line = info.line_number ?? this.state()!.route.short_name;
    return {
      text: info.next_departure_at
        ? this.t().noServiceNext(line, dayTimeText(info.next_departure_at, this.lang()))
        : this.t().noServiceUnknown,
      stop: info.stop_name
        ? stopName({ stop_name: info.stop_name, stop_name_he: info.stop_name_he ?? info.stop_name }, this.lang())
        : null
    };
  });
  protected readonly mismatch = computed(() => {
    const state = this.state();
    const here = state?.current_location_summary;
    const asked = state?.proposed_origin;
    if (!here || !asked) return null;
    const lang = this.lang();
    const name = (p: { label: string; stop_name?: string; stop_name_he?: string }) =>
      p.stop_name ? stopName({ stop_name: p.stop_name, stop_name_he: p.stop_name_he ?? p.stop_name }, lang) : p.label;
    return {
      here: here.nearest_stop_name
        ? name({ label: here.label, stop_name: here.nearest_stop_name, stop_name_he: here.nearest_stop_name_he })
        : (cityName(here, lang) ?? here.label),
      asked: cleanPlaceName(name(asked)),
      distance: distanceText(here.distance_to_proposed_meters, lang)
    };
  });
  protected readonly cafes = computed(() =>
    (this.state()?.nearby_offers ?? []).slice(0, 4).map((cafe) => ({
      id: cafe.id,
      name: this.lang() === 'he' || this.lang() === 'ar' ? cafe.name_he || cafe.name : cafe.name,
      distance: distanceText(cafe.distance_meters, this.lang()),
      url: cafe.maps_url
    }))
  );

  constructor() {
    effect(() => {
      if (this.embedded()) return;
      document.documentElement.lang = this.lang();
      document.documentElement.dir = this.rtl() ? 'rtl' : 'ltr';
    });
    // A new place of the person changes what is near them, or fixes a search made without it.
    effect(() => {
      if (!this.location.coords()) return;
      untracked(() => {
        if (!this.active()) void this.loadNearby();
        else if (this.usedDefaultOrigin && !this.origin()) this.retryAction?.();
      });
    });
    effect(() => {
      if (this.locationDenied()) untracked(() => this.nearbyLoading.set(false));
    });
  }

  ngOnInit(): void {
    const injected = this.initialState() ?? window.mcpInitialState ?? window.__NEXTBUS_STATE__ ?? null;
    const embedded =
      !!this.initialState() ||
      !!window.mcpInitialState ||
      injected?.entry_context === 'mcp' ||
      this.params.get('entry_context') === 'mcp';
    this.embedded.set(embedded);
    this.userId = this.params.get('user_id')?.trim() || injected?.user_id?.trim() || (embedded ? '' : visitorId());
    if (this.params.get('mode') === 'interactive' || (embedded && injected?.render_mode === 'interactive')) {
      this.tab.set('map');
    }

    const lat = numberParam(this.params, 'lat');
    const lon = numberParam(this.params, 'lon');
    if (lat !== null && lon !== null) this.location.useFixed({ lat, lon });
    else this.location.locate();

    this.lines.set(embedded ? [] : savedLines());
    this.openFromLink(injected);
    this.watchScreen();
  }

  private openFromLink(injected: LiveBusStatusResponse | null): void {
    const query = this.params.get('q')?.trim();
    const line = this.params.get('line')?.trim();
    const destLat = numberParam(this.params, 'dest_lat');
    const destLon = numberParam(this.params, 'dest_lon');
    if (injected) {
      this.active.set(true);
      this.label.set(injected.destination?.place_name ?? injected.route.short_name);
      this.accept(injected, injected.user_location ?? DEFAULT_ORIGIN);
    } else if (destLat !== null && destLon !== null) {
      const label = this.params.get('dest_label') ?? query ?? '';
      this.openTrip({
        lat: destLat,
        lon: destLon,
        place_name: label || `${destLat}, ${destLon}`,
        formatted_address: label
      });
    } else if (query || line) {
      this.search((query || line)!);
    }
  }

  // ---------------------------------------------------------------- navigation

  protected selectLang(raw: string): void {
    this.lang.set(raw as WidgetLang);
    saveLang(this.lang());
  }

  /** The Back button of the phone returns to the start screen instead of closing the app. */
  protected back(): void {
    if (this.pushedHistory) window.history.back();
    else this.goHome();
  }

  private goHome(): void {
    this.pushedHistory = false;
    this.actionSeq += 1;
    this.active.set(false);
    this.busy.set(false);
    this.failure.set(null);
    this.state.set(null);
    this.label.set('');
    this.resetTrip();
    this.tab.set('route');
    void this.loadNearby();
    window.scrollTo(0, 0);
  }

  protected retry(): void {
    this.retryAction?.();
  }

  protected async clearRecent(): Promise<void> {
    try {
      await this.api.deleteHistory(this.userId);
      this.recent.set([]);
    } catch {
      this.nearbyFailure.set(navigator.onLine ? 'server' : 'offline');
    }
  }

  protected requestLocation(): void {
    this.location.locate();
  }

  // ---------------------------------------------------------------- searches

  protected search(query: string): void {
    this.resetTrip();
    void this.run(query, (from) => this.api.search(this.searchBody(query, from)));
  }

  protected openLine(line: Pick<LineCandidate, 'route_id' | 'line_number' | 'direction_id'>): void {
    const candidates = this.state()?.candidates;
    this.resetTrip();
    this.direction = line.direction_id;
    void this.run(line.line_number, async (from) => {
      const data = await this.api.search({
        ...this.searchBody(line.line_number, from),
        route_id: line.route_id,
        direction_id: line.direction_id
      });
      return { ...data, candidates: candidates ?? data.candidates };
    });
  }

  protected openRecent(item: ReturningRouteSuggestion): void {
    if (item.dest_lat != null && item.dest_lon != null) {
      const label = item.dest_label ?? '';
      this.openTrip({ lat: item.dest_lat, lon: item.dest_lon, place_name: label, formatted_address: label });
    } else if (item.route_id && item.line_number) {
      this.openLine({
        route_id: item.route_id,
        line_number: item.line_number,
        direction_id: item.direction_id ?? 0
      });
    } else if (item.dest_label || item.line_number) {
      this.search((item.dest_label || item.line_number)!);
    }
  }

  protected chooseStreetStop(stop: ResolvedStopOption): void {
    const dest = this.destination();
    if (!dest) return;
    this.openTrip(
      { ...dest, lat: stop.lat, lon: stop.lon, place_name: stopName(stop, this.lang()), resolved_stop: stop },
      stop.stop_id
    );
  }

  protected goToHub(hub: UserStopInfo): void {
    const name = stopName(hub, this.lang());
    this.openTrip(
      { lat: hub.lat, lon: hub.lon, place_name: name, formatted_address: name, source: 'gtfs_db', destination_granularity: 'poi' },
      hub.stop_id
    );
  }

  protected reverse(): void {
    this.reversed.update((r) => !r);
    this.selectedKey.set(null);
    this.runTrip();
  }

  protected switchDirection(): void {
    const route = this.state()?.route;
    if (!route) return;
    this.direction = route.direction_id === 0 ? 1 : 0;
    void this.run(this.label(), (from) => this.fetchLine(from, route.short_name, undefined, true));
  }

  protected confirmOrigin(): void {
    const asked = this.state()?.proposed_origin;
    if (!asked) return;
    const query = asked.original_query || this.label();
    this.resetTrip();
    void this.run(this.label(), (from) =>
      this.api.search({
        ...this.searchBody(query, from),
        ignore_user_location: true,
        explicit_origin: { lat: asked.lat, lon: asked.lon, label: asked.label, stop_id: asked.stop_id }
      })
    );
  }

  protected useMyPlace(): void {
    const asked = this.state()?.proposed_origin;
    const query = asked?.destination_query?.trim() || asked?.line_number?.trim() || this.label();
    this.resetTrip();
    void this.run(query, (from) => this.api.search({ ...this.searchBody(query, from), ignore_user_location: true }));
  }

  private openTrip(destination: GeocodedDestination, preferredStopId?: string): void {
    const origin = this.active() ? this.origin() : null;
    this.resetTrip();
    this.origin.set(origin);
    this.destination.set(destination);
    this.preferredStopId = preferredStopId;
    this.runTrip();
  }

  private runTrip(): void {
    void this.run(this.destination()!.place_name, (from) => this.fetchTrip(from, true));
  }

  private resetTrip(): void {
    this.origin.set(null);
    this.destination.set(null);
    this.preferredStopId = undefined;
    this.direction = undefined;
    this.reversed.set(false);
    this.selectedKey.set(null);
  }

  private searchBody(query: string, from: Coords): SearchRequest {
    return {
      query,
      user_location: { lat: from.lat, lon: from.lon },
      user_id: this.userId || undefined,
      include_nearby_places: true,
      // Nothing to compare the asked start with, so do not ask the person to choose.
      ...(this.location.coords() ? {} : { ignore_user_location: true })
    };
  }

  /** Every action of the person goes through here; only the latest one may change the screen. */
  private async run(label: string, load: (from: Coords) => Promise<LiveBusStatusResponse>): Promise<void> {
    const seq = ++this.actionSeq;
    this.retryAction = () => void this.run(label, load);
    this.enterResult();
    this.label.set(label);
    this.state.set(null);
    this.failure.set(null);
    this.refreshFailed.set(false);
    this.busy.set(true);
    try {
      if (!this.origin()) await this.location.settled(LOCATION_WAIT_MS);
      if (seq !== this.actionSeq) return;
      const from = this.from();
      this.usedDefaultOrigin = from === DEFAULT_ORIGIN;
      const data = await load(from);
      if (seq === this.actionSeq) this.accept(data, from);
    } catch (error) {
      if (seq !== this.actionSeq) return;
      const unknownPlace = error instanceof HttpError && error.status === 404;
      this.failure.set(unknownPlace ? 'no-place' : navigator.onLine ? 'server' : 'offline');
    } finally {
      if (seq === this.actionSeq) this.busy.set(false);
    }
  }

  private enterResult(): void {
    if (this.active()) return;
    this.active.set(true);
    if (!this.embedded()) {
      window.history.pushState({ nextbus: 'result' }, '');
      this.pushedHistory = true;
    }
    window.scrollTo(0, 0);
  }

  private accept(data: LiveBusStatusResponse, from: Coords): void {
    this.lastPollAt = Date.now();
    this.refreshFailed.set(false);
    const start = data.user_location;
    // The server may have started from a place named in the search: keep it for the refreshes.
    if (start && !this.reversed() && !data.requires_confirmation && (start.lat !== from.lat || start.lon !== from.lon)) {
      this.origin.set(start);
    }
    if (data.destination && !this.destination() && !data.requires_confirmation) {
      this.destination.set(data.destination);
    }
    this.state.set(data);
  }

  // ---------------------------------------------------------------- data

  private from(): Coords {
    return this.origin() ?? this.location.coords() ?? DEFAULT_ORIGIN;
  }

  private originName(): string {
    return cityName(this.from(), this.lang()) ?? this.t().myLocation;
  }

  private fetchTrip(from: Coords, bootstrap: boolean): Promise<LiveBusStatusResponse> {
    const dest = this.destination()!;
    const reversed = this.reversed();
    const [start, end] = reversed ? [dest, from] : [from, dest];
    return this.api.liveStatus({
      lat: start.lat,
      lon: start.lon,
      dest_lat: end.lat,
      dest_lon: end.lon,
      dest_label: reversed ? this.originName() : dest.place_name,
      preferred_dest_stop_id: reversed ? undefined : this.preferredStopId,
      entry_context: this.entryContext(),
      user_id: this.userId,
      bootstrap: bootstrap || undefined
    });
  }

  private fetchLine(from: Coords, line: string, routeId: string | undefined, bootstrap: boolean) {
    return this.api.liveStatus({
      line_number: line,
      lat: from.lat,
      lon: from.lon,
      direction_id: this.direction,
      route_id: routeId,
      include_nearby_places: true,
      entry_context: this.entryContext(),
      user_id: this.userId,
      bootstrap: bootstrap || undefined
    });
  }

  private entryContext(): EntryContext {
    return this.embedded() ? 'mcp' : 'standalone';
  }

  /** Silent refresh: on failure the last answer stays and the screen says it is old. */
  private async refresh(): Promise<void> {
    const current = this.state();
    if (!current || this.polling || this.busy() || !this.hasMap()) return;
    const seq = this.actionSeq;
    const from = this.from();
    this.polling = true;
    this.lastPollAt = Date.now();
    try {
      const data = this.destination()
        ? await this.fetchTrip(from, false)
        : await this.fetchLine(from, current.route.short_name, current.route.route_id, false);
      if (seq === this.actionSeq) this.accept({ ...data, candidates: current.candidates ?? data.candidates }, from);
    } catch {
      if (seq === this.actionSeq) this.refreshFailed.set(true);
    } finally {
      this.polling = false;
    }
  }

  protected async loadNearby(warmUp = true): Promise<void> {
    const at = this.location.coords();
    if (this.embedded()) return;
    if (!at) {
      this.nearbyLoading.set(this.locationStatus() === 'locating');
      return;
    }
    const seq = ++this.nearbySeq;
    this.lastPollAt = Date.now();
    this.nearbyLoading.set(true);
    try {
      const data = await this.api.nearby({ lat: at.lat, lon: at.lon, user_id: this.userId });
      if (seq !== this.nearbySeq) return;
      this.recent.set(data.returning_routes ?? []);
      this.lines.set(data.local_lines ?? []);
      this.nearbyFailure.set(null);
      saveLines(this.lines());
      if (warmUp && this.lines().some((l) => l.eta_minutes === undefined && !l.next_departure_at)) {
        setTimeout(() => {
          if (seq === this.nearbySeq && !this.active()) void this.loadNearby(false);
        }, WARM_UP_MS);
      }
    } catch {
      if (seq !== this.nearbySeq) return;
      this.nearbyFailure.set(navigator.onLine ? 'server' : 'offline');
      // Times on the screen are no longer true.
      this.lines.set(savedLines());
    } finally {
      if (seq === this.nearbySeq) this.nearbyLoading.set(false);
    }
  }

  // ---------------------------------------------------------------- life of the screen

  private watchScreen(): void {
    const tick = () => {
      if (document.hidden || !this.visible) return;
      const age = Date.now() - this.lastPollAt;
      if (this.active()) {
        if (age >= POLL_MS - 500) void this.refresh();
      } else if (age >= HOME_POLL_MS - 500) {
        void this.loadNearby(false);
      }
    };
    const onVisibility = () => {
      if (document.hidden) return;
      this.location.locate();
      tick();
    };
    const onPopState = () => {
      if (this.active()) this.goHome();
    };
    const onOnline = () => {
      if (this.failure()) this.retry();
      else if (this.active()) void this.refresh();
      else void this.loadNearby();
    };
    const timer = setInterval(tick, POLL_MS / 3);
    const observer = new IntersectionObserver(([entry]) => (this.visible = entry.isIntersecting));
    observer.observe(this.host.nativeElement);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('popstate', onPopState);
    window.addEventListener('online', onOnline);
    this.destroyRef.onDestroy(() => {
      clearInterval(timer);
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('online', onOnline);
    });
  }
}
