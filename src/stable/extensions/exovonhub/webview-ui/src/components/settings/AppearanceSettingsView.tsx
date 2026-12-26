import type { AstrolabeUiPreferences, ChatUiTheme } from '../../utils/uiPreferences';

export interface AppearanceSettingsViewProps {
  prefs: AstrolabeUiPreferences;
  onChange: (patch: Partial<AstrolabeUiPreferences>) => void;
}

export function AppearanceSettingsView({
  prefs,
  onChange,
}: AppearanceSettingsViewProps) {
  return (
    <div className="max-w-3xl space-y-6 animate-in fade-in duration-200">
      <section className="space-y-1">
        <h3 className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider pb-2 border-b border-white/[0.07]">
          Appearance
        </h3>

        <div className="divide-y divide-white/[0.06]">
          <div className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h4 className="text-sm font-medium text-zinc-100">Chat UI Theme</h4>
              <p className="text-xs text-zinc-400 mt-0.5">
                Controls surface contrast and subtle backdrop tint across Astrolabe panels.
              </p>
            </div>
            <select
              aria-label="Chat UI Theme"
              value={prefs.chatTheme}
              onChange={(e) => onChange({ chatTheme: e.target.value as ChatUiTheme })}
              className="bg-white/[0.05] hover:bg-white/[0.07] border border-white/[0.10] rounded-lg px-3 py-2 text-xs text-zinc-100 focus:border-sky-500/60 outline-none cursor-pointer sm:w-56 shrink-0 transition-colors"
            >
              <option value="glass" className="bg-[#232327]">Astrolabe Default</option>
              <option value="obsidian" className="bg-[#232327]">Soft Obsidian</option>
              <option value="native" className="bg-[#232327]">VSCodium Native</option>
            </select>
          </div>

          <div className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h4 className="text-sm font-medium text-zinc-100">Code Block Font Size</h4>
              <p className="text-xs text-zinc-400 mt-0.5">
                Adjust monospace font size for code snippets and terminal outputs in chat.
              </p>
            </div>
            <div className="flex items-center gap-3 sm:w-56 shrink-0">
              <input
                type="range"
                aria-label="Code Block Font Size"
                min={10}
                max={18}
                step={1}
                value={prefs.codeBlockFontSize}
                onChange={(e) => onChange({ codeBlockFontSize: Number(e.target.value) })}
                className="flex-1 h-1 bg-white/[0.12] rounded-lg appearance-none cursor-pointer accent-sky-400"
              />
              <span className="text-xs font-mono text-zinc-300 w-9 text-right tabular-nums">
                {prefs.codeBlockFontSize}px
              </span>
            </div>
          </div>

          <div className="py-4 flex items-center justify-between gap-6">
            <div>
              <h4 className="text-sm font-medium text-zinc-100">Micro-Animations</h4>
              <p className="text-xs text-zinc-400 mt-0.5">
                Smooth rolling transitions and fade-in sweeps. Turn off to reduce GPU usage.
              </p>
            </div>
            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                type="checkbox"
                aria-label="Micro-Animations"
                checked={prefs.microAnimations}
                onChange={(e) => onChange({ microAnimations: e.target.checked })}
                className="sr-only peer"
              />
              <div className="w-9 h-5 bg-white/[0.10] border border-white/[0.08] rounded-full peer peer-checked:bg-sky-500/80 peer-checked:border-sky-400/50 transition-colors after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-zinc-200 after:rounded-full after:h-4 after:w-4 after:transition-transform peer-checked:after:translate-x-4 peer-checked:after:bg-white" />
            </label>
          </div>
        </div>
      </section>
    </div>
  );
}
