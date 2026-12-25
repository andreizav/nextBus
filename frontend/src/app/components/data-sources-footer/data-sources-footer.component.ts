import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { WidgetLang } from '../../models/bus.models';
import { MESSAGES } from '../../shared/i18n';
import { IconComponent } from '../icon/icon.component';

const SOURCES = [
  {
    href: 'https://www.gov.il/en/departments/public_transportion_authority',
    label: 'National Public Transport Authority (gov.il)'
  },
  {
    href: 'https://www.gov.il/he/pages/gtfs_general_transit_feed_specifications',
    label: 'GTFS timetables (gov.il)'
  },
  {
    href: 'https://www.gov.il/he/pages/real_time_information_siri',
    label: 'SIRI real-time data (gov.il)'
  },
  {
    href: 'https://open-bus-stride-api.hasadna.org.il/docs',
    label: 'Open Bus Stride, The Public Knowledge Workshop'
  }
] as const;

/** Google Play requires the government sources and the non-affiliation notice to be easy to find. */
@Component({
  selector: 'nb-data-sources-footer',
  standalone: true,
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <footer>
      <p>{{ t().aboutText }}</p>
      <nav>
        <button type="button" (click)="dialog.showModal()">{{ t().about }}</button>
        <a href="/privacy" target="_blank" rel="noopener">{{ t().privacy }}</a>
        <a href="/terms" target="_blank" rel="noopener">{{ t().terms }}</a>
      </nav>
    </footer>

    <dialog #dialog closedby="any" aria-labelledby="nb-about" (click)="$event.target === dialog && dialog.close()">
      <div class="body">
        <header>
          <h2 id="nb-about">{{ t().about }}</h2>
          <button type="button" class="icon-btn" (click)="dialog.close()" [attr.aria-label]="t().close">
            <nb-icon name="close" />
          </button>
        </header>
        <p>{{ t().aboutText }}</p>
        <h3>{{ t().aboutSources }}</h3>
        <p>{{ t().aboutSourcesText }}</p>
        <ul>
          @for (source of sources; track source.href) {
            <li><a [href]="source.href" target="_blank" rel="noopener"><bdi>{{ source.label }}</bdi></a></li>
          }
        </ul>
        <p class="muted">{{ t().aboutLimits }}</p>
      </div>
    </dialog>
  `,
  styles: `
    footer { display: grid; gap: 0.25rem; text-align: center; font-size: 0.8125rem; line-height: 1.45; color: var(--text-2); }
    footer p { margin: 0; }
    nav { display: flex; flex-wrap: wrap; justify-content: center; column-gap: 1rem; }
    nav a, nav button {
      display: inline-flex; align-items: center; min-block-size: 2.75rem; padding: 0; border: 0; background: none;
      color: var(--accent-text); font: inherit; text-decoration: underline; cursor: pointer;
    }
    dialog { inline-size: min(30rem, calc(100vw - 2rem)); padding: 0; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); color: var(--text); }
    dialog::backdrop { background: rgb(0 0 0 / 0.55); }
    .body { padding: 1rem; line-height: 1.5; }
    header { display: flex; align-items: center; justify-content: space-between; }
    h2 { margin: 0; font-size: 1.125rem; }
    h3 { margin: 0; font-size: 1rem; }
    ul { padding-inline-start: 1.25rem; }
    li { padding-block: 0.375rem; }
    li a { color: var(--accent-text); }
  `
})
export class DataSourcesFooterComponent {
  readonly lang = input.required<WidgetLang>();
  protected readonly t = computed(() => MESSAGES[this.lang()]);
  protected readonly sources = SOURCES;
}
