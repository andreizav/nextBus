import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal } from '@angular/core';
import type {
  LineCandidate,
  LiveBusStatusResponse,
  StopTimelineItem,
  WidgetLang
} from '../../models/bus.models';
import { cleanPlaceName, distanceText, etaText, isLive, stopName } from '../../shared/format';
import { MESSAGES } from '../../shared/i18n';
import { IconComponent } from '../icon/icon.component';

/** One bus line at the stop closest to the user. */
@Component({
  selector: 'nb-line-view',
  standalone: true,
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (otherLines().length > 1) {
      <section>
        <h2 class="section-title">{{ t().otherLines }}</h2>
        <div class="chips">
          @for (c of otherLines(); track c.route_id + c.direction_id) {
            <button type="button" class="chip" [class.active]="isCurrent(c)" [attr.aria-pressed]="isCurrent(c)" (click)="selectCandidate.emit(c)">
              <bdi>{{ c.line_number }}</bdi> · <bdi>{{ clean(c.destination_he) }}</bdi>
            </button>
          }
        </div>
      </section>
    }

    <section class="card head">
      <div class="title">
        <bdi class="line-badge big">{{ state().route.short_name }}</bdi>
        <h2><bdi>{{ terminus() }}</bdi></h2>
      </div>
      @if (state().nearest_bus; as bus) {
        @let eta = etaOf(bus.eta_minutes);
        <div class="eta" [class.live]="live()" role="status">
          <strong>{{ eta.value }}</strong> <span>{{ eta.unit }}</span>
        </div>
        <div class="source" [class.live]="live()">
          @if (live()) {
            <span class="live-dot"></span> {{ t().live }}
            @if (bus.stops_away > 0) { · {{ t().stopsAway(bus.stops_away) }} }
            @if (bus.last_updated_sec_ago) { · {{ t().updatedAgo(bus.last_updated_sec_ago) }} }
          } @else {
            <nb-icon name="clock" /> {{ t().timetable }}
          }
        </div>
      }
      <div class="stop">
        <nb-icon name="pin" />
        <span><bdi>{{ name(state().user_stop) }}</bdi>
          @if (state().user_stop.distance_meters !== undefined) {
            <span class="muted"> · {{ distance(state().user_stop.distance_meters!) }}</span>
          }
        </span>
      </div>
      @if (state().route.available_directions.length > 1) {
        <button type="button" class="btn" (click)="switchDirection.emit()">
          <nb-icon name="swap" /> {{ t().otherDirection }}
        </button>
      }
    </section>

    @if (!compact() && stops().length) {
      <section class="card">
        <ol class="timeline">
          @for (stop of stops(); track stop.stop_sequence) {
            <li [class.mine]="stop.stop_sequence === state().user_stop.stop_sequence" [class.passed]="live() && stop.status === 'passed'">
              <span class="dot"></span>
              <div>
                <bdi>{{ name(stop) }}</bdi>
                @if (stop.stop_sequence === state().user_stop.stop_sequence) { <span class="tag">{{ t().yourStop }}</span> }
                @if (stop.stop_sequence === busSequence()) {
                  <span class="tag live"><nb-icon name="bus" /> {{ t().busHere }}</span>
                }
              </div>
            </li>
          }
        </ol>
        @if (state().timeline_stops.length > compactStops().length) {
          <button type="button" class="btn" (click)="showAll.set(!showAll())">
            {{ showAll() ? t().lessStops : t().allStops(state().timeline_stops.length) }}
          </button>
        }
      </section>
    }
  `,
  styles: `
    :host { display: grid; gap: 1rem; }
    section:not(.card) { display: grid; gap: 0.5rem; }
    .head { display: grid; gap: 0.75rem; }
    .title { display: flex; align-items: center; gap: 0.75rem; }
    h2 { margin: 0; font-size: 1.125rem; line-height: 1.3; overflow-wrap: anywhere; }
    h2.section-title { font-size: 0.875rem; }
    .eta { color: var(--text); }
    .eta strong { font-size: 3rem; line-height: 1; letter-spacing: -0.02em; }
    .eta { display: flex; align-items: baseline; gap: 0.375rem; }
    .eta span { font-size: 1.25rem; font-weight: 600; }
    .eta.live, .source.live { color: var(--live); }
    .source, .stop { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; color: var(--text-2); }
    .stop { flex-wrap: nowrap; color: var(--text); }
    .stop nb-icon { color: var(--text-2); }
    .btn { justify-self: start; }
    .timeline { margin: 0; padding: 0; list-style: none; }
    .timeline li { display: grid; grid-template-columns: 1.25rem minmax(0, 1fr); gap: 0.75rem; position: relative; padding-block: 0.5rem; }
    .timeline li::before { content: ''; position: absolute; inset-block: 0; inset-inline-start: calc(0.625rem - 1.5px); inline-size: 3px; background: var(--accent); }
    .timeline li:first-child::before { inset-block-start: 1.25rem; }
    .timeline li:last-child::before { inset-block-end: calc(100% - 1.25rem); }
    .dot { position: relative; justify-self: center; inline-size: 0.75rem; block-size: 0.75rem; margin-block-start: 0.375rem; border-radius: 50%; background: var(--surface); border: 3px solid var(--accent); }
    .timeline li > div { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 0.5rem; line-height: 1.5; overflow-wrap: anywhere; }
    .passed { color: var(--text-2); }
    .passed::before { background: var(--border-strong) !important; }
    .mine { font-weight: 700; }
    .mine .dot { background: var(--accent); }
    .tag { display: inline-flex; align-items: center; gap: 0.25rem; padding: 0.0625rem 0.5rem; border-radius: 1rem; background: var(--accent-soft); color: var(--accent-text); font-size: 0.8125rem; font-weight: 600; }
    .tag.live { background: var(--live-soft); color: var(--live); }
  `
})
export class LineViewComponent {
  readonly state = input.required<LiveBusStatusResponse>();
  readonly lang = input.required<WidgetLang>();
  readonly compact = input(false);

  readonly switchDirection = output<void>();
  readonly selectCandidate = output<LineCandidate>();

  protected readonly showAll = signal(false);
  protected readonly t = computed(() => MESSAGES[this.lang()]);
  protected readonly clean = cleanPlaceName;
  protected readonly live = computed(() => isLive(this.state().nearest_bus));
  protected readonly otherLines = computed(() => this.state().candidates ?? []);
  protected readonly busSequence = computed(() =>
    this.live() ? this.state().nearest_bus?.current_stop_sequence : undefined
  );
  protected readonly compactStops = computed<StopTimelineItem[]>(
    () => this.state().timeline_window?.compact_stops ?? this.state().timeline_stops.slice(0, 6)
  );
  protected readonly stops = computed(() =>
    this.showAll() ? this.state().timeline_stops : this.compactStops()
  );
  protected readonly terminus = computed(() => {
    const last = this.state().timeline_stops.at(-1);
    return last ? this.name(last) : cleanPlaceName(this.state().route.long_name);
  });

  private readonly routeKey = computed(() => `${this.state().route.route_id}:${this.state().route.direction_id}`);

  constructor() {
    effect(() => {
      this.routeKey();
      this.showAll.set(false);
    });
  }

  protected isCurrent(c: LineCandidate): boolean {
    return `${c.route_id}:${c.direction_id}` === this.routeKey();
  }

  protected etaOf(minutes: number) {
    return etaText(minutes, this.lang());
  }

  protected name(stop: { stop_name: string; stop_name_he: string }): string {
    return stopName(stop, this.lang());
  }

  protected distance(meters: number): string {
    return distanceText(meters, this.lang());
  }
}
