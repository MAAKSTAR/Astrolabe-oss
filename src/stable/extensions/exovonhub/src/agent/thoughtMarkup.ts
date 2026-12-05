/**
 * Shared helpers for detecting, stripping, and extracting LLM reasoning/thought
 * blocks across all local and cloud model tag dialects (XML, Gemma 4 channels,
 * Harmony tokens, and malformed unclosed `<thought ...` openers).
 */

const THOUGHT_BLOCK_PATTERNS: RegExp[] = [
  /<\|?(?:thought|think|reasoning|reason|thinking)(?:\s*\|?>|(?=[ \t]+\S|\r?\n|$))[\s\S]*?(?:<\/(?:thought|think|reasoning|reason|thinking|channel)\s*\|?>|<\|?end_of_thought\|?>|<\|?end_thinking\|?>|<\|?channel\|?>|<channel\|>|<\|?channel>(?:final|model)(?:<\|message\|>)?|(?=<\|?(?:call:|tool_call|function_call|tool_name))|$)/gi,
  /<\|?channel\|?>(?:thought|analysis|thinking)[\s\S]*?(?:<\/channel\s*\|?>|<\|?channel\|?>|<channel\|>|<\|?channel>(?:final|model)(?:<\|message\|>)?|$)/gi,
];

/**
 * Strips wrapper tokens from text already known to belong to a reasoning stream
 * (`delta.reasoning_content`, `part.thought === true`, etc.) without dropping the
 * reasoning text itself.
 */
export function stripThoughtWrapperTags(text: string): string {
  if (!text) return '';
  return text
    .replace(/<\|?channel\|?>(?:thought|analysis|thinking|final|model)(?:<\|message\|>)?/gi, '')
    .replace(/<channel\|thought>/gi, '')
    .replace(/<\/?(?:thought|think|reasoning|reason|thinking|channel)(?:\s*\|?>|(?=[ \t]+\S|\r?\n|$))/gi, '')
    .replace(/<\|(?:thought|think|reasoning|reason|thinking)\|?>/gi, '')
    .replace(/<\|?(?:start_of_thought|begin_of_thought|end_of_thought|start_thinking|end_thinking)\|?>/gi, '')
    .replace(/<channel\|>/gi, '')
    .replace(/<\|?channel\|?>/gi, '');
}

/**
 * Extracts thought content and clean user-facing answer text from a completed
 * model response, handling standard, channel-based, and malformed `<thought ...` openers.
 */
export function extractThoughtAndCleanText(rawText: string): { cleanText: string; thought: string } {
  let text = rawText || '';
  let thought = '';

  for (const pattern of THOUGHT_BLOCK_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const inner = stripThoughtWrapperTags(match[0]).trim();
      if (inner) {
        thought = thought ? `${thought}\n${inner}` : inner;
      }
    }
    text = text.replace(pattern, '').trim();
  }

  text = text
    .replace(/<\|?channel\|?>(?:thought|analysis|thinking|final|model)(?:<\|message\|>)?/gi, '')
    .replace(/<channel\|thought>/gi, '')
    .replace(/<\|?(?:thought|think|reasoning|reason|thinking)(?:\s*\|?>|(?=[ \t]+\S|\r?\n|$))/gi, '')
    .replace(/<\/(?:thought|think|reasoning|reason|thinking|channel)\s*\|?>/gi, '')
    .replace(/<\|?(?:start_of_thought|begin_of_thought|end_of_thought|start_thinking|end_thinking)\|?>/gi, '')
    .replace(/<channel\|>/gi, '')
    .replace(/<\|?channel\|?>/gi, '')
    .replace(/<\/?end_of_turn>/gi, '')
    .replace(/<\|?end_of_turn\|?>/gi, '')
    .replace(/<\/?start_of_turn>/gi, '')
    .replace(/<\|?start_of_turn\|?>/gi, '')
    .replace(/<\|im_end\|>/gi, '')
    .replace(/<\|im_start\|>/gi, '')
    .replace(/<\|eot_id\|>/gi, '')
    .replace(/<\|turn_end\|>/gi, '')
    .trim();

  return { cleanText: text, thought: thought.trim() };
}

/**
 * Replaces the `<thought>...</thought>` prompt directive with native-thinking
 * guidance when the active model already emits native reasoning tokens.
 */
export function adaptPromptForNativeReasoning(prompt: string): string {
  return prompt
    .replace(
      /- Formulate a clear strategy in your internal <thought>\.\.\.<\/thought>\./g,
      '- Formulate a clear strategy internally before invoking tools or responding.',
    )
    .replace(
      /5\. Always wrap internal reasoning in <thought>\.\.\.<\/thought> tags\. Only text outside those tags is shown to the user\./g,
      '5. Keep all internal planning inside your native thinking channel; output only clean final responses or tool calls outside it.',
    )
    .replace(
      /9\. DIRECT USER COMMUNICATION: Always output your final answer, summary, or explanations outside of <thought> tags so the user receives your response directly in chat\. Do not end a turn with only <thought> tags without generating text for the user\./g,
      '9. DIRECT USER COMMUNICATION: Always output your final answer, summary, or explanations in your visible response rather than ending after internal thinking.',
    )
    .replace(
      /- Always wrap your internal reasoning or planning in <thought>\.\.\.<\/thought> tags before calling tools or answering the user\. ONLY text outside of <thought> tags will be shown to the user as your actual reply\./g,
      '- Keep internal planning inside your native thinking channel before calling tools or answering the user.',
    );
}
