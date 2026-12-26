import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  listCompanionAssets,
  normalizeSkillId,
  parseSkillMarkdown,
  resolveSkillFileInDir,
  summarizeMarkdownBody,
  type ParsedSkillDocument,
} from './skillFrontmatter';

export { normalizeSkillId, parseSkillMarkdown, type ParsedSkillDocument };

export type SkillScope = 'project' | 'user';

export interface DiscoveredSkill {
  id: string;
  name: string;
  description: string;
  scope: SkillScope;
  sourceRoot: string;
  sourceDir: string;
  skillFilePath: string;
  license?: string;
  compatibility?: string;
  allowedTools?: string[];
  metadata?: Record<string, string>;
  userInvocable: boolean;
  disableModelInvocation: boolean;
  argumentHint?: string;
  companionDirs: Array<'scripts' | 'references' | 'assets'>;
  companionFiles: string[];
}

export interface AgentsMdDoc {
  scope: SkillScope;
  filePath: string;
  relativePath: string;
  content: string;
}

export interface SkillCatalogSnapshot {
  skills: DiscoveredSkill[];
  agentsMdDocs: AgentsMdDoc[];
}

export interface DiscoverSkillsOptions {
  builtinSkillsDir?: string | null;
}

const MAX_SKILL_BODY_CHARS = 12000;

/**
 * Resolves the bundled built-in `skills/` directory across both webpack (`dist/`)
 * and TypeScript/Vitest (`src/agent/` or `out/agent/`) layouts.
 */
export function resolveBuiltinSkillsDir(): string | null {
  const candidates = [
    path.resolve(__dirname, '..', 'skills'),
    path.resolve(__dirname, '..', '..', 'skills'),
  ];
  for (const dir of candidates) {
    try {
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        return dir;
      }
    } catch {
      // Ignore inaccessible candidate directory
    }
  }
  return null;
}

function toDiscoveredSkill(params: {
  fallbackName: string;
  scope: SkillScope;
  sourceRoot: string;
  sourceDir: string;
  skillFilePath: string;
  scanCompanions: boolean;
}): DiscoveredSkill | null {
  const raw = fs.readFileSync(params.skillFilePath, 'utf8');
  const parsed = parseSkillMarkdown(raw);
  const name = parsed.frontmatter.name || params.fallbackName;
  const id = normalizeSkillId(name);
  if (!id) return null;
  const companions = params.scanCompanions
    ? listCompanionAssets(params.sourceDir)
    : { dirs: [] as Array<'scripts' | 'references' | 'assets'>, files: [] as string[] };
  return {
    id,
    name,
    description: parsed.frontmatter.description || summarizeMarkdownBody(parsed.body),
    scope: params.scope,
    sourceRoot: params.sourceRoot,
    sourceDir: params.sourceDir,
    skillFilePath: params.skillFilePath,
    license: parsed.frontmatter.license,
    compatibility: parsed.frontmatter.compatibility,
    allowedTools: parsed.frontmatter.allowedTools,
    metadata: parsed.frontmatter.metadata,
    userInvocable: parsed.frontmatter.userInvocable !== false,
    disableModelInvocation: parsed.frontmatter.disableModelInvocation === true,
    argumentHint: parsed.frontmatter.argumentHint,
    companionDirs: companions.dirs,
    companionFiles: companions.files,
  };
}

