import * as path from 'path';
import { describe, expect, it } from 'vitest';
import {
  isPathInsideRoot,
  normalizeSearchIncludePattern,
  normalizeWorkspaceAgentPath,
  resolveSafeWorkspacePath,
} from '../tools/workspacePath';

describe('workspacePath', () => {
  const root = '/home/maakstar/TEST5';

  it('normalizes root, virtual /workspace, and real workspace absolute paths cleanly', () => {
    const noDisk = () => false;
    expect(normalizeWorkspaceAgentPath('', root, { existsOnDisk: noDisk })).toBe('.');
    expect(normalizeWorkspaceAgentPath('.', root, { existsOnDisk: noDisk })).toBe('.');
    expect(normalizeWorkspaceAgentPath('/', root, { existsOnDisk: noDisk })).toBe('.');
    expect(normalizeWorkspaceAgentPath('/workspace', root, { existsOnDisk: noDisk })).toBe('.');
    expect(normalizeWorkspaceAgentPath('/workspace/', root, { existsOnDisk: noDisk })).toBe('.');
    expect(normalizeWorkspaceAgentPath('/workspace/generate_charts.py', root, { existsOnDisk: noDisk })).toBe(
      'generate_charts.py',
    );
    expect(normalizeWorkspaceAgentPath('/home/maakstar/TEST5/docs/report.md', root, { existsOnDisk: noDisk })).toBe(
      'docs/report.md',
    );
    expect(normalizeWorkspaceAgentPath('/home/maakstar/TEST5', root, { existsOnDisk: noDisk })).toBe('.');
    expect(normalizeWorkspaceAgentPath('/generate_charts.py', root, { existsOnDisk: noDisk })).toBe(
      'generate_charts.py',
    );
  });

  it('preserves OS-outside paths so resolveSafeWorkspacePath blocks them without prefix bugs', () => {
    const existsSys = (p: string) => p.startsWith('/etc') || p.startsWith('/tmp');
    const tmpPath = normalizeWorkspaceAgentPath('/tmp/generate_charts.py', root, { existsOnDisk: existsSys });
    expect(tmpPath).toBe('/tmp/generate_charts.py');
    expect(() => resolveSafeWorkspacePath(root, tmpPath, root)).toThrow(/Access Denied/);

    const etcPath = normalizeWorkspaceAgentPath('/etc/passwd', root, { existsOnDisk: existsSys });
    expect(() => resolveSafeWorkspacePath(root, etcPath, root)).toThrow(/Access Denied/);

    expect(() => resolveSafeWorkspacePath(root, '../secret.txt', root)).toThrow(/Access Denied/);
    expect(() => resolveSafeWorkspacePath(root, '/home/maakstar/TEST5_sibling/a.ts', root)).toThrow(/Access Denied/);

    expect(isPathInsideRoot(root, path.join(root, 'docs', 'chart.png'))).toBe(true);
    expect(isPathInsideRoot(root, '/home/maakstar/TEST5_other/chart.png')).toBe(false);
  });

  it('normalizes search include patterns cleanly inside workspace', () => {
    expect(normalizeSearchIncludePattern(undefined, root)).toBe('**/*');
    expect(normalizeSearchIncludePattern('/workspace/docs', root)).toBe('docs/**/*');
    expect(normalizeSearchIncludePattern('/home/maakstar/TEST5/src/**/*.ts', root)).toBe('src/**/*.ts');
    expect(normalizeSearchIncludePattern('.', root)).toBe('**/*');
  });
});
