import * as path from 'path';
import * as fs from 'fs';
import { extractFallbackEdges } from './fallbackEdgeExtractor';

// Import the native Rust N-API module lazily
let parseFileFn: any;

export function fallbackParseFile(filePath: string, fileContent: string): { symbols: SymbolNode[], edges: Edge[] } {
  const symbols: SymbolNode[] = [];
  const seenIds = new Set<string>();
  const lines = fileContent.split('\n');
  const ext = path.extname(filePath).toLowerCase();

  const pushSym = (name: string, kind: string, lineNum: number) => {
    if (!name || ['if', 'for', 'while', 'switch', 'catch', 'return', 'new', 'typeof'].includes(name)) return;
    const id = `${filePath}:${name}:${lineNum}`;
    if (seenIds.has(id)) return;
    seenIds.add(id);
    symbols.push({ id, filePath, name, kind, lineStart: lineNum, lineEnd: lineNum });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNum = i + 1;

    // Functions / Methods: function foo, async function foo, def foo, fn foo, func foo
    const fnMatch = line.match(/(?:async\s+)?(?:function\*?|def|fn|func)\s+(?:\([^)]*\)\s+)?([a-zA-Z0-9_$]+)/);
    if (fnMatch) {
      pushSym(fnMatch[1], 'function', lineNum);
      continue;
    }

    // Arrow functions / const funcs: const foo = (...) => or const foo = function
    const constFnMatch = line.match(/(?:export\s+)?(?:const|let|var)\s+([a-zA-Z0-9_$]+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[a-zA-Z0-9_$]+)\s*=>/);
    if (constFnMatch) {
      pushSym(constFnMatch[1], 'function', lineNum);
      continue;
    }

    // Classes / Structs / Interfaces / Enums / Types / Traits
    const classMatch = line.match(/(?:export\s+(?:default\s+)?)?(?:abstract\s+)?(?:class|interface|struct|enum|type|trait|impl)\s+([a-zA-Z0-9_$]+)/);
    if (classMatch) {
      pushSym(classMatch[1], 'class', lineNum);
      continue;
    }

    // Class / object method definitions: public async foo(bar) {
    if (ext !== '.css') {
      const methodMatch = line.match(/^\s*(?:public|private|protected|static|async|override|readonly|\s)*([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\([^;{}]*\)\s*(?::\s*[^{=;]+)?\s*\{/);
      if (methodMatch) {
        pushSym(methodMatch[1], 'method', lineNum);
        continue;
      }
    }
  }

  const edges = extractFallbackEdges(filePath, lines, symbols);
  return { symbols, edges };
}

function getParseFile() {
  if (parseFileFn) return parseFileFn;
  
  const homeDir = process.env.HOME || process.env.USERPROFILE || '';
  const candidatePaths = [
    path.join(__dirname, '..', '..', '..', 'exovon-core', 'index.js'),
    path.join(__dirname, '..', 'exovon-core', 'index.js'),
    ...(homeDir ? [path.join(homeDir, 'EXOVON_ECOSYSTEM', 'exovon-core', 'index.js')] : []),
  ];

  for (const candidate of candidatePaths) {
    try {
      if (fs.existsSync(candidate)) {
        const mod = eval('require')(candidate);
        if (mod && typeof mod.parseFile === 'function') {
          parseFileFn = mod.parseFile;
          return parseFileFn;
        }
      }
    } catch (e) {
      // try next candidate
    }
  }

  parseFileFn = fallbackParseFile;
  return parseFileFn;
}

export interface SymbolNode {
  id: string;
  filePath: string;
  name: string;
  kind: string;
  lineStart: number;
  lineEnd: number;
}

export interface Edge {
  sourceId: string;
  targetId: string;
  relationType: 'calls' | 'imports' | 'references';
}

export class GraphIndexer {
  public static async init() {
    // The native Rust addon (napi-rs) requires no async initialization!
    // Tree-sitter WASM downloading is no longer necessary.
    return Promise.resolve();
  }

  public static async parseFile(filePath: string, fileContent: string): Promise<{ symbols: SymbolNode[], edges: Edge[] }> {
    // We delegate completely to the Rust N-API engine.
    // The transfer is instantaneous due to SharedArrayBuffer / Native V8 bindings.
    try {
      const result = getParseFile()(filePath, fileContent);
      return {
        symbols: result.symbols,
        edges: result.edges,
      };
    } catch (e) {
      console.error(`[GraphIndexer] Rust Addon failed to parse file: ${filePath}`, e);
      return { symbols: [], edges: [] };
    }
  }
}
