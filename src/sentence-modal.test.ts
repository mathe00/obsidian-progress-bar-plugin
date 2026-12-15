/**
 * Tests for the sentence-log modal, including the optional voice
 * input path (Web Speech API faked here; absent API = no mic button).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { SentenceLogModal } from './sentence-modal';

class FakeRecognition {
  static instances: FakeRecognition[] = [];
  lang = '';
  onresult:
    | ((event: {
        results: ArrayLike<ArrayLike<{ transcript: string }>>;
      }) => void)
    | null = null;
  started = false;
  constructor() {
    FakeRecognition.instances.push(this);
  }
  start(): void {
    this.started = true;
  }
  emit(transcript: string): void {
    this.onresult?.({ results: [[{ transcript }]] });
  }
}

function installSpeechRecognition(): void {
  FakeRecognition.instances = [];
  Object.defineProperty(window, 'SpeechRecognition', {
    value: FakeRecognition,
    configurable: true,
  });
}

function inputOf(modal: SentenceLogModal): HTMLInputElement {
  const input = modal.contentEl.querySelector<HTMLInputElement>('input');
  if (input === null) throw new Error('no input');
  return input;
}

describe('SentenceLogModal', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    delete (window as unknown as Record<string, unknown>)['SpeechRecognition'];
  });

  it('submits typed text on Log it', () => {
    const onSubmit = vi.fn();
    const modal = new SentenceLogModal({} as never, onSubmit);
    modal.open();
    inputOf(modal).value = 'Water +250';
    const button = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Log it'
    ) as HTMLElement;
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onSubmit).toHaveBeenCalledWith('Water +250');
  });

  it('offers voice input only when SpeechRecognition exists', () => {
    const modal = new SentenceLogModal({} as never, () => undefined);
    modal.open();
    expect(document.body.textContent).not.toContain('🎤');
  });

  it('fills the input from a dictated transcript (never auto-submits)', () => {
    installSpeechRecognition();
    const onSubmit = vi.fn();
    const modal = new SentenceLogModal({} as never, onSubmit);
    modal.open();
    const mic = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Speak')
    ) as HTMLElement;
    expect(mic).not.toBeUndefined();
    mic.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const recognition = FakeRecognition.instances[0];
    expect(recognition?.started).toBe(true);
    recognition?.emit('Water +250');
    expect(inputOf(modal).value).toBe('Water +250');
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
