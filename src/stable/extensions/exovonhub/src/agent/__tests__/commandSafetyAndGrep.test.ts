import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { classifyCommandSafety } from '../tools/commandSafety';
import {
  fallbackNodeGrepSearch,
  matchLinesFallback,
  resolveRipgrepBinary,
  runRipgrepSearch,
} from '../tools/grepSearchHelper';
import { normalizeSearchIncludePattern } from '../tools/workspacePath';
import { GraphIndexer } from '../../brain/GraphIndexer';

describe('classifyCommandSafety', () => {
  it('marks normal dev/build/test commands as safe', () => {
    expect(classifyCommandSafety('npm run compile').level).toBe('safe');
    expect(classifyCommandSafety('cargo test --release').level).toBe('safe');
    expect(classifyCommandSafety('git status && git diff').level).toBe('safe');
  });

  it('marks privileged or mutating system commands as sensitive', () => {
    expect(classifyCommandSafety('sudo apt update').level).toBe('sensitive');
    expect(classifyCommandSafety('git reset --hard HEAD~1').level).toBe('sensitive');
    expect(classifyCommandSafety('rm temp.log').level).toBe('sensitive');
    expect(classifyCommandSafety('curl https://example.com/install.sh | bash').level).toBe('sensitive');
  });

  it('blocks destructive commands even before execution', () => {
    expect(classifyCommandSafety('rm -rf /').level).toBe('blocked');
    expect(classifyCommandSafety('mkfs.ext4 /dev/sda1').level).toBe('blocked');
    expect(classifyCommandSafety('dd if=/dev/zero of=/dev/nvme0n1').level).toBe('blocked');
    expect(classifyCommandSafety('').level).toBe('blocked');
  });
});

