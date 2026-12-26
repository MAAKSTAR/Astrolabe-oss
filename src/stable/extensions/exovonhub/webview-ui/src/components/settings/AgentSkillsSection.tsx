import type { AgentsMdSummary, SkillSummary } from '../../utils/slashCommandMatch';
import { SkillFileIcon } from './SkillFileIcon';

export interface AgentSkillsSectionProps {
  skills: SkillSummary[];
  agentsMdDocs: AgentsMdSummary[];
  onRefresh: () => void;
  onCreateSkill: () => void;
  onOpenFile: (filePath: string) => void;
}

export function AgentSkillsSection({
  skills,
  agentsMdDocs,
  onRefresh,
  onCreateSkill,
  onOpenFile,
}: AgentSkillsSectionProps) {
  return (
    <section className="space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pb-3 border-b border-white/[0.07]">
        <div>
          <h3 className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">
            Open Skills (SKILL.md) &amp; AGENTS.md
          </h3>
          <p className="text-xs text-zinc-500 mt-1">
            Tag any skill in chat with <span className="font-mono text-zinc-300">/skill-name</span>. Discovered from{' '}
            <span className="font-mono text-zinc-400">.exovon/skills</span>,{' '}
            <span className="font-mono text-zinc-400">.agents/skills</span>, and{' '}
            <span className="font-mono text-zinc-400">.claude/skills</span>.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onRefresh}
            className="px-2.5 py-1.5 rounded-md text-xs text-zinc-300 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
          >
            Refresh
          </button>
          <button
            type="button"
            onClick={onCreateSkill}
            className="px-3 py-1.5 rounded-md text-xs font-medium bg-sky-500/90 hover:bg-sky-400 text-zinc-950 transition-colors cursor-pointer"
          >
            + New SKILL.md
          </button>
        </div>
      </div>

      {skills.length === 0 ? (
        <div className="text-xs text-zinc-500 py-4">
          No <span className="font-mono text-zinc-400">SKILL.md</span> files discovered yet. Click{' '}
          <span className="text-zinc-300">+ New SKILL.md</span> or type <span className="font-mono">/</span> in chat.
        </div>
      ) : (
        <div className="max-h-72 overflow-y-auto astrolabe-card-scroll pr-2 divide-y divide-white/[0.05]">
          {skills.map((s) => {
            const scopeTone =
              s.scope === 'project'
                ? 'text-emerald-400/90'
                : 'text-sky-400/80';
            return (
              <div
                key={`${s.scope}-${s.id}`}
                className="group flex items-start gap-3 py-2.5 px-1.5 rounded-md hover:bg-white/[0.03] transition-colors"
              >
                <SkillFileIcon variant={s.scope} className="w-5 h-5 shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-[12.5px] font-medium text-zinc-100">/{s.id}</span>
                    <span className={`text-[10px] font-mono ${scopeTone}`}>{s.scope}</span>
                    <span className="text-[10px] font-mono text-zinc-600">SKILL.md</span>
                    {s.companionDirs && s.companionDirs.length > 0 && (
                      <span className="text-[10px] font-mono text-zinc-500">
                        +{s.companionDirs.join(', ')}
                      </span>
                    )}
                  </div>
                  <p className="text-[11.5px] text-zinc-400 line-clamp-1 mt-0.5 leading-relaxed">
                    {s.description}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenFile(s.skillFilePath)}
                  className="px-2 py-1 rounded text-[11px] font-medium text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.07] shrink-0 transition-colors cursor-pointer"
                >
                  Edit
                </button>
              </div>
            );
          })}
        </div>
      )}

      {agentsMdDocs.length > 0 && (
        <div className="pt-3 border-t border-white/[0.06] space-y-1">
          <div className="text-[10px] font-semibold text-zinc-500 uppercase tracking-wider pb-1">
            Active AGENTS.md
          </div>
          <div className="divide-y divide-white/[0.05]">
            {agentsMdDocs.map((doc) => (
              <div
                key={doc.filePath}
                className="flex items-center gap-2.5 py-2 px-1.5 rounded-md hover:bg-white/[0.03] transition-colors"
              >
                <SkillFileIcon variant="agents" className="w-4 h-4 shrink-0" />
                <span className="font-mono text-xs text-zinc-200 truncate flex-1">
                  {doc.relativePath} <span className="text-zinc-500">({doc.scope})</span>
                </span>
                <button
                  type="button"
                  onClick={() => onOpenFile(doc.filePath)}
                  className="text-[11px] text-sky-400/90 hover:text-sky-300 shrink-0 cursor-pointer"
                >
                  Open
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
