export type ChatUiTheme = 'glass' | 'obsidian' | 'native';

export interface AstrolabeUiPreferences {
  chatTheme: ChatUiTheme;
  codeBlockFontSize: number;
  microAnimations: boolean;
}

export interface AstrolabeNotificationPreferences {
  taskCompletionSounds: boolean;
  desktopNotifications: boolean;
  verboseThinkingLogs: boolean;
}

export function applyAstrolabeUiPreferences(prefs: Partial<AstrolabeUiPreferences>): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (prefs.chatTheme) {
    root.dataset.astrolabeTheme = prefs.chatTheme;
  }
  if (typeof prefs.codeBlockFontSize === 'number' && Number.isFinite(prefs.codeBlockFontSize)) {
    const clamped = Math.max(10, Math.min(18, Math.round(prefs.codeBlockFontSize)));
    root.style.setProperty('--astrolabe-code-font-size', `${clamped}px`);
  }
  if (typeof prefs.microAnimations === 'boolean') {
    root.dataset.astrolabeAnimations = prefs.microAnimations ? 'on' : 'off';
  }
}

export function playCompletionChime(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [587.33, 880]; // Subtle D5 -> A5 fifth chime
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.085);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.085);
      gain.gain.exponentialRampToValueAtTime(0.045, now + idx * 0.085 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.085 + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.085);
      osc.stop(now + idx * 0.085 + 0.26);
    });
    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 600);
  } catch {
    // Ignore audio context restrictions in headless webviews
  }
}
