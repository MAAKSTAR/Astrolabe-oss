export type ReasoningMode = 'auto' | 'on' | 'off';
export type ReasoningEffort = 'auto' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface DaemonReasoningCapabilities {
  supported: boolean;
  can_toggle?: boolean;
  default_enabled?: boolean;
  modes?: string[];
  efforts?: string[];
  default_effort?: string | null;
  disable_via_effort?: string | null;
  source?: string;
}

export interface ReasoningCapabilities {
  supported: boolean;
  canToggle: boolean;
  defaultEnabled: boolean;
  modes: ReasoningMode[];
  efforts: ReasoningEffort[];
  defaultEffort?: ReasoningEffort;
  disableViaEffort?: 'none' | 'off';
  source: 'daemon' | 'heuristic' | 'none';
}

export interface ReasoningModelMeta {
  architecture?: string;
  name?: string;
  modality?: string;
  model_family?: string;
  reasoning_capabilities?: DaemonReasoningCapabilities | null;
}

const VALID_MODES = new Set<ReasoningMode>(['auto', 'on', 'off']);
const VALID_EFFORTS = new Set<ReasoningEffort>([
  'auto',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

const NON_REASONING_RE =
  /(refact|-fim\b|embed|bge|nomic|llama[-_.]?(?:2|3(?:\.[123])?)|mistral[-_.]?7b|qwen[-_.]?(?:1\.5|2(?:\.5)?)|gemma[-_.]?[23]\b|gpt[-_.]?4o|gpt[-_.]?4[-_.]?turbo|gemini[-_.]?(?:1\.5|2\.0))/i;

const NO_CAPABILITIES: ReasoningCapabilities = {
  supported: false,
  canToggle: false,
  defaultEnabled: false,
  modes: [],
  efforts: [],
  source: 'none',
};

export function normalizeReasoningMode(val?: string): ReasoningMode {
  return val === 'on' || val === 'off' ? val : 'auto';
}

export function normalizeReasoningEffort(val?: string): ReasoningEffort {
  return val && VALID_EFFORTS.has(val as ReasoningEffort) ? (val as ReasoningEffort) : 'auto';
}

export function formatReasoningEffortLabel(effort: ReasoningEffort, compact = false): string {
  switch (effort) {
    case 'auto':
      return 'Auto';
    case 'minimal':
      return compact ? 'Min' : 'Minimal';
    case 'low':
      return 'Low';
    case 'medium':
      return compact ? 'Med' : 'Medium';
    case 'high':
      return 'High';
    case 'xhigh':
      return compact ? 'XHigh' : 'Extra High';
    case 'max':
      return 'Max';
  }
}

function normalizeDaemonCaps(raw: DaemonReasoningCapabilities): ReasoningCapabilities {
  if (!raw.supported) {
    return {
      supported: false,
      canToggle: false,
      defaultEnabled: false,
      modes: [],
      efforts: [],
      source: 'daemon',
    };
  }
  const modes = (raw.modes || [])
    .map((m) => m.toLowerCase() as ReasoningMode)
    .filter((m) => VALID_MODES.has(m));
  const efforts = (raw.efforts || [])
    .map((e) => e.toLowerCase() as ReasoningEffort)
    .filter((e) => VALID_EFFORTS.has(e));
  const canToggle = Boolean(raw.can_toggle);
  const resolvedModes: ReasoningMode[] =
    modes.length > 0 ? modes : canToggle ? ['auto', 'on', 'off'] : ['on'];
  const disableVia =
    raw.disable_via_effort === 'none' || raw.disable_via_effort === 'off'
      ? raw.disable_via_effort
      : undefined;
  const defaultEffort =
    raw.default_effort && VALID_EFFORTS.has(raw.default_effort.toLowerCase() as ReasoningEffort)
      ? (raw.default_effort.toLowerCase() as ReasoningEffort)
      : undefined;

  return {
    supported: true,
    canToggle,
    defaultEnabled: raw.default_enabled !== false,
    modes: resolvedModes,
    efforts,
    ...(defaultEffort ? { defaultEffort } : {}),
    ...(disableVia ? { disableViaEffort: disableVia } : {}),
    source: 'daemon',
  };
}

/** Resolve exact thinking & effort capabilities from daemon GGUF inspection or cloud model family. */
export function getReasoningCapabilities(
  modelId?: string,
  meta?: ReasoningModelMeta,
): ReasoningCapabilities {
  const cleanId = (modelId || '').replace(/^(local|diffusion|vision|video|music|audio):/i, '').trim();
  if (!cleanId) {
    return NO_CAPABILITIES;
  }
  if (meta?.modality && ['image', 'video', 'music', 'audio', 'component'].includes(meta.modality)) {
    return NO_CAPABILITIES;
  }
  if (meta?.model_family && ['diffusion_flow', 'pipeline_component'].includes(meta.model_family)) {
    return NO_CAPABILITIES;
  }
  if (cleanId.toLowerCase().startsWith('diffusion:') || /\.(safetensors|sft)$/i.test(cleanId)) {
    return NO_CAPABILITIES;
  }

  if (meta?.reasoning_capabilities) {
    return normalizeDaemonCaps(meta.reasoning_capabilities);
  }

  const combined = `${cleanId} ${meta?.name || ''} ${meta?.architecture || ''}`.toLowerCase();

  if (
    /\binstruct\b/i.test(combined) &&
    !/thinking|reason|gemma[-_.]?4/i.test(combined)
  ) {
    return { ...NO_CAPABILITIES, source: 'heuristic' };
  }

  if (/gemini[-_.]?2\.5[-_.]?pro/i.test(combined)) {
    return {
      supported: true,
      canToggle: false,
      defaultEnabled: true,
      modes: ['on'],
      efforts: ['auto', 'low', 'medium', 'high', 'max'],
      source: 'heuristic',
    };
  }
  if (/gemini[-_.]?2\.5/i.test(combined)) {
    return {
      supported: true,
      canToggle: true,
      defaultEnabled: true,
      modes: ['auto', 'on', 'off'],
      efforts: ['auto', 'minimal', 'low', 'medium', 'high', 'max'],
      source: 'heuristic',
    };
  }
  if (/gemini[-_.]?3/i.test(combined)) {
    const isPro = /\bpro\b/i.test(combined);
    return {
      supported: true,
      canToggle: !isPro,
      defaultEnabled: true,
      modes: isPro ? ['on'] : ['auto', 'on', 'off'],
      efforts: isPro
        ? ['auto', 'low', 'medium', 'high']
        : ['auto', 'minimal', 'low', 'medium', 'high'],
      source: 'heuristic',
    };
  }
  if (/deepseek[-_.]?r1|\bqwq\b|\bqvq\b|\br1\b/i.test(combined)) {
    return {
      supported: true,
      canToggle: false,
      defaultEnabled: true,
      modes: ['on'],
      efforts: [],
      source: 'heuristic',
    };
  }
  if (/deepseek[-_.]?(v3|v4)/i.test(combined)) {
    return {
      supported: true,
      canToggle: true,
      defaultEnabled: true,
      modes: ['auto', 'on', 'off'],
      efforts: ['auto', 'low', 'medium', 'high'],
      source: 'heuristic',
    };
  }
  if (/gpt[-_.]?oss|\bo[134](?:\b|-)|gpt[-_.]?5/i.test(combined)) {
    return {
      supported: true,
      canToggle: false,
      defaultEnabled: true,
      modes: ['on'],
      efforts: ['auto', 'low', 'medium', 'high'],
      source: 'heuristic',
    };
  }
  if (/spark/i.test(combined)) {
    return {
      supported: true,
      canToggle: true,
      defaultEnabled: true,
      modes: ['auto', 'on', 'off'],
      efforts: ['auto', 'low', 'high'],
      defaultEffort: 'high',
      source: 'heuristic',
    };
  }
  if (/qwen4/i.test(combined)) {
    return {
      supported: true,
      canToggle: true,
      defaultEnabled: true,
      modes: ['auto', 'on', 'off'],
      efforts: ['auto', 'low', 'high', 'xhigh'],
      defaultEffort: 'high',
      disableViaEffort: 'off',
      source: 'heuristic',
    };
  }
  if (/bonsai/i.test(combined) && /2\.5/i.test(combined)) {
    return {
      supported: true,
      canToggle: true,
      defaultEnabled: true,
      modes: ['auto', 'on', 'off'],
      efforts: ['auto', 'low', 'medium', 'xhigh'],
      defaultEffort: 'xhigh',
      source: 'heuristic',
    };
  }
  if (/inkling/i.test(combined)) {
    return {
      supported: true,
      canToggle: true,
      defaultEnabled: true,
      modes: ['auto', 'on', 'off'],
      efforts: ['auto', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'high',
      disableViaEffort: 'none',
      source: 'heuristic',
    };
  }
  if (/lfm2\.5.*(?:24b|thinking|qad)/i.test(combined)) {
    return {
      supported: true,
      canToggle: false,
      defaultEnabled: true,
      modes: ['on'],
      efforts: [],
      source: 'heuristic',
    };
  }
  if (NON_REASONING_RE.test(combined)) {
    return { ...NO_CAPABILITIES, source: 'heuristic' };
  }
  if (/(qwen3\.?5|qwen3|gemma[-_.]?4|glm[-_.]?(4\.5|5)|magistral|cogito|think|reason|freedom)/i.test(combined)) {
    return {
      supported: true,
      canToggle: true,
      defaultEnabled: true,
      modes: ['auto', 'on', 'off'],
      efforts: [],
      source: 'heuristic',
    };
  }

  return { ...NO_CAPABILITIES, source: 'heuristic' };
}

export function isReasoningSupportedModel(
  modelId?: string,
  meta?: ReasoningModelMeta,
): boolean {
  return getReasoningCapabilities(modelId, meta).supported;
}

/** Clamp a saved mode & effort choice so only supported values for the active model remain active. */
export function clampReasoningSelection(
  mode: ReasoningMode,
  effort: ReasoningEffort,
  caps: ReasoningCapabilities,
): { mode: ReasoningMode; effort: ReasoningEffort } {
  if (!caps.supported) {
    return { mode: 'off', effort: 'auto' };
  }
  const nextMode = caps.modes.includes(mode)
    ? mode
    : caps.modes.includes('auto')
      ? 'auto'
      : caps.modes[0] || 'on';
  const nextEffort =
    caps.efforts.length === 0
      ? 'auto'
      : caps.efforts.includes(effort)
        ? effort
        : caps.efforts.includes('auto')
          ? 'auto'
          : caps.efforts[0] || 'auto';
  return { mode: nextMode, effort: nextEffort };
}
