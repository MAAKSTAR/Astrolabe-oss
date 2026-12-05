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
});