export function discoverSkillsSnapshot(
  workspaceRoot?: string,
  homeDir?: string,
  options?: DiscoverSkillsOptions,
): SkillCatalogSnapshot {
  const resolvedHomeDir = homeDir ?? os.homedir();
  const builtinDir =
    options?.builtinSkillsDir !== undefined
      ? options.builtinSkillsDir
      : homeDir === undefined
        ? resolveBuiltinSkillsDir()
        : null;

  const skills: DiscoveredSkill[] = [];
  const seenIds = new Set<string>();
  const visitedDirs = new Set<string>();

  const scanRoots: Array<{ dir: string; scope: SkillScope; label: string; allowFlatMd: boolean }> = [];
  if (workspaceRoot) {
    scanRoots.push(
      { dir: path.join(workspaceRoot, '.exovon', 'skills'), scope: 'project', label: '.exovon/skills', allowFlatMd: true },
      { dir: path.join(workspaceRoot, '.astrolabe', 'skills'), scope: 'project', label: '.astrolabe/skills', allowFlatMd: true },
      { dir: path.join(workspaceRoot, '.agents', 'skills'), scope: 'project', label: '.agents/skills', allowFlatMd: false },
      { dir: path.join(workspaceRoot, '.claude', 'skills'), scope: 'project', label: '.claude/skills', allowFlatMd: false },
    );
  }
  scanRoots.push(
    { dir: path.join(resolvedHomeDir, '.exovon', 'skills'), scope: 'user', label: '~/.exovon/skills', allowFlatMd: true },
    { dir: path.join(resolvedHomeDir, '.astrolabe', 'skills'), scope: 'user', label: '~/.astrolabe/skills', allowFlatMd: true },
    { dir: path.join(resolvedHomeDir, '.agents', 'skills'), scope: 'user', label: '~/.agents/skills', allowFlatMd: false },
    { dir: path.join(resolvedHomeDir, '.claude', 'skills'), scope: 'user', label: '~/.claude/skills', allowFlatMd: false },
  );
  if (builtinDir) {
    scanRoots.push({ dir: builtinDir, scope: 'user', label: 'astrolabe/skills', allowFlatMd: false });
  }

  for (const root of scanRoots) {
    try {
      if (!fs.existsSync(root.dir) || !fs.statSync(root.dir).isDirectory()) continue;
      const realRoot = fs.realpathSync(root.dir);
      if (visitedDirs.has(realRoot)) continue;
      visitedDirs.add(realRoot);

      const entries = fs.readdirSync(root.dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        const entryPath = path.join(root.dir, entry.name);
        let isDir = entry.isDirectory();
        let isFile = entry.isFile();
        if (entry.isSymbolicLink()) {
          try {
            const st = fs.statSync(entryPath);
            isDir = st.isDirectory();
            isFile = st.isFile();
          } catch {
            continue;
          }
        }

        let candidate: DiscoveredSkill | null = null;
        if (isDir) {
          const skillMd = resolveSkillFileInDir(entryPath);
          if (skillMd) {
            candidate = toDiscoveredSkill({
              fallbackName: entry.name,
              scope: root.scope,
              sourceRoot: root.label,
              sourceDir: entryPath,
              skillFilePath: skillMd,
              scanCompanions: true,
            });
          }
        } else if (isFile && root.allowFlatMd && entry.name.toLowerCase().endsWith('.md')) {
          candidate = toDiscoveredSkill({
            fallbackName: entry.name.replace(/\.md$/i, ''),
            scope: root.scope,
            sourceRoot: root.label,
            sourceDir: root.dir,
            skillFilePath: entryPath,
            scanCompanions: false,
          });
        }
        if (candidate && !seenIds.has(candidate.id)) {
          seenIds.add(candidate.id);
          skills.push(candidate);
        }
      }
    } catch {
      // Ignore inaccessible skill directory
    }
  }

  const agentsMdDocs: AgentsMdDoc[] = [];
  const seenAgentDocs = new Set<string>();
  const agentCandidates: Array<{ filePath: string; scope: SkillScope; rel: string }> = [];
  if (workspaceRoot) {
    agentCandidates.push(
      { filePath: path.join(workspaceRoot, 'AGENTS.md'), scope: 'project', rel: 'AGENTS.md' },
      { filePath: path.join(workspaceRoot, '.agents', 'AGENTS.md'), scope: 'project', rel: '.agents/AGENTS.md' },
      { filePath: path.join(workspaceRoot, '.exovon', 'AGENTS.md'), scope: 'project', rel: '.exovon/AGENTS.md' },
    );
  }
  agentCandidates.push(
    { filePath: path.join(resolvedHomeDir, '.exovon', 'AGENTS.md'), scope: 'user', rel: '~/.exovon/AGENTS.md' },
    { filePath: path.join(resolvedHomeDir, '.agents', 'AGENTS.md'), scope: 'user', rel: '~/.agents/AGENTS.md' },
  );

  for (const cand of agentCandidates) {
    try {
      if (!fs.existsSync(cand.filePath) || !fs.statSync(cand.filePath).isFile()) continue;
      const real = fs.realpathSync(cand.filePath);
      if (seenAgentDocs.has(real)) continue;
      seenAgentDocs.add(real);
      const content = fs.readFileSync(cand.filePath, 'utf8').trim();
      if (content) {
        agentsMdDocs.push({ scope: cand.scope, filePath: cand.filePath, relativePath: cand.rel, content });
      }
    } catch {
      // Ignore unreadable AGENTS.md
    }
  }

  return { skills, agentsMdDocs };
}

