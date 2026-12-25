import { Injectable, computed, signal } from '@angular/core';

export interface Coords {
  lat: number;
  lon: number;
  accuracy?: number;
}

/** A refined fix closer than this to the previous one is not worth a new request. */
const MIN_MOVE_METERS = 120;

export function metersBetween(a: Coords, b: Coords): number {
  const dLat = (b.lat - a.lat) * 111_320;
  const dLon = (b.lon - a.lon) * 111_320 * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
  return Math.hypot(dLat, dLon);
}

@Injectable({ providedIn: 'root' })
export class LocationService {
  readonly coords = signal<Coords | null>(null);
  readonly status = signal<'locating' | 'granted' | 'denied'>('locating');
  readonly denied = computed(() => this.status() === 'denied');
  private fixedByLink = false;
  private waiting: Array<() => void> = [];

  /** Coordinates from the link replace GPS for the whole session. */
  useFixed(coords: Coords): void {
    this.fixedByLink = true;
    this.coords.set(coords);
    this.settle('granted');
  }

  /** A quick rough fix first, then a precise one. */
  locate(): void {
    if (this.fixedByLink) return;
    if (!('geolocation' in navigator)) {
      this.settle('denied');
      return;
    }
    if (!this.coords()) this.status.set('locating');
    let pending = 2;
    const onFix = (position: GeolocationPosition) => this.accept(position);
    const onError = (error: GeolocationPositionError) => {
      pending -= 1;
      if (error.code === error.PERMISSION_DENIED) this.coords.set(null);
      if (!this.coords() && (error.code === error.PERMISSION_DENIED || pending === 0)) this.settle('denied');
    };
    navigator.geolocation.getCurrentPosition(onFix, onError, {
      enableHighAccuracy: false,
      timeout: 4_000,
      maximumAge: 60_000
    });
    navigator.geolocation.getCurrentPosition(onFix, onError, {
      enableHighAccuracy: true,
      timeout: 10_000,
      maximumAge: 15_000
    });
  }

  /** Resolves when the location is known or refused, or when the time is over. */
  settled(maxWaitMs: number): Promise<void> {
    if (this.status() !== 'locating') return Promise.resolve();
    return new Promise((resolve) => {
      this.waiting.push(resolve);
      setTimeout(resolve, maxWaitMs);
    });
  }

  private accept({ coords }: GeolocationPosition): void {
    const next = { lat: coords.latitude, lon: coords.longitude, accuracy: Math.round(coords.accuracy) };
    const previous = this.coords();
    if (!previous || metersBetween(previous, next) >= MIN_MOVE_METERS) this.coords.set(next);
    this.settle('granted');
  }

  private settle(status: 'granted' | 'denied'): void {
    this.status.set(status);
    for (const resolve of this.waiting.splice(0)) resolve();
  }
}
