import { describe, expect, it } from 'vitest';
import {
  extractToolContentArg,
  extractToolPathArg,
  parseLenientJsonArgs,
} from '../tools/toolArgUtils';

describe('toolArgUtils', () => {
  it('recovers valid path & multi-line HTML content when LLM JSON has raw newlines or missing closing brace', () => {
    const raw = `{"relativePath": "index.html", "content": "<!DOCTYPE html>\n<html>\n<body>Neon Snake</body>\n</html>"`;
    const parsed = parseLenientJsonArgs(raw);
    expect(parsed.relativePath).toBe('index.html');
    expect(parsed.content).toContain('<!DOCTYPE html>');
    expect(parsed.content).toContain('Neon Snake');
    expect(parseLenientJsonArgs('{not-json')).toEqual({});
  });

  it('extracts file paths across common LLM key aliases and avoids returning "." for file writes', () => {
    const ws = '/home/maakstar/TEST2';
    expect(extractToolPathArg({ file_path: 'index.html' }, { workspaceRoot: ws })).toBe('index.html');
    expect(extractToolPathArg({ filename: 'src/snake.js' }, { workspaceRoot: ws })).toBe('src/snake.js');
    expect(extractToolPathArg({ TargetFile: '/home/maakstar/TEST2/app.ts' }, { workspaceRoot: ws })).toBe('app.ts');
    expect(extractToolPathArg({ path: ws, fileName: 'index.html' }, { workspaceRoot: ws })).toBe('index.html');
    expect(extractToolPathArg({ directory: 'src', filename: 'game.ts' }, { workspaceRoot: ws })).toBe('src/game.ts');

    // Never return "." for createFile/viewFile when no file target exists
    expect(extractToolPathArg({}, { workspaceRoot: ws })).toBe('');
    expect(extractToolPathArg({ path: '.' }, { workspaceRoot: ws })).toBe('');
    expect(extractToolPathArg({ path: '.' }, { workspaceRoot: ws, allowDirectoryDot: true })).toBe('.');
  });

  it('extracts file content across common parameter names including empty strings', () => {
    expect(extractToolContentArg({ CodeContent: 'console.log(1)' })).toBe('console.log(1)');
    expect(extractToolContentArg({ content: '' })).toBe('');
  });
});
