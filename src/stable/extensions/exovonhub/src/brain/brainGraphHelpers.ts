import * as path from 'path';

export interface BrainImpactResult {
  id: string;
  name: string;
  file_path: string;
  content: string;
  relation: 'root' | 'caller' | 'dependency';
  edge_type?: string;
  depth: number;
}

export function normalizePosix(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

export function normalizeWorkspaceRelPath(filePath: string, workspaceRoot: string): string {
  if (!filePath) return '';
  const normFile = normalizePosix(filePath);
  if (!workspaceRoot) return normFile;
  const normRoot = normalizePosix(workspaceRoot).replace(/\/+$/, '');
  if (normFile === normRoot) return '';
  if (normFile.startsWith(normRoot + '/')) {
    return normFile.slice(normRoot.length + 1);
  }
  const rel = path.isAbsolute(filePath) ? path.relative(workspaceRoot, filePath) : filePath;
  return normalizePosix(rel);
}

/**
 * Produces one canonical symbol/edge endpoint ID format so `symbols.id`
 * always joins cleanly with `edges.source_id` and resolved `edges.target_id`.
 * Leaves `unresolved:<name>` placeholders untouched.
 */
export function toScopedSymbolId(rawId: string, workspaceRoot: string): string {
  if (!rawId) return rawId;
  if (rawId.startsWith('unresolved:')) return rawId;

  const normRoot = workspaceRoot ? normalizePosix(workspaceRoot).replace(/\/+$/, '') : '';
  let remainder = rawId;
  if (normRoot && remainder.startsWith(normRoot + '::')) {
    remainder = remainder.slice(normRoot.length + 2);
  }
  remainder = normalizePosix(remainder);
  if (normRoot && remainder.startsWith(normRoot + '/')) {
    remainder = remainder.slice(normRoot.length + 1);
  }
  return normRoot ? `${normRoot}::${remainder}` : remainder;
}

export function resolveEdgeTargetId(
  rawTargetId: string,
  nameToScopedId: Map<string, string>,
  workspaceRoot: string,
): string {
  if (!rawTargetId) return rawTargetId;
  if (rawTargetId.startsWith('unresolved:')) {
    const targetName = rawTargetId.slice('unresolved:'.length).trim();
    if (targetName && nameToScopedId.has(targetName)) {
      return nameToScopedId.get(targetName)!;
    }
    return `unresolved:${targetName}`;
  }
  return toScopedSymbolId(rawTargetId, workspaceRoot);
}

/**
 * Extracts likely identifier/symbol names from a natural-language user prompt
 * so `contextCard(prompt)` can perform real graph lookups instead of querying
 * `WHERE name = '<full sentence>'`.
 */
export function extractCandidateSymbols(query: string, max = 5): string[] {
  if (!query) return [];
  const stopWords = new Set([
    'this', 'that', 'with', 'from', 'have', 'what', 'when', 'where', 'which',
    'would', 'could', 'should', 'about', 'there', 'their', 'please', 'thanks',
    'make', 'just', 'like', 'need', 'want', 'does', 'into', 'also', 'some',
    'more', 'very', 'then', 'than', 'only', 'code', 'file', 'files', 'bugs',
    'error', 'errors', 'issue', 'issues', 'help', 'look', 'check', 'build',
    'test', 'tests', 'update', 'change', 'create', 'delete', 'remove', 'using',
    'given', 'there', 'here', 'working', 'broken', 'failing', 'function',
  ]);
  const tokens = query.match(/[A-Za-z_][A-Za-z0-9_]{2,}/g) || [];
  const scored: Array<{ token: string; score: number }> = [];
  const seen = new Set<string>();

  for (const raw of tokens) {
    const lower = raw.toLowerCase();
    if (stopWords.has(lower) || seen.has(raw)) continue;
    seen.add(raw);
    const hasCamelOrSnake = /[a-z][A-Z]/.test(raw) || raw.includes('_') || /^[A-Z][a-z]+[A-Z]/.test(raw);
    const score = (hasCamelOrSnake ? 10 : 0) + Math.min(raw.length, 24) * 0.2;
    if (hasCamelOrSnake || raw.length >= 5) {
      scored.push({ token: raw, score });
    }
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((s) => s.token);
}

export function formatBrainContextCard(
  payload: {
    query: string;
    semanticMatches: Array<{ symbol: string; file: string; contentSnippet?: string }>;
    impactAnalysis: Array<{ name: string; file?: string; relation?: string }>;
    recentCommits: Array<{ hash: string; timestamp: string; symbols: string }>;
  },
  maxChars = 2400,
): string {
  const hasSemantic = payload.semanticMatches.length > 0;
  const hasImpact = payload.impactAnalysis.length > 0;
  const hasCommits = payload.recentCommits.length > 0;
  if (!hasSemantic && !hasImpact && !hasCommits) {
    return '';
  }

  const sections: string[] = [];
  if (hasSemantic) {
    const lines = payload.semanticMatches.slice(0, 6).map((m) => {
      const snippet = (m.contentSnippet || '').replace(/\s+/g, ' ').trim().slice(0, 140);
      return `- \`${m.symbol}\` (${m.file})${snippet ? `: ${snippet}` : ''}`;
    });
    sections.push(`Relevant symbols:\n${lines.join('\n')}`);
  }
  if (hasImpact) {
    const lines = payload.impactAnalysis.slice(0, 12).map((i) => {
      const rel = i.relation && i.relation !== 'root' ? ` [${i.relation}]` : '';
      return `- \`${i.name}\`${i.file ? ` (${i.file})` : ''}${rel}`;
    });
    sections.push(`Graph relationships:\n${lines.join('\n')}`);
  }
  if (hasCommits) {
    const lines = payload.recentCommits.slice(0, 4).map((c) => `- ${c.hash.slice(0, 8)} (${c.timestamp})`);
    sections.push(`Recent commits:\n${lines.join('\n')}`);
  }

  const body = sections.join('\n\n');
  const clamped = body.length > maxChars ? body.slice(0, maxChars).trimEnd() + '\n...' : body;
  return `<|BRAIN_CONTEXT|>\nAuto-retrieved codebase graph context for this turn:\n${clamped}\n</|BRAIN_CONTEXT|>`;
}
