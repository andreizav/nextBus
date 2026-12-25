import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type {
  LocalLineSuggestion,
  ReturningRouteSuggestion,
  WidgetLang
} from '../../models/bus.models';
import { cleanPlaceName, dayTimeText, distanceText, etaText } from '../../shared/format';
import { MESSAGES } from '../../shared/i18n';
import { IconComponent } from '../icon/icon.component';

interface StopGroup {
  id: string;
  name: string;
  distance: string;
  lines: LocalLineSuggestion[];
}

@Component({
  selector: 'nb-home-view',
  standalone: true,
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (recent().length) {
      <section>
        <div class="recent-head">
          <h2 class="section-title">{{ t().recentTitle }}</h2>
          <button type="button" class="clear" (click)="clearRecent.emit()">{{ t().recentClear }}</button>
        </div>
        <div class="chips">
          @for (item of recent(); track $index) {
            <button type="button" class="chip" (click)="selectRecent.emit(item)">
              <nb-icon name="clock" />
              @if (item.dest_label) {
                <bdi>{{ clean(item.dest_label) }}</bdi>
              } @else {
                <span>{{ t().line }} <bdi>{{ item.line_number }}</bdi></span>
              }
            </button>
          }
        </div>
      </section>
    }

    @if (locationDenied()) {
      <section class="card notice">
        <h2>{{ t().locationOffTitle }}</h2>
        <p>{{ t().locationOffText }}</p>
        <button type="button" class="btn primary" (click)="requestLocation.emit()">
          <nb-icon name="locate" /> {{ t().allowLocation }}
        </button>
      </section>
    } @else {
      <section [attr.aria-busy]="loading()">
        <h2 class="section-title">{{ t().nearbyTitle }}</h2>
        @if (groups().length) {
          @for (group of groups(); track group.id) {
            <div class="card stop">
              <div class="stop-head">
                <nb-icon name="pin" />
                <h3><bdi>{{ group.name }}</bdi></h3>
                <span class="muted">{{ group.distance }}</span>
              </div>
              @for (line of group.lines; track line.route_id + line.direction_id) {
                <button type="button" class="line-row" (click)="selectLine.emit(line)">
                  <bdi class="line-badge">{{ line.line_number }}</bdi>
                  <span class="line-dest"><bdi>{{ destination(line) }}</bdi></span>
                  @if (line.eta_minutes !== undefined) {
                    @let eta = etaOf(line.eta_minutes);
                    <span class="line-eta" [class.live]="line.eta_is_realtime">
                      @if (line.eta_is_realtime) {
                        <span class="live-dot" role="img" [attr.aria-label]="t().live"></span>
                      }
                      <strong>{{ eta.value }}</strong> {{ eta.unit }}
                    </span>
                  } @else {
                    <span class="line-eta muted">
                      {{ line.next_departure_at ? later(line.next_departure_at) : t().noTrips }}
                    </span>
                  }
                </button>
              }
            </div>
          }
        } @else if (loading()) {
          <div class="card stop" role="status" [attr.aria-label]="t().loading">
            @for (i of [1, 2, 3, 4]; track i) {
              <div class="line-row"><span class="skeleton badge"></span><span class="skeleton text"></span></div>
            }
          </div>
        } @else {
          <p class="card muted">{{ t().nearbyEmpty }}</p>
        }
      </section>
    }
  `,
  styles: `
    .recent-head { display: flex; align-items: center; justify-content: space-between; }
    .clear { min-block-size: 2.75rem; padding: 0; border: 0; background: none; color: var(--accent-text); font: inherit; font-size: 0.875rem; cursor: pointer; }
    :host { display: grid; gap: 1.25rem; }
    section { display: grid; gap: 0.625rem; }
    .notice { display: grid; gap: 0.625rem; justify-items: start; }
    .notice h2 { margin: 0; font-size: 1.125rem; }
    .notice p { margin: 0; color: var(--text-2); }
    .stop { padding: 0; overflow: hidden; }
    .stop-head { display: flex; align-items: center; gap: 0.5rem; padding: 0.75rem 1rem; color: var(--text-2); }
    .stop-head h3 { margin: 0; flex: 1; min-inline-size: 0; font-size: 0.9375rem; font-weight: 600; color: var(--text); }
    .line-row {
      display: flex; align-items: center; gap: 0.75rem; inline-size: 100%; min-block-size: 3.5rem;
      padding: 0.5rem 1rem; border: 0; border-block-start: 1px solid var(--border);
      background: none; color: inherit; font: inherit; text-align: start; cursor: pointer;
    }
    button.line-row:active { background: var(--hover); }
    .line-dest { flex: 1; min-inline-size: 0; overflow-wrap: anywhere; line-height: 1.3; }
    .line-eta { white-space: nowrap; font-size: 0.875rem; color: var(--text-2); display: inline-flex; align-items: baseline; gap: 0.25rem; }
    .line-eta strong { font-size: 1.125rem; color: var(--text); }
    .line-eta.live, .line-eta.live strong { color: var(--live); }
    .line-eta .live-dot { align-self: center; }
    .skeleton.badge { inline-size: 3rem; block-size: 1.75rem; }
    .skeleton.text { flex: 1; block-size: 1rem; }
  `
})
export class HomeViewComponent {
  readonly lang = input.required<WidgetLang>();
  readonly recent = input.required<ReturningRouteSuggestion[]>();
  readonly lines = input.required<LocalLineSuggestion[]>();
  readonly loading = input.required<boolean>();
  readonly locationDenied = input.required<boolean>();

  readonly selectLine = output<LocalLineSuggestion>();
  readonly selectRecent = output<ReturningRouteSuggestion>();
  readonly requestLocation = output<void>();
  readonly clearRecent = output<void>();

  protected readonly t = computed(() => MESSAGES[this.lang()]);
  protected readonly clean = cleanPlaceName;

  protected readonly groups = computed<StopGroup[]>(() => {
    const groups = new Map<string, StopGroup>();
    for (const line of this.lines()) {
      const group = groups.get(line.nearest_stop_id) ?? {
        id: line.nearest_stop_id,
        name: cleanPlaceName(this.isHe() ? line.nearest_stop_name_he : line.nearest_stop_name),
        distance: distanceText(line.distance_meters, this.lang()),
        lines: []
      };
      group.lines.push(line);
      groups.set(group.id, group);
    }
    const wait = (l: LocalLineSuggestion) => l.eta_minutes ?? Number.MAX_SAFE_INTEGER;
    for (const group of groups.values()) group.lines.sort((a, b) => wait(a) - wait(b));
    return [...groups.values()];
  });

  protected destination(line: LocalLineSuggestion): string {
    return cleanPlaceName(this.isHe() ? line.destination_he : line.destination_name);
  }

  protected etaOf(minutes: number) {
    return etaText(minutes, this.lang());
  }

  protected later(iso: string): string {
    return dayTimeText(iso, this.lang());
  }

  private isHe(): boolean {
    return this.lang() === 'he' || this.lang() === 'ar';
  }
}
