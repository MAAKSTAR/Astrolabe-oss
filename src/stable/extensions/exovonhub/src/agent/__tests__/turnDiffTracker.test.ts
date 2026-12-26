import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TurnDiffTracker } from '../turnDiffTracker';

describe('TurnDiffTracker', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exovon-turn-diff-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('tracks modified, added, and deleted files with exact +added/-deleted line counts and syntax-preserving snapshots', () => {
    const tracker = new TurnDiffTracker();

    const modAbs = path.join(tmpDir, 'src', 'app.ts');
    const delAbs = path.join(tmpDir, 'src', 'old.ts');
    const addAbs = path.join(tmpDir, 'src', 'new.ts');
    fs.mkdirSync(path.dirname(modAbs), { recursive: true });
    fs.writeFileSync(modAbs, 'const a = 1;\nconst b = 2;\nconst c = 3;\n', 'utf8');
    fs.writeFileSync(delAbs, 'export const gone = true;\nexport const bye = 1;\n', 'utf8');

    // Capture pre-turn snapshots before mutations
    tracker.captureBefore(tmpDir, 'src/app.ts');
    tracker.captureBefore(tmpDir, 'src/old.ts');
    tracker.captureBefore(tmpDir, 'src/new.ts');
    // Second capture for same file must keep original pre-turn content
    fs.writeFileSync(modAbs, 'const a = 1;\nconst b = 20;\nconst c = 3;\nconst d = 4;\n', 'utf8');
    tracker.captureBefore(tmpDir, 'src/app.ts');
    fs.rmSync(delAbs);
    fs.writeFileSync(addAbs, 'export const hello = "world";\n', 'utf8');

    const summary = tracker.buildSummary('turn-42', tmpDir);
    expect(summary).not.toBeNull();
    expect(summary!.totalFiles).toBe(3);
    expect(summary!.totalAdded).toBe(3); // app.ts (+2) + new.ts (+1)
    expect(summary!.totalDeleted).toBe(3); // app.ts (-1) + old.ts (-2)

    const mod = summary!.files.find((f) => f.relativePath === 'src/app.ts')!;
    expect(mod.status).toBe('modified');
    expect(mod.addedLines).toBe(2);
    expect(mod.deletedLines).toBe(1);
    expect(mod.beforePath.endsWith('.ts')).toBe(true);
    expect(mod.afterPath.endsWith('.ts')).toBe(true);
    expect(fs.readFileSync(mod.beforePath, 'utf8')).toContain('const b = 2;');
    expect(fs.readFileSync(mod.afterPath, 'utf8')).toContain('const d = 4;');

    const added = summary!.files.find((f) => f.relativePath === 'src/new.ts')!;
    expect(added.status).toBe('added');
    expect(added.addedLines).toBe(1);
    expect(added.deletedLines).toBe(0);

    const deleted = summary!.files.find((f) => f.relativePath === 'src/old.ts')!;
    expect(deleted.status).toBe('deleted');
    expect(deleted.addedLines).toBe(0);
    expect(deleted.deletedLines).toBe(2);
  });

  it('returns null when captured files were left unchanged', () => {
    const tracker = new TurnDiffTracker();
    const abs = path.join(tmpDir, 'unchanged.rs');
    fs.writeFileSync(abs, 'fn main() {}\n', 'utf8');
    tracker.captureBefore(tmpDir, 'unchanged.rs');
    expect(tracker.buildSummary('turn-noop', tmpDir)).toBeNull();
  });
});
