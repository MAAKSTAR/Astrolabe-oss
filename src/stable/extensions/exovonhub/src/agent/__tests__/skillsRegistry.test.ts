import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildActivatedSkillsContext,
  buildAgentsMdContext,
  buildSkillsCatalogContext,
  discoverSkillsSnapshot,
  executeUseSkillTool,
  parseSkillMarkdown,
  resolveBuiltinSkillsDir,
  scaffoldSkillFile,
} from '../skillsRegistry';

describe('skillsRegistry', () => {
  const tempDirs: string[] = [];

  const makeTmp = (prefix: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('parses Agent Skills YAML frontmatter fields including folded descriptions and lists', () => {
    const raw = `---
name: api-hardening
description: >
  Audits API routes for authentication and validation gaps.
license: MIT
allowed-tools:
  - viewFile
  - grepSearch
user-invocable: true
disable-model-invocation: false
metadata:
  owner: security
---

# API Hardening Steps
Inspect every controller.`;
    const parsed = parseSkillMarkdown(raw);
    expect(parsed.frontmatter.name).toBe('api-hardening');
    expect(parsed.frontmatter.description).toBe('Audits API routes for authentication and validation gaps.');
    expect(parsed.frontmatter.allowedTools).toEqual(['viewFile', 'grepSearch']);
    expect(parsed.frontmatter.metadata).toEqual({ owner: 'security' });
    expect(parsed.body).toContain('# API Hardening Steps');
  });

  it('discovers SKILL.md across project & user roots with project precedence and progressive disclosure', () => {
    const ws = makeTmp('exovon-ws-');
    const home = makeTmp('exovon-home-');

    const projSkillDir = path.join(ws, '.exovon', 'skills', 'frontend-design');
    fs.mkdirSync(path.join(projSkillDir, 'references'), { recursive: true });
    fs.writeFileSync(path.join(projSkillDir, 'references', 'tokens.md'), '# tokens');
    fs.writeFileSync(
      path.join(projSkillDir, 'SKILL.md'),
      '---\nname: frontend-design\ndescription: Project frontend guide.\n---\nSECRET_BODY_PROJECT_ONLY',
    );

    const userOverrideDir = path.join(home, '.claude', 'skills', 'frontend-design');
    fs.mkdirSync(userOverrideDir, { recursive: true });
    fs.writeFileSync(
      path.join(userOverrideDir, 'SKILL.md'),
      '---\nname: frontend-design\ndescription: User fallback guide.\n---\nUSER_BODY',
    );

    const userExtraDir = path.join(home, '.agents', 'skills', 'sql-audit');
    fs.mkdirSync(userExtraDir, { recursive: true });
    fs.writeFileSync(
      path.join(userExtraDir, 'SKILL.md'),
      '---\nname: sql-audit\ndescription: Audits SQL migrations.\n---\nCheck transactions carefully.',
    );

    fs.writeFileSync(path.join(ws, 'AGENTS.md'), '# Repo Rules\nAlways run tsc before finishing.');

    const snap = discoverSkillsSnapshot(ws, home);
    expect(snap.skills.map((s) => `${s.id}:${s.scope}`)).toEqual([
      'frontend-design:project',
      'sql-audit:user',
    ]);
    expect(snap.skills[0].companionFiles).toEqual(['references/tokens.md']);

    const catalog = buildSkillsCatalogContext(snap.skills);
    expect(catalog).toContain('/frontend-design (project): Project frontend guide.');
    expect(catalog).not.toContain('SECRET_BODY_PROJECT_ONLY');

    const agentsCtx = buildAgentsMdContext(snap.agentsMdDocs);
    expect(agentsCtx).toContain('Always run tsc before finishing.');

    const activated = buildActivatedSkillsContext(snap.skills, ['frontend-design'], 'check /sql-audit too');
    expect(activated).toContain('SECRET_BODY_PROJECT_ONLY');
    expect(activated).toContain('references/tokens.md');
    expect(activated).toContain('Check transactions carefully.');

    expect(executeUseSkillTool(snap, 'sql-audit')).toContain('Check transactions carefully.');
  });

  it('scaffolds valid SKILL.md files cleanly', () => {
    const ws = makeTmp('exovon-scaffold-');
    const created = scaffoldSkillFile(ws, 'My Custom Skill!');
    expect(created.id).toBe('my-custom-skill');
    expect(fs.existsSync(created.skillFilePath)).toBe(true);
    const content = fs.readFileSync(created.skillFilePath, 'utf8');
    expect(parseSkillMarkdown(content).frontmatter.name).toBe('my-custom-skill');
  });

  it('discovers bundled built-in skills and respects project & user precedence overrides', () => {
    const builtinDir = resolveBuiltinSkillsDir();
    expect(builtinDir).toBeTruthy();

    const ws = makeTmp('exovon-builtin-ws-');
    const home = makeTmp('exovon-builtin-home-');

    const projOverrideDir = path.join(ws, '.exovon', 'skills', 'code-review-security');
    fs.mkdirSync(projOverrideDir, { recursive: true });
    fs.writeFileSync(
      path.join(projOverrideDir, 'SKILL.md'),
      '---\nname: code-review-security\ndescription: Project security override.\n---\nPROJECT_SECURITY_OVERRIDE',
    );

    const userOverrideDir = path.join(home, '.astrolabe', 'skills', 'systematic-debugging');
    fs.mkdirSync(userOverrideDir, { recursive: true });
    fs.writeFileSync(
      path.join(userOverrideDir, 'SKILL.md'),
      '---\nname: systematic-debugging\ndescription: User debugging override.\n---\nUSER_DEBUG_OVERRIDE',
    );

    const snap = discoverSkillsSnapshot(ws, home, { builtinSkillsDir: builtinDir });
    const byId = new Map(snap.skills.map((s) => [s.id, s]));

    const expectedBuiltinIds = [
      'architecture-planning',
      'code-review-security',
      'data-analysis',
      'deep-internet-research',
      'frontend-design-craft',
      'spreadsheet-document-ops',
      'systematic-debugging',
      'tdd-refactoring',
      'technical-docs-synthesis',
      'verification-before-completion',
    ];
    for (const id of expectedBuiltinIds) {
      const skill = byId.get(id);
      expect(skill, `Expected skill ${id} to be discovered`).toBeDefined();
      expect(skill!.description.length).toBeGreaterThan(10);
    }

    expect(byId.get('code-review-security')!.scope).toBe('project');
    expect(byId.get('code-review-security')!.sourceRoot).toBe('.exovon/skills');
    expect(byId.get('systematic-debugging')!.scope).toBe('user');
    expect(byId.get('systematic-debugging')!.sourceRoot).toBe('~/.astrolabe/skills');

    const builtinSkill = byId.get('architecture-planning')!;
    expect(builtinSkill.scope).toBe('user');
    expect(builtinSkill.sourceRoot).toBe('astrolabe/skills');
    expect(builtinSkill.license).toBe('Apache-2.0');
    expect(builtinSkill.allowedTools).toContain('submitPlan');
  });
});
