import * as fs from 'fs';
import * as path from 'path';

export interface ParsedSkillDocument {
  frontmatter: {
    name?: string;
    description?: string;
    license?: string;
    compatibility?: string;
    allowedTools?: string[];
    metadata?: Record<string, string>;
    userInvocable?: boolean;
    disableModelInvocation?: boolean;
    argumentHint?: string;
  };
  body: string;
}

const COMPANION_SUBDIRS = ['scripts', 'references', 'assets'] as const;
const MAX_COMPANION_FILES = 24;

function stripScalarQuotes(raw: string): string {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function parseBooleanValue(val: string | undefined, fallback: boolean): boolean {
  if (val === undefined) return fallback;
  const norm = stripScalarQuotes(val).toLowerCase();
  if (norm === 'true' || norm === 'yes') return true;
  if (norm === 'false' || norm === 'no') return false;
  return fallback;
}

function parseAllowedToolsValue(raw: string | string[]): string[] | undefined {
  const items = Array.isArray(raw)
    ? raw
    : raw
        .replace(/^\[|\]$/g, '')
        .split(/[\s,]+/)
        .map((t) => stripScalarQuotes(t.trim()));
  const cleaned = items.map((t) => t.trim()).filter(Boolean);
  return cleaned.length > 0 ? cleaned : undefined;
}

export function normalizeSkillId(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Zero-dependency YAML frontmatter parser compatible with the Agent Skills
 * open specification (`agentskills.io` `SKILL.md`).
 */
export function parseSkillMarkdown(rawContent: string): ParsedSkillDocument {
  const normalized = String(rawContent || '').replace(/\r\n/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!match) {
    return { frontmatter: {}, body: normalized.trim() };
  }

  const lines = match[1].split('\n');
  const body = normalized.slice(match[0].length).trim();
  const scalars: Record<string, string> = {};
  const listFields: Record<string, string[]> = {};
  const metadataMap: Record<string, string> = {};

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) {
      i++;
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) {
      i++;
      continue;
    }
    const key = kv[1].toLowerCase();
    const rest = kv[2].trim();

    if (rest === '|' || rest === '>' || rest === '|-' || rest === '>-') {
      const folded = rest.startsWith('>');
      const blockLines: string[] = [];
      i++;
      while (i < lines.length && (/^\s+/.test(lines[i]) || lines[i].trim() === '')) {
        blockLines.push(lines[i].replace(/^\s{2}/, ''));
        i++;
      }
      scalars[key] = folded
        ? blockLines.map((l) => l.trim()).filter(Boolean).join(' ')
        : blockLines.join('\n').trim();
      continue;
    }

    if (!rest) {
      i++;
      const subItems: string[] = [];
      while (i < lines.length && /^\s+/.test(lines[i])) {
        const sub = lines[i].trim();
        if (key === 'metadata') {
          const mkv = sub.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.+)$/);
          if (mkv) metadataMap[mkv[1]] = stripScalarQuotes(mkv[2]);
        } else if (sub.startsWith('- ')) {
          subItems.push(stripScalarQuotes(sub.slice(2)));
        }
        i++;
      }
      if (subItems.length > 0) listFields[key] = subItems;
      continue;
    }

    scalars[key] = stripScalarQuotes(rest);
    i++;
  }

  const rawAllowed =
    listFields['allowed-tools'] ||
    listFields['allowedtools'] ||
    scalars['allowed-tools'] ||
    scalars['allowedtools'];

  return {
    frontmatter: {
      name: scalars['name'] || undefined,
      description: scalars['description'] || undefined,
      license: scalars['license'] || undefined,
      compatibility: scalars['compatibility'] || undefined,
      allowedTools: rawAllowed ? parseAllowedToolsValue(rawAllowed) : undefined,
      metadata: Object.keys(metadataMap).length > 0 ? metadataMap : undefined,
      userInvocable: parseBooleanValue(scalars['user-invocable'] ?? scalars['userinvocable'], true),
      disableModelInvocation: parseBooleanValue(scalars['disable-model-invocation'] ?? scalars['disablemodelinvocation'], false),
      argumentHint: scalars['argument-hint'] || scalars['argumenthint'] || undefined,
    },
    body,
  };
}

export function summarizeMarkdownBody(body: string): string {
  for (const line of body.split('\n')) {
    const clean = line.replace(/^#+\s*/, '').replace(/^[-*]\s+/, '').trim();
    if (clean && !clean.startsWith('```')) {
      return clean.length > 180 ? `${clean.slice(0, 177)}...` : clean;
    }
  }
  return 'Workspace skill instructions.';
}

export function listCompanionAssets(skillDir: string): {
  dirs: Array<'scripts' | 'references' | 'assets'>;
  files: string[];
} {
  const dirs: Array<'scripts' | 'references' | 'assets'> = [];
  const files: string[] = [];
  for (const sub of COMPANION_SUBDIRS) {
    const fullSub = path.join(skillDir, sub);
    try {
      if (!fs.existsSync(fullSub) || !fs.statSync(fullSub).isDirectory()) continue;
      dirs.push(sub);
      for (const entry of fs.readdirSync(fullSub)) {
        if (files.length >= MAX_COMPANION_FILES) break;
        const entryFull = path.join(fullSub, entry);
        if (fs.statSync(entryFull).isFile()) {
          files.push(`${sub}/${entry}`);
        }
      }
    } catch {
      // Ignore unreadable companion directory
    }
  }
  return { dirs, files };
}

export function resolveSkillFileInDir(dirPath: string): string | null {
  for (const candidate of ['SKILL.md', 'skill.md']) {
    const full = path.join(dirPath, candidate);
    try {
      if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
    } catch {
      // Ignore stat error
    }
  }
  return null;
}
