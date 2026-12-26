import * as path from 'path';
import type { Edge, SymbolNode } from './GraphIndexer';

const CALL_KEYWORDS = new Set([
  'if', 'else', 'for', 'while', 'switch', 'case', 'catch', 'try', 'finally',
  'return', 'new', 'typeof', 'instanceof', 'void', 'delete', 'throw', 'await',
  'yield', 'import', 'export', 'from', 'class', 'interface', 'struct', 'enum',
  'type', 'trait', 'impl', 'function', 'def', 'fn', 'func', 'const', 'let',
  'var', 'match', 'super', 'this', 'self', 'print', 'println', 'format',
  'vec', 'some', 'none', 'ok', 'err', 'true', 'false', 'null', 'undefined',
  'and', 'or', 'not', 'in', 'is', 'as', 'with', 'pass', 'break', 'continue',
  'async', 'public', 'private', 'protected', 'static', 'readonly', 'override',
]);

function extractImportEdges(filePath: string, lines: string[], ext: string): Edge[] {
  const edges: Edge[] = [];
  const seen = new Set<string>();
  const addImport = (specifier: string) => {
    const clean = specifier.trim();
    if (!clean) return;
    const key = `import:${clean}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ sourceId: filePath, targetId: clean, relationType: 'imports' });
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#')) continue;

    if (ext === '.py') {
      const fromMatch = trimmed.match(/^from\s+([A-Za-z0-9_.]+)\s+import\s+/);
      if (fromMatch) {
        addImport(fromMatch[1]);
        continue;
      }
      const pyImport = trimmed.match(/^import\s+([A-Za-z0-9_.,\s]+)/);
      if (pyImport) {
        for (const mod of pyImport[1].split(',')) {
          addImport(mod.trim().split(/\s+/)[0]);
        }
      }
      continue;
    }

    if (ext === '.rs') {
      const useMatch = trimmed.match(/^(?:pub(?:\([^)]*\))?\s+)?use\s+([^;]+);/);
      if (useMatch) addImport(useMatch[1].trim());
      continue;
    }

    const esFrom = trimmed.match(/(?:import|export)\s+.*?\s+from\s+['"]([^'"]+)['"]/);
    if (esFrom) {
      addImport(esFrom[1]);
      continue;
    }
    const esSide = trimmed.match(/^import\s+['"]([^'"]+)['"]/);
    if (esSide) {
      addImport(esSide[1]);
      continue;
    }
    const reqRe = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
    let reqMatch: RegExpExecArray | null;
    while ((reqMatch = reqRe.exec(trimmed)) !== null) {
      addImport(reqMatch[1]);
    }
  }
  return edges;
}

function estimateSymbolEndLines(symbols: SymbolNode[], lines: string[]): Map<string, number> {
  const endMap = new Map<string, number>();
  const totalLines = lines.length;
  for (let i = 0; i < symbols.length; i++) {
    const sym = symbols[i];
    const nextStart = i + 1 < symbols.length ? symbols[i + 1].lineStart - 1 : totalLines;
    endMap.set(sym.id, Math.max(sym.lineStart, Math.min(nextStart, totalLines)));
  }
  return endMap;
}

/**
 * Regex-based fallback edge extractor used when the native Rust `exovon-core`
 * N-API module is unavailable. Emits `imports` and `calls` edges matching the
 * exact `sourceId` / `unresolved:<callee>` format produced by `exovon-core`.
 */
export function extractFallbackEdges(
  filePath: string,
  lines: string[],
  symbols: SymbolNode[],
): Edge[] {
  const ext = path.extname(filePath).toLowerCase();
  const edges: Edge[] = extractImportEdges(filePath, lines, ext);
  const seen = new Set<string>(edges.map((e) => `${e.sourceId}|${e.targetId}|${e.relationType}`));
  const endMap = estimateSymbolEndLines(symbols, lines);
  const callRe = /(?<![.\w$])([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g;

  for (const sym of symbols) {
    if (sym.kind !== 'function' && sym.kind !== 'method') continue;
    const startIdx = Math.max(0, sym.lineStart - 1);
    const endIdx = Math.min(lines.length - 1, (endMap.get(sym.id) ?? sym.lineEnd) - 1);

    for (let li = startIdx; li <= endIdx; li++) {
      const rawLine = lines[li];
      // Strip single-line comments to reduce false positives
      const codeLine = rawLine.replace(/\/\/.*$/, '').replace(/#.*$/, '');
      callRe.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = callRe.exec(codeLine)) !== null) {
        const callee = match[1];
        if (!callee || callee.length < 2) continue;
        if (callee === sym.name) continue;
        if (CALL_KEYWORDS.has(callee.toLowerCase())) continue;
        // Skip the symbol's own declaration line match
        if (li === startIdx && codeLine.slice(0, match.index).match(/(?:function\*?|def|fn|func)\s*$/)) {
          continue;
        }
        const targetId = `unresolved:${callee}`;
        const key = `${sym.id}|${targetId}|calls`;
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({ sourceId: sym.id, targetId, relationType: 'calls' });
      }
    }
  }

  return edges;
}
