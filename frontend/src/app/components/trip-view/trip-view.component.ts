import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type {
  LiveBusStatusResponse,
  StopTimelineItem,
  TripLeg,
  WidgetLang
} from '../../models/bus.models';
import {
  distanceText,
  durationText,
  etaText,
  isLive,
  stopName,
  tripChoices,
  walkMinutes,
  type TripChoice
} from '../../shared/format';
import { MESSAGES } from '../../shared/i18n';
import { IconComponent } from '../icon/icon.component';

/** Up to three ways to reach the destination; the chosen one is written out step by step. */
@Component({
  selector: 'nb-trip-view',
  standalone: true,
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (choice of choices(); track choice.key) {
      @let active = choice.key === activeKey();
      @let bus = choice.option.bus;
      @let eta = etaOf(choice);
      <article class="card option" [class.active]="active">
        <button type="button" class="summary" [attr.aria-expanded]="active && !compact()" (click)="selectOption.emit(choice.key)">
          <span class="lines">
            @for (leg of choice.trip.legs; track $index) {
              @if (!$first) { <span class="then" aria-hidden="true"></span> }
              <bdi class="line-badge" [attr.data-leg]="$index">{{ leg.line_number }}</bdi>
            }
          </span>
          <span class="eta" [class.live]="live(bus)">
            <strong>{{ eta.value }}</strong> {{ eta.unit }}
          </span>
          <span class="meta">
            {{ duration(choice.trip.total_duration_min) }} ·
            {{ t().arrive }} {{ choice.trip.estimated_arrival_time }} ·
            {{ choice.trip.transfers_count ? t().transfers(choice.trip.transfers_count) : t().direct }}
          </span>
          <span class="source" [class.live]="live(bus)">
            @if (live(bus)) { <span class="live-dot"></span> }
            {{ live(bus) ? t().live : t().timetable }}
          </span>
        </button>

        @if (active && !compact()) {
          <ol class="steps">
            @if (walkToStop(choice); as walk) {
              <li class="walk">
                <nb-icon name="walk" />
                <div>
                  <strong>{{ t().walkTo(walk.distance) }}</strong>
                  <span class="muted">{{ walk.leave }}</span>
                </div>
              </li>
            }
            @for (leg of choice.trip.legs; track $index) {
              @if (leg.leg_type === 'TRANSFER') {
                <li class="walk">
                  <nb-icon [name]="(leg.transfer_walk_meters ?? 0) > 40 ? 'walk' : 'clock'" />
                  <div>
                    @if ((leg.transfer_walk_meters ?? 0) > 40) {
                      <strong>{{ t().walkTransfer(distance(leg.transfer_walk_meters!)) }}</strong>
                    }
                    @if (leg.transfer_wait_min) {
                      <span class="muted">{{ t().waitTransfer(duration(leg.transfer_wait_min)) }}</span>
                    }
                  </div>
                </li>
              }
              <li class="ride" [attr.data-leg]="$index">
                <bdi class="line-badge" [attr.data-leg]="$index">{{ leg.line_number }}</bdi>
                <div>
                  <strong>{{ leg.board_stop.scheduled_time }} · <bdi>{{ name(leg.board_stop) }}</bdi></strong>
                  <span class="muted">{{ t().stopNumber }} {{ leg.board_stop.stop_code }}</span>
                  @if (between(leg); as stops) {
                    @if (stops.length) {
                      <details>
                        <summary>{{ t().rideStops(leg.alight_stop.stops_count, duration(leg.ride_duration_min)) }}</summary>
                        <ul>
                          @for (stop of stops; track stop.stop_sequence) { <li><bdi>{{ name(stop) }}</bdi></li> }
                        </ul>
                      </details>
                    } @else {
                      <span class="muted">{{ t().rideStops(leg.alight_stop.stops_count, duration(leg.ride_duration_min)) }}</span>
                    }
                  }
                  <span>{{ t().getOff }} <strong><bdi>{{ name(leg.alight_stop) }}</bdi></strong></span>
                </div>
              </li>
            }
            @if ((choice.trip.walk_to_dest_meters ?? 0) > 40) {
              <li class="walk">
                <nb-icon name="walk" />
                <div><strong>{{ t().walkToDest(distance(choice.trip.walk_to_dest_meters!)) }}</strong></div>
              </li>
            }
            <li class="walk end">
              <nb-icon name="flag" />
              <div><strong>{{ choice.trip.estimated_arrival_time }} · <bdi>{{ destinationName() }}</bdi></strong></div>
            </li>
          </ol>
        }
      </article>
    }
  `,
  styles: `
    :host { display: grid; gap: 0.75rem; }
    .option { padding: 0; overflow: hidden; }
    .option.active { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
    .summary {
      display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0.5rem 0.75rem; align-items: center;
      inline-size: 100%; padding: 0.875rem 1rem; border: 0; background: none; color: inherit; font: inherit;
      text-align: start; cursor: pointer;
    }
    .lines { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; }
    .then { inline-size: 0.5rem; block-size: 0.5rem; border: solid var(--text-2); border-width: 2px 2px 0 0; rotate: 45deg; }
    :host-context([dir='rtl']) .then { rotate: -135deg; }
    .eta { text-align: end; color: var(--text-2); font-size: 0.875rem; }
    .eta strong { font-size: 1.625rem; line-height: 1; color: var(--text); }
    .eta.live, .eta.live strong { color: var(--live); }
    .meta, .source { font-size: 0.875rem; color: var(--text-2); }
    .source { display: inline-flex; align-items: center; justify-content: end; gap: 0.375rem; }
    .source.live { color: var(--live); }
    .steps { margin: 0; padding: 0.5rem 1rem 1rem; list-style: none; border-block-start: 1px solid var(--border); }
    .steps > li { display: grid; grid-template-columns: 3.25rem minmax(0, 1fr); gap: 0.75rem; padding-block: 0.625rem; position: relative; }
    .steps > li > :first-child { justify-self: center; align-self: start; }
    .steps > li > nb-icon { color: var(--text-2); font-size: 1.125rem; margin-block-start: 0.125rem; }
    .steps .end nb-icon { color: var(--accent); }
    .steps li > div { display: grid; gap: 0.25rem; line-height: 1.35; overflow-wrap: anywhere; }
    .ride::before {
      content: ''; position: absolute; inset-block: 2.75rem 0.5rem; inset-inline-start: calc(1.625rem - 2px);
      inline-size: 4px; border-radius: 2px; background: var(--leg-0);
    }
    .ride[data-leg='1']::before { background: var(--leg-1); }
    .ride[data-leg='2']::before { background: var(--leg-2); }
    details summary { cursor: pointer; color: var(--accent-text); padding-block: 0.375rem; font-size: 0.9375rem; }
    details ul { margin: 0; padding-inline-start: 1.125rem; color: var(--text-2); font-size: 0.9375rem; }
    details li { padding-block: 0.1875rem; }
  `
})
export class TripViewComponent {
  readonly state = input.required<LiveBusStatusResponse>();
  readonly lang = input.required<WidgetLang>();
  readonly selectedKey = input<string | null>(null);
  readonly destinationName = input.required<string>();
  /** Under the map only the list of options is shown. */
  readonly compact = input(false);

  readonly selectOption = output<string>();

  protected readonly t = computed(() => MESSAGES[this.lang()]);
  protected readonly live = isLive;
  protected readonly choices = computed(() => tripChoices(this.state()));
  protected readonly activeKey = computed(() => {
    const choices = this.choices();
    return choices.find((c) => c.key === this.selectedKey())?.key ?? choices[0]?.key;
  });

  protected etaOf(choice: TripChoice) {
    return etaText(choice.option.eta_to_boarding_min, this.lang());
  }

  protected name(stop: { stop_name: string; stop_name_he: string }): string {
    return stopName(stop, this.lang());
  }

  protected duration(minutes: number): string {
    return durationText(minutes, this.lang());
  }

  protected distance(meters: number): string {
    return distanceText(meters, this.lang());
  }

  protected walkToStop(choice: TripChoice): { distance: string; leave: string } | null {
    const meters = choice.option.origin_stop.distance_meters ?? 0;
    if (meters <= 40) return null;
    const spare = choice.option.eta_to_boarding_min - walkMinutes(meters);
    return {
      distance: this.distance(meters),
      leave: spare > 0 ? this.t().leaveIn(this.duration(spare)) : this.t().leaveNow
    };
  }

  protected between(leg: TripLeg): StopTimelineItem[] {
    const from = leg.board_stop.stop_sequence ?? 0;
    const to = leg.alight_stop.stop_sequence ?? 0;
    return (leg.timeline_stops ?? []).filter((s) => s.stop_sequence > from && s.stop_sequence < to);
  }
}
