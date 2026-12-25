import type {
  EtaSource,
  GeocodedDestination,
  LiveBusStatusResponse,
  RecommendedBusOption,
  TripOption,
  WidgetLang
} from '../models/bus.models';
import { MESSAGES } from './i18n';

const TIME_ZONE = 'Asia/Jerusalem';
const WALK_METERS_PER_MIN = 75;
/** Beyond this wait a clock time says more than a number of minutes. */
const MAX_COUNTDOWN_MIN = 60;

interface StopNames {
  stop_name: string;
  stop_name_he: string;
}

/** Drops the city in brackets that the official stop names carry at the end. */
export function cleanPlaceName(name: string): string {
  return name.replace(/\s*\([^)]+\)\s*$/, '').trim() || name;
}

export function stopName(stop: StopNames, lang: WidgetLang): string {
  return cleanPlaceName(lang === 'he' || lang === 'ar' ? stop.stop_name_he : stop.stop_name);
}

/**
 * Name of a destination in the language of the screen. The server sends well-known places as
 * "Russian (Hebrew)" and stops with both names; everything else comes as the map has it.
 */
export function placeName(dest: GeocodedDestination, lang: WidgetLang, typed = ''): string {
  const stop = dest.resolved_stop;
  if (stop && dest.place_name === stop.stop_name_he) return stopName(stop, lang);
  const bilingual = /^([^(]*[а-яё][^(]*)\(([^)]*[א-ת][^)]*)\)$/i.exec(dest.place_name);
  if (!bilingual) {
    // A Hebrew name from the map says nothing to a person who typed it in another language.
    const unreadable = lang !== 'he' && lang !== 'ar' && /[א-ת]/.test(dest.place_name);
    return unreadable && typed.length > 2 && !/[א-ת]/.test(typed) ? typed : cleanPlaceName(dest.place_name);
  }
  if (lang === 'ru' || lang === 'uk') return bilingual[1].trim();
  if (lang === 'he' || lang === 'ar') return bilingual[2].split(',')[0].trim();
  return /[a-z]{3}/i.test(typed) ? typed : dest.formatted_address.split(',')[0];
}

export function distanceText(meters: number, lang: WidgetLang): string {
  const t = MESSAGES[lang];
  if (meters < 950) return `${Math.max(10, Math.round(meters / 10) * 10)} ${t.meters}`;
  return `${(meters / 1000).toLocaleString(lang, { maximumFractionDigits: 1 })} ${t.km}`;
}

export function walkMinutes(meters: number): number {
  return meters <= 40 ? 0 : Math.ceil(meters / WALK_METERS_PER_MIN);
}

export function durationText(minutes: number, lang: WidgetLang): string {
  const t = MESSAGES[lang];
  const total = Math.max(1, Math.round(minutes));
  if (total < 60) return `${total} ${t.min}`;
  const rest = total % 60;
  return `${Math.floor(total / 60)} ${t.hour}${rest ? ` ${rest} ${t.min}` : ''}`;
}

export function clockText(date: Date): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit'
  }).format(date);
}

/** "19:05" today, "Sat 19:05" on another day. */
export function dayTimeText(iso: string, lang: WidgetLang, now = new Date()): string {
  const date = new Date(iso);
  const day = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: TIME_ZONE });
  if (day(date) === day(now)) return clockText(date);
  const weekday = new Intl.DateTimeFormat(lang, { timeZone: TIME_ZONE, weekday: 'short' }).format(date);
  return `${weekday} ${clockText(date)}`;
}

export interface EtaText {
  value: string;
  unit: string;
}

export function etaText(minutes: number, lang: WidgetLang, now = new Date()): EtaText {
  const t = MESSAGES[lang];
  if (minutes <= 0) return { value: t.now, unit: '' };
  if (minutes < MAX_COUNTDOWN_MIN) return { value: String(minutes), unit: t.min };
  return { value: clockText(new Date(now.getTime() + minutes * 60_000)), unit: '' };
}

export function isLive(bus: { eta_source?: EtaSource; is_realtime?: boolean } | null | undefined): boolean {
  return bus?.eta_source === 'realtime' && bus.is_realtime !== false;
}

/** Stable identity of a trip option: the order of options changes between refreshes. */
export function optionKey(option: RecommendedBusOption): string {
  return [
    option.origin_stop.stop_id,
    option.route.route_id,
    option.second_leg?.route.route_id,
    option.third_leg?.route.route_id
  ].join('|');
}

export interface TripChoice {
  key: string;
  option: RecommendedBusOption;
  trip: TripOption;
}

export function tripChoices(state: LiveBusStatusResponse): TripChoice[] {
  const trips = state.trip_options ?? [];
  return (state.recommended_options ?? [])
    .slice(0, trips.length)
    .map((option, i) => ({ key: optionKey(option), option, trip: trips[i] }));
}

export function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!
  );
}