export function buildAgentsMdContext(docs: AgentsMdDoc[], maxChars = 6000): string {
  if (!docs || docs.length === 0) return '';
  const chunks: string[] = [];
  let used = 0;
  for (const doc of docs) {
    const header = `--- ${doc.relativePath} (${doc.scope}) ---\n`;
    const budget = maxChars - used - header.length;
    if (budget <= 120) break;
    const body = doc.content.length > budget ? `${doc.content.slice(0, budget)}\n...[truncated]` : doc.content;
    chunks.push(`${header}${body}`);
    used += header.length + body.length + 1;
  }
  if (chunks.length === 0) return '';
  return `\n\n<|AGENTS_MD|>\nProject & user AGENTS.md instructions:\n${chunks.join('\n\n')}\n</|AGENTS_MD|>\n`;
}

/**
 * Progressive disclosure stage 1: advertises only lightweight skill metadata
 * in the static system prompt so local KV context stays compact until loaded.
 */
export function buildSkillsCatalogContext(skills: DiscoveredSkill[]): string {
  const modelVisible = skills.filter((s) => !s.disableModelInvocation);
  if (modelVisible.length === 0) return '';
  const lines = modelVisible.map((s) => {
    const extras: string[] = [];
    if (s.allowedTools?.length) extras.push(`allowed-tools: ${s.allowedTools.join(', ')}`);
    if (s.companionDirs.length) extras.push(`bundles: ${s.companionDirs.join('/')}`);
    const metaSuffix = extras.length > 0 ? ` [${extras.join(' | ')}]` : '';
    return `- /${s.id} (${s.scope}): ${s.description}${metaSuffix}`;
  });
  return [
    '\n\n<|AVAILABLE_SKILLS|>',
    'Available open-standard Skills (SKILL.md progressive disclosure).',
    'When a task matches a skill description below, load its full instructions on demand with `<call:useSkill(name="skill-id")>` before acting:',
    ...lines,
    '</|AVAILABLE_SKILLS|>\n',
  ].join('\n');
}

export function extractInlineSlashSkillIds(promptText: string): string[] {
  if (!promptText) return [];
  const found: string[] = [];
  const seen = new Set<string>();
  const re = /(?:^|\s)\/([a-zA-Z0-9][a-zA-Z0-9_-]*)(?=\s|$|[.,;:!?])/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(promptText)) !== null) {
    const id = normalizeSkillId(match[1]);
    if (id && !seen.has(id)) {
      seen.add(id);
      found.push(id);
    }
  }
  return found;
}