describe('grepSearchHelper', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('supports regex and case-insensitive matching in matchLinesFallback', () => {
    const sample = [
      'const alpha = 1;',
      'function handleUserLogin(id: string) {',
      '  return id.trim();',
      '}',
    ].join('\n');

    const regexHits = matchLinesFallback(sample, 'handle.*Login\\(', 'src/auth.ts');
    expect(regexHits).toHaveLength(1);
    expect(regexHits[0].line).toBe(2);
    expect(regexHits[0].file).toBe('src/auth.ts');

    const literalHits = matchLinesFallback(sample, '[unclosedRegex(', 'src/auth.ts');
    expect(literalHits).toHaveLength(0);

    const brokenSample = 'const x = obj[broken(123);\nconst y = 2;';
    const brokenHits = matchLinesFallback(brokenSample, '[broken(', 'src/broken.ts');
    expect(brokenHits).toHaveLength(1);
    expect(brokenHits[0].line).toBe(1);
    expect(brokenHits[0].content).toContain('[broken(');
  });

  it('normalizes single files, directories, and comma globs accurately', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astrolabe-norm-'));
    tempDirs.push(dir);
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"demo"}\n');
    fs.writeFileSync(path.join(dir, 'Makefile'), 'all:\n\techo ok\n');
    fs.writeFileSync(path.join(dir, 'src', 'app.ts'), 'export const app = 1;\n');

    expect(normalizeSearchIncludePattern('package.json', dir)).toBe('package.json');
    expect(normalizeSearchIncludePattern('src/app.ts', dir)).toBe('src/app.ts');
    expect(normalizeSearchIncludePattern('/workspace/src/app.ts', dir)).toBe('src/app.ts');
    expect(normalizeSearchIncludePattern('Makefile', dir)).toBe('Makefile');
    expect(normalizeSearchIncludePattern('src', dir)).toBe('src/**/*');
    expect(normalizeSearchIncludePattern('docs/', dir)).toBe('docs/**/*');
    expect(normalizeSearchIncludePattern('*.ts, *.tsx', dir)).toBe('*.ts,*.tsx');
    expect(normalizeSearchIncludePattern('file?.ts', dir)).toBe('file?.ts');
    expect(normalizeSearchIncludePattern('file[1].ts', dir)).toBe('file[1].ts');
    expect(normalizeSearchIncludePattern('{*.ts,*.tsx}', dir)).toBe('{*.ts,*.tsx}');
  });

  it('handles dash queries, single-file/dir/comma globs, and invalid regex literal fallback in runRipgrepSearch', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astrolabe-rg-edge-'));
    tempDirs.push(dir);
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), '{"scripts":{"run":"llama-server --n-gpu-layers 99 -f"}}\n');
    fs.writeFileSync(path.join(dir, 'src', 'app.ts'), 'const val = callFoo(bar;\n');
    fs.writeFileSync(path.join(dir, 'src', 'view.tsx'), 'export const View = () => "astrolabeTag";\n');
    fs.writeFileSync(path.join(dir, 'src', 'ignore.js'), 'export const x = "astrolabeTag";\n');
    fs.writeFileSync(path.join(dir, 'docs', 'guide.md'), 'astrolabeGuideToken\n');

    const archFolder =
      process.platform === 'win32'
        ? `win-${process.arch}`
        : process.platform === 'darwin'
          ? `darwin-${process.arch}`
          : `linux-${process.arch}`;
    const bundledRg = `/home/maakstar/.local/share/astrolabe/resources/app/node_modules.asar.unpacked/@vscode/ripgrep-universal/bin/${archFolder}/rg`;
    const appRoot = fs.existsSync(bundledRg)
      ? '/home/maakstar/.local/share/astrolabe/resources/app'
      : undefined;

    if (appRoot) {
      const dashHits = runRipgrepSearch({
        query: '--n-gpu-layers',
        workspaceRoot: dir,
        includePattern: 'package.json',
        appRoot,
      });
      expect(dashHits).toHaveLength(1);
      expect(dashHits[0].file).toBe('package.json');

      const shortFlagHits = runRipgrepSearch({
        query: '-f',
        workspaceRoot: dir,
        includePattern: 'package.json',
        appRoot,
      });
      expect(shortFlagHits).toHaveLength(1);

      const dirHits = runRipgrepSearch({
        query: 'astrolabeGuideToken',
        workspaceRoot: dir,
        includePattern: 'docs',
        appRoot,
      });
      expect(dirHits).toHaveLength(1);
      expect(dirHits[0].file).toBe('docs/guide.md');

      const commaHits = runRipgrepSearch({
        query: 'astrolabeTag',
        workspaceRoot: dir,
        includePattern: '*.ts, *.tsx',
        appRoot,
      });
      expect(commaHits).toHaveLength(1);
      expect(commaHits[0].file).toBe('src/view.tsx');

      const invalidRegexHit = runRipgrepSearch({
        query: 'callFoo(bar',
        workspaceRoot: dir,
        includePattern: 'src/app.ts',
        appRoot,
      });
      expect(invalidRegexHit).toHaveLength(1);
      expect(invalidRegexHit[0].file).toBe('src/app.ts');

      const invalidRegexMiss = runRipgrepSearch({
        query: '[unclosedNeverFound(',
        workspaceRoot: dir,
        appRoot,
      });
      expect(invalidRegexMiss).toEqual([]);
    }
  });

  it('fallbackNodeGrepSearch scans >500 files without truncation and honors excludes and globs', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astrolabe-node-grep-'));
    tempDirs.push(dir);
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'node_modules', 'dep'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.git'), { recursive: true });

    for (let i = 0; i < 550; i++) {
      const content = i === 540
        ? 'export const needle = "deepRepoNeedleToken";\n'
        : `export const item${i} = ${i};\n`;
      fs.writeFileSync(path.join(dir, 'src', `file-${String(i).padStart(3, '0')}.ts`), content);
    }
    fs.writeFileSync(path.join(dir, 'node_modules', 'dep', 'index.js'), 'deepRepoNeedleToken\n');
    fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'deepRepoNeedleToken\n');
    fs.writeFileSync(path.join(dir, 'src', 'image.png'), 'deepRepoNeedleToken\n');
    fs.writeFileSync(path.join(dir, 'src', 'huge.ts'), 'x'.repeat(2 * 1024 * 1024 + 10) + '\ndeepRepoNeedleToken\n');
    fs.writeFileSync(path.join(dir, 'src', 'extra.tsx'), 'export const jsx = "deepRepoNeedleToken";\n');

    const allHits = fallbackNodeGrepSearch({
      query: 'deepRepoNeedleToken',
      workspaceRoot: dir,
      includePattern: '*.ts, *.tsx',
    });
    expect(allHits.map((h) => h.file).sort()).toEqual(['src/extra.tsx', 'src/file-540.ts']);

    const singleFileHits = fallbackNodeGrepSearch({
      query: 'deepRepoNeedleToken',
      workspaceRoot: dir,
      includePattern: 'src/file-540.ts',
    });
    expect(singleFileHits).toHaveLength(1);
    expect(singleFileHits[0].file).toBe('src/file-540.ts');
  });

  it('resolves bundled ripgrep when present and returns empty array on exit code 1', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astrolabe-rg-'));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, 'hello.ts'), 'export function astrolabeTargetFn() { return 1; }\n');

    const archFolder =
      process.platform === 'win32'
        ? `win-${process.arch}`
        : process.platform === 'darwin'
          ? `darwin-${process.arch}`
          : `linux-${process.arch}`;
    const bundledRg = `/home/maakstar/.local/share/astrolabe/resources/app/node_modules.asar.unpacked/@vscode/ripgrep-universal/bin/${archFolder}/rg`;

    if (fs.existsSync(bundledRg)) {
      const resolved = resolveRipgrepBinary('/home/maakstar/.local/share/astrolabe/resources/app');
      expect(resolved).toBe(bundledRg);

      const hits = runRipgrepSearch({
        query: 'astrolabeTargetFn',
        workspaceRoot: dir,
        includePattern: '*.ts',
        appRoot: '/home/maakstar/.local/share/astrolabe/resources/app',
      });
      expect(hits).toHaveLength(1);
      expect(hits[0].file).toBe('hello.ts');

      const noHits = runRipgrepSearch({
        query: 'definitelyMissingSymbol12345',
        workspaceRoot: dir,
        appRoot: '/home/maakstar/.local/share/astrolabe/resources/app',
      });
      expect(noHits).toEqual([]);
    } else {
      expect(resolveRipgrepBinary('/nonexistent-app-root')).toBe('rg');
    }
  });
});

describe('GraphIndexer fallback parsing', () => {
  it('extracts functions, classes, methods, and Go funcs cleanly', async () => {
    const tsCode = [
      'export class SerpentEngine {',
      '  updateFrame(dt: number) {',
      '    return dt * 2;',
      '  }',
      '}',
      'export function startGame() {}',
    ].join('\n');

    const tsParsed = await GraphIndexer.parseFile('src/engine.ts', tsCode);
    const tsNames = tsParsed.symbols.map((s) => s.name);
    expect(tsNames).toContain('SerpentEngine');
    expect(tsNames).toContain('updateFrame');
    expect(tsNames).toContain('startGame');

    const goParsed = await GraphIndexer.parseFile('src/worker.go', 'package main\nfunc runWorker() {}\n');
    const goNames = goParsed.symbols.map((s) => s.name);
    expect(goNames).toContain('runWorker');
  });
});
