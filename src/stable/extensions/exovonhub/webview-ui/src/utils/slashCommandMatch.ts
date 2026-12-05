import { scoreWorkspaceFuzzy } from './fuzzyFileMatch';

export interface SkillSummary {
  id: string;
  name: string;
  description: string;
  scope: 'project' | 'user';
  sourceRoot?: string;
  skillFilePath: string;
  userInvocable?: boolean;
  disableModelInvocation?: boolean;
  argumentHint?: string;
  companionDirs?: Array<'scripts' | 'references' | 'assets'>;
}

export interface AgentsMdSummary {
  scope: 'project' | 'user';
  filePath: string;
  relativePath: string;
}

export interface SlashQueryRange {
  start: number;
  end: number;
  query: string;
}

export interface SlashCommandOption {
  key: string;
  kind: 'skill' | 'action';
  id: string;
  label: string;
  description: string;
  badge?: string;
  skill?: SkillSummary;
}

const SLASH_QUERY_RE = /(?:^|\s)(\/[^\s/]*)$/;

export function detectSlashQuery(value: string, cursorPos: number): SlashQueryRange | null {
  const safeCursor = Math.max(0, Math.min(cursorPos, value.length));
  const beforeCursor = value.slice(0, safeCursor);
  const match = beforeCursor.match(SLASH_QUERY_RE);
  if (!match) return null;
  const token = match[1];
  const start = safeCursor - token.length;
  return { start, end: safeCursor, query: token.slice(1) };
}

export function applySlashReplacement(
  value: string,
  range: { start: number; end: number },
  insertText = '',
): { nextValue: string; nextCursor: number } {
  const before = value.slice(0, range.start);
  const after = value.slice(range.end);
  if (!insertText) {
    const trimmedAfter = before.endsWith(' ') && after.startsWith(' ') ? after.slice(1) : after;
    return { nextValue: `${before}${trimmedAfter}`, nextCursor: before.length };
  }
  const nextValue = `${before}${insertText}${after}`;
  return { nextValue, nextCursor: before.length + insertText.length };
}

export function buildSlashOptions(params: {
  query: string;
  skills: SkillSummary[];
}): SlashCommandOption[] {
  const q = params.query.trim().toLowerCase();
  const invocableSkills = (params.skills || []).filter((s) => s.userInvocable !== false);
  const scored: Array<{ option: SlashCommandOption; score: number }> = [];

  for (const skill of invocableSkills) {
    const scopeLabel = skill.sourceRoot
      ? skill.sourceRoot.replace(/\/skills$/i, '').replace(/^\./, '')
      : skill.scope;
    const option: SlashCommandOption = {
      key: `skill:${skill.id}`,
      kind: 'skill',
      id: skill.id,
      label: skill.id,
      description: skill.description || 'SKILL.md workflow instructions',
      badge: scopeLabel,
      skill,
    };
    if (!q) {
      scored.push({ option, score: skill.scope === 'project' ? 900 : 800 });
    } else {
      const nameScore = scoreWorkspaceFuzzy(q, skill.id);
      const descScore = skill.description.toLowerCase().includes(q) ? 350 : 0;
      const best = Math.max(nameScore, descScore);
      if (best > 0) scored.push({ option, score: best + 200 });
    }
  }

  const actions: Array<{ id: string; label: string; description: string }> = [
    { id: 'compact', label: '/compact', description: 'Compact active KV context while keeping essential state' },
    { id: 'clear', label: '/clear', description: 'Reset active conversation KV context' },
  ];
  for (const act of actions) {
    const option: SlashCommandOption = {
      key: `action:${act.id}`,
      kind: 'action',
      id: act.id,
      label: act.label,
      description: act.description,
      badge: 'cmd',
    };
    if (!q) {
      scored.push({ option, score: 250 });
    } else {
      const s = scoreWorkspaceFuzzy(q, act.id);
      if (s > 0) scored.push({ option, score: s });
    }
  }

  return scored
    .sort((a, b) => b.score - a.score || a.option.label.localeCompare(b.option.label))
    .slice(0, 14)
    .map((entry) => entry.option);
}
