import type { LocalLineSuggestion } from '../models/bus.models';

const USER_ID_KEY = 'nextbus_user_id';
const LINES_KEY = 'nb_local_suggestions_v2';
const LINES_MAX_AGE_MS = 30 * 60_000;

/** Random identifier of this installation: it keeps "Recent" apart from other people. */
export function visitorId(): string {
  try {
    const saved = window.localStorage.getItem(USER_ID_KEY)?.trim();
    if (saved) return saved;
    const created = `nb_u_${crypto.randomUUID()}`;
    window.localStorage.setItem(USER_ID_KEY, created);
    return created;
  } catch {
    return `nb_u_${crypto.randomUUID()}`;
  }
}

/** Lines of the last visit, without times: the stops stay the same, the times do not. */
export function savedLines(): LocalLineSuggestion[] {
  try {
    const saved = JSON.parse(window.localStorage.getItem(LINES_KEY) ?? 'null') as {
      at: number;
      lines: LocalLineSuggestion[];
    } | null;
    if (!saved || Date.now() - saved.at > LINES_MAX_AGE_MS) return [];
    return saved.lines.map((line) => ({ ...line, eta_minutes: undefined, next_departure_at: undefined }));
  } catch {
    return [];
  }
}

export function saveLines(lines: LocalLineSuggestion[]): void {
  try {
    window.localStorage.setItem(LINES_KEY, JSON.stringify({ at: Date.now(), lines }));
  } catch {
    // Without storage the list is simply loaded again next time.
  }
}
