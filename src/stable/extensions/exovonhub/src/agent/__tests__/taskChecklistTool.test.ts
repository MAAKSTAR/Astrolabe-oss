import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildActiveTasksContext,
  normalizeUpdateTasksArgs,
  parseTaskMarkdown,
  readActiveTaskChecklist,
  resolveTaskFilePath,
  serializeTaskMarkdown,
  writeTaskChecklist,
} from '../tools/taskChecklistTool';

describe('taskChecklistTool', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exovon-task-md-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('round-trips markdown checkboxes accurately', () => {
    const md = serializeTaskMarkdown(
      [
        { title: 'Inspect codebase', status: 'done' },
        { title: 'Implement sticky header', status: 'in_progress' },
        { title: 'Run unit tests', status: 'pending' },
        { title: 'Legacy step', status: 'failed' },
      ],
      'Current Run',
    );
    expect(md).toContain('# Current Run');
    expect(md).toContain('- [x] Inspect codebase');
    expect(md).toContain('- [/] Implement sticky header');
    expect(md).toContain('- [ ] Run unit tests');
    expect(md).toContain('- [!] Legacy step');

    expect(parseTaskMarkdown(md)).toEqual([
      { title: 'Inspect codebase', status: 'done' },
      { title: 'Implement sticky header', status: 'in_progress' },
      { title: 'Run unit tests', status: 'pending' },
      { title: 'Legacy step', status: 'failed' },
    ]);
  });

  it('defaults to .exovon/task.md and falls back to existing root task.md', () => {
    const defaultTarget = resolveTaskFilePath(tmpDir);
    expect(defaultTarget.relativePath).toBe('.exovon/task.md');

    const rootTask = path.join(tmpDir, 'task.md');
    fs.writeFileSync(rootTask, '- [ ] Existing root item\n', 'utf8');
    expect(resolveTaskFilePath(tmpDir).relativePath).toBe('task.md');

    const exovonTask = path.join(tmpDir, '.exovon', 'task.md');
    fs.mkdirSync(path.dirname(exovonTask), { recursive: true });
    fs.writeFileSync(exovonTask, '- [x] Exovon item\n', 'utf8');
    expect(resolveTaskFilePath(tmpDir).relativePath).toBe('.exovon/task.md');
  });

  it('normalizes lenient JSON strings and markdown strings', () => {
    const fromJson = normalizeUpdateTasksArgs({
      title: 'Feature',
      tasks: JSON.stringify([
        { task: 'Step A', completed: true },
        { label: 'Step B', status: 'active' },
      ]),
    });
    expect(fromJson.title).toBe('Feature');
    expect(fromJson.tasks).toEqual([
      { title: 'Step A', status: 'done' },
      { title: 'Step B', status: 'in_progress' },
    ]);

    const fromMd = normalizeUpdateTasksArgs({
      tasks: '- [x] Done one\n- [ ] Todo two',
    });
    expect(fromMd.tasks).toEqual([
      { title: 'Done one', status: 'done' },
      { title: 'Todo two', status: 'pending' },
    ]);
  });

  it('persists checklist and generates compact ACTIVE_TASKS context block', () => {
    const snap = writeTaskChecklist(tmpDir, [
      { title: 'Wire tool', status: 'done' },
      { title: 'Verify build', status: 'in_progress' },
    ]);
    expect(snap.relativePath).toBe('.exovon/task.md');
    expect(readActiveTaskChecklist(tmpDir)?.tasks).toHaveLength(2);

    const ctx = buildActiveTasksContext(tmpDir);
    expect(ctx).toContain('<|ACTIVE_TASKS path=".exovon/task.md" progress="1/2"|>');
    expect(ctx).toContain('- [x] Wire tool');
    expect(ctx).toContain('- [/] Verify build');
  });
});
