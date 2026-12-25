import { bootstrapApplication } from '@angular/platform-browser';
import { NextBusWidgetComponent } from './app/components/next-bus-widget/next-bus-widget.component';

// The host page of an embedded widget decides about its own caching.
const embedded = window.top !== window || new URLSearchParams(location.search).get('entry_context') === 'mcp';
if (!embedded && 'serviceWorker' in navigator && location.hostname !== 'localhost') {
  window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js').catch(() => undefined));
}

bootstrapApplication(NextBusWidgetComponent).catch((err) => console.error(err));
