/**
 * Structure-aware tool output budgeting so large tool responses stay within
 * prompt budgets without corrupting JSON envelopes or snapping mid-line.
 */

const DEFAULT_MAX_TOOL_RESPONSE_CHARS = 6000;

function trimTextAtNewlines(text: string, budgetChars: number, omittedLabel = 'output'): string {
  if (text.length <= budgetChars) return text;
  if (budgetChars < 160) {
    return `${text.slice(0, Math.max(40, budgetChars - 20))}... [truncated]`;
  }

  const headTarget = Math.floor(budgetChars * 0.65);
  const tailTarget = Math.floor(budgetChars * 0.25);

  let headEnd = text.lastIndexOf('\n', headTarget);
  if (headEnd < Math.floor(headTarget * 0.4)) {
    headEnd = headTarget;
  }

  let tailStart = text.indexOf('\n', text.length - tailTarget);
  if (tailStart === -1 || tailStart <= headEnd) {
    tailStart = Math.max(headEnd + 1, text.length - tailTarget);
  } else {
    tailStart += 1;
  }

  const omittedChars = Math.max(0, tailStart - headEnd);
  const omittedLines = text.slice(headEnd, tailStart).split('\n').length;
  const marker = `\n... [${omittedChars.toLocaleString()} chars / ~${omittedLines} lines of ${omittedLabel} truncated for context budget] ...\n`;
  return `${text.slice(0, headEnd)}${marker}${text.slice(tailStart)}`;
}

function tryBudgetJsonResult(rawText: string, innerBudget: number): string | null {
  const trimmed = rawText.trim();
  if (!(trimmed.startsWith('{') || trimmed.startsWith('['))) {
    return null;
  }

  let parsed: any;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (Array.isArray(parsed)) {
    const out: any[] = [];
    for (let i = 0; i < parsed.length; i++) {
      out.push(parsed[i]);
      const candidate = JSON.stringify(out);
      if (candidate.length > innerBudget - 80) {
        out.pop();
        out.push({ _truncated: true, omittedItems: parsed.length - out.length });
        break;
      }
    }
    return JSON.stringify(out, null, 2);
  }

  if (parsed && typeof parsed === 'object') {
    const clone: Record<string, any> = { ...parsed };

    const shrinkArrayField = (key: string, maxInitial: number, minKeep: number) => {
      if (!Array.isArray(clone[key]) || clone[key].length <= minKeep) return;
      const arr = clone[key];
      let keep = Math.min(arr.length, maxInitial);
      while (keep >= minKeep) {
        clone[key] = arr.slice(0, keep);
        if (arr.length > keep) {
          clone[`${key}Omitted`] = arr.length - keep;
        }
        if (JSON.stringify(clone).length <= innerBudget) break;
        if (keep === minKeep) break;
        keep = Math.max(minKeep, Math.floor(keep * 0.6));
      }
    };

    if (typeof clone.visibleText === 'string' && clone.visibleText.length > Math.floor(innerBudget * 0.35)) {
      clone.visibleText = trimTextAtNewlines(clone.visibleText, Math.max(180, Math.floor(innerBudget * 0.35)), 'visibleText');
    }

    shrinkArrayField('interactiveElements', 25, 4);
    for (const key of ['results', 'matches', 'files', 'tools', 'mcpTools', 'chunks', 'entries']) {
      shrinkArrayField(key, 20, 3);
    }

    // Progressively compact long string fields (e.g., visibleText or error/stdout logs) until budget fits
    for (const ratio of [0.3, 0.15, 0.08]) {
      if (JSON.stringify(clone).length <= innerBudget) break;
      for (const key of Object.keys(clone)) {
        if (JSON.stringify(clone).length <= innerBudget) break;
        if (typeof clone[key] === 'string' && clone[key].length > 160) {
          const cap = Math.max(120, Math.floor(innerBudget * ratio));
          clone[key] = trimTextAtNewlines(clone[key], cap, key);
        }
      }
    }

    let serialized = JSON.stringify(clone, null, 2);
    if (serialized.length <= innerBudget) {
      return serialized;
    }

    serialized = JSON.stringify(clone);
    if (serialized.length <= innerBudget) {
      return serialized;
    }
  }

  return null;
}

/**
 * Serializes a tool `{ result }` response cleanly within `maxChars`, always
 * returning valid JSON so OpenAI/llama.cpp tool-result parsers never fail.
 */
export function budgetToolResponsePayload(
  toolName: string,
  responseObj: unknown,
  maxChars: number = DEFAULT_MAX_TOOL_RESPONSE_CHARS,
): string {
  const fullJson = JSON.stringify(responseObj);
  if (fullJson.length <= maxChars) {
    return fullJson;
  }

  const envelope =
    responseObj && typeof responseObj === 'object' && 'result' in (responseObj as Record<string, unknown>)
      ? { ...(responseObj as Record<string, unknown>) }
      : { result: typeof responseObj === 'string' ? responseObj : fullJson };

  const rawResult = typeof envelope.result === 'string' ? envelope.result : JSON.stringify(envelope.result);
  let budgetForResult = Math.max(200, maxChars - 120);

  for (let attempt = 0; attempt < 3; attempt++) {
    const jsonTrimmed = tryBudgetJsonResult(rawResult, budgetForResult);
    const candidateResult = jsonTrimmed ?? trimTextAtNewlines(rawResult, budgetForResult, `${toolName} output`);
    const candidateJson = JSON.stringify({ ...envelope, result: candidateResult });
    if (candidateJson.length <= maxChars || budgetForResult <= 200) {
      return candidateJson;
    }
    const overflowRatio = maxChars / candidateJson.length;
    budgetForResult = Math.max(200, Math.floor(budgetForResult * overflowRatio * 0.9));
  }

  return JSON.stringify({
    ...envelope,
    result: trimTextAtNewlines(rawResult, 200, `${toolName} output`),
  });
}