function formatFullSkillBlock(skill: DiscoveredSkill): string {
  try {
    const raw = fs.readFileSync(skill.skillFilePath, 'utf8');
    const { body } = parseSkillMarkdown(raw);
    const trimmedBody =
      body.length > MAX_SKILL_BODY_CHARS
        ? `${body.slice(0, MAX_SKILL_BODY_CHARS)}\n...[Skill truncated; inspect ${skill.skillFilePath} for full content]`
        : body;
    const bundleInfo =
      skill.companionFiles.length > 0
        ? `\nCompanion files inside ${skill.sourceDir}:\n${skill.companionFiles.map((f) => `- ${f}`).join('\n')}`
        : '';
    return `<skill id="${skill.id}" name="${skill.name}" scope="${skill.scope}" path="${skill.skillFilePath}">\n${trimmedBody}${bundleInfo}\n</skill>`;
  } catch (err: any) {
    return `<skill id="${skill.id}" error="Failed to read ${skill.skillFilePath}: ${err?.message || err}" />`;
  }
}

export function buildActivatedSkillsContext(
  skills: DiscoveredSkill[],
  taggedSkillNames: string[],
  promptText = '',
): string {
  const inlineIds = extractInlineSlashSkillIds(promptText);
  const requested = [...taggedSkillNames.map(normalizeSkillId), ...inlineIds].filter(Boolean);
  if (requested.length === 0 || skills.length === 0) return '';

  const byId = new Map(skills.map((s) => [s.id, s]));
  const blocks: string[] = [];
  const loaded = new Set<string>();
  for (const id of requested) {
    if (loaded.has(id)) continue;
    const skill = byId.get(id);
    if (!skill) continue;
    loaded.add(id);
    blocks.push(formatFullSkillBlock(skill));
  }
  if (blocks.length === 0) return '';
  return `\n[ACTIVATED SKILLS FOR THIS REQUEST]\nFollow these activated skill instructions carefully:\n${blocks.join('\n\n')}\n[/ACTIVATED SKILLS]\n`;
}

export function executeUseSkillTool(snapshot: SkillCatalogSnapshot, rawName: string): string {
  const queryId = normalizeSkillId(String(rawName || '').replace(/^\//, ''));
  const skill = snapshot.skills.find(
    (s) => s.id === queryId || normalizeSkillId(s.name) === queryId,
  );
  if (!skill) {
    const available = snapshot.skills.map((s) => `${s.id} (${s.scope})`).join(', ');
    return available
      ? `Skill "${rawName}" not found. Available skills: ${available}`
      : `Skill "${rawName}" not found. No SKILL.md skills are currently installed in .exovon/skills, .agents/skills, or .claude/skills.`;
  }
  return formatFullSkillBlock(skill);
}

export function scaffoldSkillFile(
  workspaceRoot: string | undefined,
  rawName: string,
  description = 'Describe when Astrolabe should activate this skill and what workflow it covers.',
): { skillDir: string; skillFilePath: string; id: string } {
  const id = normalizeSkillId(rawName) || 'custom-skill';
  const baseSkillsDir = workspaceRoot
    ? path.join(workspaceRoot, '.exovon', 'skills')
    : path.join(os.homedir(), '.exovon', 'skills');
  const skillDir = path.join(baseSkillsDir, id);
  const skillFilePath = path.join(skillDir, 'SKILL.md');
  if (!fs.existsSync(skillDir)) {
    fs.mkdirSync(skillDir, { recursive: true });
  }
  if (!fs.existsSync(skillFilePath)) {
    const template = [
      '---',
      `name: ${id}`,
      `description: ${description.replace(/\n+/g, ' ').trim()}`,
      '---',
      '',
      `# ${id}`,
      '',
      '## When to Use',
      '- Explain the trigger criteria and scope for this skill.',
      '',
      '## Instructions',
      '1. Step-by-step conventions, verification commands, and constraints.',
      '2. Reference any scripts or templates inside `scripts/` or `references/` relative to this skill folder.',
      '',
    ].join('\n');
    fs.writeFileSync(skillFilePath, template, 'utf8');
  }
  return { skillDir, skillFilePath, id };
}
