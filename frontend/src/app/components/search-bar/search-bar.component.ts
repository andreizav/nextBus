import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal } from '@angular/core';
import type { WidgetLang } from '../../models/bus.models';
import { VoiceRecognitionService } from '../../services/voice-recognition.service';
import { MESSAGES } from '../../shared/i18n';
import { IconComponent } from '../icon/icon.component';

@Component({
  selector: 'nb-search-bar',
  standalone: true,
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form role="search" (submit)="onSubmit($event, field)">
      <nb-icon name="search" />
      <input
        #field
        type="search"
        enterkeyhint="search"
        autocomplete="off"
        [value]="query()"
        (input)="query.set(field.value)"
        [placeholder]="t().searchPlaceholder"
        [attr.aria-label]="t().searchPlaceholder"
      />
      @if (query()) {
        <button type="button" class="icon-btn" (click)="query.set(''); field.focus()" [attr.aria-label]="t().searchClear">
          <nb-icon name="close" />
        </button>
        <button type="submit" class="go" [disabled]="busy()">{{ t().searchGo }}</button>
      } @else if (voice.isSupported()) {
        <button
          type="button"
          class="icon-btn"
          [class.recording]="voice.isListening()"
          (click)="toggleVoice()"
          [attr.aria-label]="voice.isListening() ? t().voiceStop : t().voiceStart"
        >
          <nb-icon name="mic" />
        </button>
      }
    </form>
  `,
  styles: `
    form {
      display: flex; align-items: center; gap: 0.25rem; min-block-size: 3.5rem; padding-inline: 1rem 0.375rem;
      border: 1px solid var(--border-strong); border-radius: 1.75rem; background: var(--surface); color: var(--text-2);
    }
    form:focus-within { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
    input {
      flex: 1; min-inline-size: 0; padding: 0.75rem 0.5rem; border: 0; outline: 0; background: none;
      color: var(--text); font: inherit; text-overflow: ellipsis; appearance: none;
    }
    input::placeholder { color: var(--text-2); opacity: 1; }
    input::-webkit-search-cancel-button { display: none; }
    .go { min-block-size: 2.75rem; padding-inline: 1rem; border: 0; border-radius: 1.375rem; background: var(--accent); color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
    .go:disabled { opacity: 0.6; }
    .recording { background: var(--danger-soft); color: var(--danger); }
  `
})
export class SearchBarComponent {
  protected readonly voice = inject(VoiceRecognitionService);

  readonly lang = input.required<WidgetLang>();
  readonly busy = input(false);
  /** Text of the search that is on the screen; empty on the start screen. */
  readonly value = input('');
  readonly searchSubmitted = output<string>();

  protected readonly query = signal('');
  protected readonly t = computed(() => MESSAGES[this.lang()]);

  constructor() {
    effect(() => this.query.set(this.value()));
    effect(() => {
      const heard = this.voice.transcript();
      if (this.voice.isListening() && heard) this.query.set(heard);
    });
  }

  protected onSubmit(event: Event, field: HTMLInputElement): void {
    event.preventDefault();
    const query = this.query().trim();
    if (!query) return;
    field.blur();
    this.searchSubmitted.emit(query);
  }

  protected toggleVoice(): void {
    this.voice.startListening(this.lang(), (text) => {
      this.query.set(text);
      this.searchSubmitted.emit(text);
    });
  }
}
