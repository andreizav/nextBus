import { Injectable } from '@angular/core';
import type { LiveBusStatusResponse, LocalSuggestionsResponse } from '../models/bus.models';

export interface SearchRequest {
  query: string;
  user_location: { lat: number; lon: number };
  user_id?: string;
  route_id?: string;
  direction_id?: 0 | 1;
  include_nearby_places?: boolean;
  ignore_user_location?: boolean;
  explicit_origin?: { lat: number; lon: number; label: string; stop_id?: string };
}

type QueryValue = string | number | boolean | null | undefined;

const REQUEST_TIMEOUT_MS = 30_000;

export class HttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

/** The only place that talks to the server. Any failure is thrown, callers decide what to show. */
@Injectable({ providedIn: 'root' })
export class TransitApiService {
  search(body: SearchRequest): Promise<LiveBusStatusResponse> {
    return this.request('/api/search-routes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  }

  liveStatus(params: Record<string, QueryValue>): Promise<LiveBusStatusResponse> {
    return this.request(`/api/live-status?${this.toQuery(params)}`);
  }

  nearby(params: Record<string, QueryValue>): Promise<LocalSuggestionsResponse> {
    return this.request(`/api/local-suggestions?${this.toQuery(params)}`);
  }

  async deleteHistory(userId: string): Promise<void> {
    const response = await fetch(`/api/history?${this.toQuery({ user_id: userId })}`, {
      method: 'DELETE',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  }

  private toQuery(params: Record<string, QueryValue>): string {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
    }
    return query.toString();
  }

  private async request<T>(url: string, init: RequestInit = {}): Promise<T> {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!response.ok) throw new HttpError(response.status);
    return (await response.json()) as T;
  }
}
