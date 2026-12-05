import type { AgentsMdSummary, SkillSummary } from '../../utils/slashCommandMatch';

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
    <div className="glass-panel-dark rounded-2xl p-6">
      <div className="flex items-center justify-between gap-3 mb-4">
        <div>
          <h3 className="text-sm font-bold text-white tracking-wide uppercase">
            Open Skills (SKILL.md) &amp; AGENTS.md
          </h3>
          <p className="text-xs text-zinc-400 mt-0.5">
            Tag any skill in chat with <span className="font-mono text-zinc-200">/skill-name</span>. Discovered from{' '}
            <span className="font-mono text-zinc-300">.exovon/skills</span>,{' '}
            <span className="font-mono text-zinc-300">.agents/skills</span>, and{' '}
            <span className="font-mono text-zinc-300">.claude/skills</span>.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onRefresh}
            className="px-3 py-1.5 rounded-lg text-xs bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-zinc-300 transition-colors cursor-pointer"
          >
            Refresh
          </button>
          <button
            type="button"
            onClick={onCreateSkill}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-sky-600 hover:bg-sky-500 text-white transition-colors cursor-pointer"
          >
            + New SKILL.md
          </button>
        </div>
      </div>

      {skills.length === 0 ? (
        <div className="text-xs text-zinc-500 py-3">
          No <span className="font-mono">SKILL.md</span> files discovered yet. Click{' '}
          <span className="text-zinc-300">+ New SKILL.md</span> or type <span className="font-mono">/</span> in chat.
        </div>
      ) : (
        <div className="space-y-2 max-h-64 overflow-y-auto scrollbar-thin">
          {skills.map((s) => (
            <div
              key={`${s.scope}-${s.id}`}
              className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-zinc-950/60 border border-white/[0.07]"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs text-zinc-100">/{s.id}</span>
                  <span className="text-[10px] font-mono text-zinc-500">{s.scope}</span>
                  {s.companionDirs && s.companionDirs.length > 0 && (
                    <span className="text-[10px] font-mono text-zinc-500">
                      [{s.companionDirs.join('/')}]
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-zinc-400 truncate mt-0.5">{s.description}</div>
              </div>
              <button
                type="button"
                onClick={() => onOpenFile(s.skillFilePath)}
                className="px-2.5 py-1 rounded-lg text-[11px] bg-white/[0.04] hover:bg-white/[0.09] border border-white/10 text-zinc-300 shrink-0 cursor-pointer"
              >
                Edit
              </button>
            </div>
          ))}
        </div>
      )}

      {agentsMdDocs.length > 0 && (
        <div className="mt-4 pt-3 border-t border-white/[0.06] space-y-1.5">
          <div className="text-[11px] font-mono text-zinc-400 uppercase tracking-wider">Active AGENTS.md</div>
          {agentsMdDocs.map((doc) => (
            <div key={doc.filePath} className="flex items-center justify-between text-xs text-zinc-300">
              <span className="font-mono truncate">
                {doc.relativePath} <span className="text-zinc-500">({doc.scope})</span>
              </span>
              <button
                type="button"
                onClick={() => onOpenFile(doc.filePath)}
                className="text-[11px] text-sky-400 hover:underline shrink-0 cursor-pointer"
              >
                Open
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
