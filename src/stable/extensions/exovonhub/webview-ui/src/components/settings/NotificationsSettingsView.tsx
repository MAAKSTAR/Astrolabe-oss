import type { AstrolabeNotificationPreferences } from '../../utils/uiPreferences';

export interface NotificationsSettingsViewProps {
  prefs: AstrolabeNotificationPreferences;
  onChange: (patch: Partial<AstrolabeNotificationPreferences>) => void;
}

function SettingSwitch({
  label,
  checked,
  onToggle,
}: {
  label: string;
  checked: boolean;
  onToggle: (next: boolean) => void;
}) {
  return (
    <label className="relative inline-flex items-center cursor-pointer shrink-0">
      <input
        type="checkbox"
        aria-label={label}
        checked={checked}
        onChange={(e) => onToggle(e.target.checked)}
        className="sr-only peer"
      />
      <div className="w-9 h-5 bg-white/[0.10] border border-white/[0.08] rounded-full peer peer-checked:bg-sky-500/80 peer-checked:border-sky-400/50 transition-colors after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-zinc-200 after:rounded-full after:h-4 after:w-4 after:transition-transform peer-checked:after:translate-x-4 peer-checked:after:bg-white" />
    </label>
  );
}

export function NotificationsSettingsView({
  prefs,
  onChange,
}: NotificationsSettingsViewProps) {
  return (
    <div className="max-w-3xl space-y-6 animate-in fade-in duration-200">
      <section className="space-y-1">
        <h3 className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider pb-2 border-b border-white/[0.07]">
          Alerts &amp; Logging
        </h3>

        <div className="divide-y divide-white/[0.06]">
          <div className="py-4 flex items-center justify-between gap-6">
            <div>
              <h4 className="text-sm font-medium text-zinc-100">Task Completion Sounds</h4>
              <p className="text-xs text-zinc-400 mt-0.5">
                Play a subtle two-note chime when the agent finishes a run.
              </p>
            </div>
            <SettingSwitch
              label="Task Completion Sounds"
              checked={prefs.taskCompletionSounds}
              onToggle={(next) => onChange({ taskCompletionSounds: next })}
            />
          </div>

          <div className="py-4 flex items-center justify-between gap-6">
            <div>
              <h4 className="text-sm font-medium text-zinc-100">Desktop Notifications</h4>
              <p className="text-xs text-zinc-400 mt-0.5">
                Show an IDE/OS notification banner when a long task completes.
              </p>
            </div>
            <SettingSwitch
              label="Desktop Notifications"
              checked={prefs.desktopNotifications}
              onToggle={(next) => onChange({ desktopNotifications: next })}
            />
          </div>

          <div className="py-4 flex items-center justify-between gap-6">
            <div>
              <h4 className="text-sm font-medium text-zinc-100">Verbose Thinking Logs</h4>
              <p className="text-xs text-zinc-400 mt-0.5">
                Display detailed background reasoning activity in the chat timeline.
              </p>
            </div>
            <SettingSwitch
              label="Verbose Thinking Logs"
              checked={prefs.verboseThinkingLogs}
              onToggle={(next) => onChange({ verboseThinkingLogs: next })}
            />
          </div>
        </div>
      </section>
    </div>
  );
}
