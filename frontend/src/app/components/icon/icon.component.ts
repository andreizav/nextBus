import { ChangeDetectionStrategy, Component, input } from '@angular/core';

const PATHS = {
  back: 'm15 5-7 7 7 7',
  bus: 'M6 4h12a2 2 0 0 1 2 2v11H4V6a2 2 0 0 1 2-2Zm-2 8h16M7 17v3m10-3v3M8 14.6h.01M16 14.6h.01',
  cafe: 'M5 9h12v5a5 5 0 0 1-5 5h-2a5 5 0 0 1-5-5V9Zm12 1h1.5a2.5 2.5 0 0 1 0 5H17M9 3v3m4-3v3',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-14v5l3.5 2',
  close: 'M6 6l12 12M18 6 6 18',
  fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5m11-5v5h-5',
  flag: 'M6 21V4m0 1h12l-3 4 3 4H6',
  locate: 'M12 19a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm0-17v3m0 14v3M2 12h3m14 0h3',
  map: 'M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3V6Zm6-3v15m6-12v15',
  mic: 'M12 15a3.5 3.5 0 0 0 3.5-3.5v-5a3.5 3.5 0 0 0-7 0v5A3.5 3.5 0 0 0 12 15Zm-6.5-4a6.5 6.5 0 0 0 13 0M12 17.5V21',
  moon: 'M20 14.5A8.5 8.5 0 0 1 9.500 4 8.500 8.500 0 1 0 20 14.500Z',
  offline: 'M3 3l18 18M5 12.500a10 10 0 0 1 4.500-2.600M19 12.500a10 10 0 0 0-5-2.700M8.500 16a5 5 0 0 1 7 0M12 20h.01',
  pin: 'M12 21s7-6.200 7-11.500a7 7 0 1 0-14 0C5 14.800 12 21 12 21Zm0-9a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5Z',
  route: 'M6 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM18 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM8 18h7a3.500 3.500 0 0 0 0-7H9a3.500 3.500 0 0 1 0-5h7',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm5-2 4.500 4.500',
  swap: 'M7 4v15m0 0-3-3m3 3 3-3M17 20V5m0 0-3 3m3-3 3 3',
  walk: 'M13 5.500h.01M9.500 21l2.500-6-2.500-2.500L11 8l-3 1.500V13m3-5 2.500 1 1.500 2.500 2.500 1M12 15l2.500 2 1 4'
} as const;

export type IconName = keyof typeof PATHS;

@Component({
  selector: 'nb-icon',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path [attr.d]="paths[name()]" />
    </svg>
  `,
  styles: `
    :host { display: inline-flex; flex: none; inline-size: 1.25em; block-size: 1.25em; }
    svg { inline-size: 100%; block-size: 100%; }
  `
})
export class IconComponent {
  readonly name = input.required<IconName>();
  protected readonly paths = PATHS;
}
