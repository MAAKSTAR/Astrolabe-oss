import * as vscode from 'vscode';

export interface OpenAiSamplingOptions {
  temperature?: number;
  topP?: number;
  topK?: number;
  minP?: number;
  repeatPenalty?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
}

export interface OpenAiPayloadCapabilities {
  supportsRepeatPenalty?: boolean;
  supports_repeat_penalty?: boolean;
  includeUsage?: boolean;
  cachePrompt?: boolean;
  sampling?: OpenAiSamplingOptions;
  reasoning?: {
    mode?: 'auto' | 'on' | 'off';
    effort?: string;
    supported?: boolean;
    canToggle?: boolean;
    supportedEfforts?: string[];
    disableViaEffort?: 'none' | 'off';
  };
}

export function buildOpenAiPayload(
  model: string,
  openAiMessages: any[],
  openAiTools: any[] = [],
  capabilities?: OpenAiPayloadCapabilities,
) {
  const config = vscode.workspace.getConfiguration('exovonhub');
  const userConfiguredMaxTokens = config.get<number>('localMaxTokens') || 16384;
  const supportsRepeatPenalty =
    capabilities?.supportsRepeatPenalty !== false &&
    capabilities?.supports_repeat_penalty !== false;

  let payloadObj: any = {
    model: model,
    messages: openAiMessages,
    tools: openAiTools.length > 0 ? openAiTools : undefined,
    stream: true,
    max_tokens: userConfiguredMaxTokens
  };

  if (capabilities?.includeUsage) {
    payloadObj.stream_options = { include_usage: true };
  }

  if (capabilities?.cachePrompt) {
    payloadObj.cache_prompt = true;
  }

  const sampling = capabilities?.sampling;
  if (sampling) {
    if (typeof sampling.temperature === 'number') {
      payloadObj.temperature = sampling.temperature;
    }
    if (typeof sampling.topP === 'number') {
      payloadObj.top_p = sampling.topP;
    }
    if (typeof sampling.frequencyPenalty === 'number') {
      payloadObj.frequency_penalty = sampling.frequencyPenalty;
    }
    if (typeof sampling.presencePenalty === 'number') {
      payloadObj.presence_penalty = sampling.presencePenalty;
    }
    if (supportsRepeatPenalty) {
      if (typeof sampling.repeatPenalty === 'number') {
        payloadObj.repeat_penalty = sampling.repeatPenalty;
      }
      if (typeof sampling.topK === 'number') {
        payloadObj.top_k = sampling.topK;
      }
      if (typeof sampling.minP === 'number') {
        payloadObj.min_p = sampling.minP;
      }
    }
  }

  const reasoningCfg = capabilities?.reasoning;
  const reasoningMode = reasoningCfg?.mode;
  const reasoningEffort = reasoningCfg?.effort;
  const reasoningSupported = reasoningCfg?.supported !== false;
  const canToggleReasoning = reasoningCfg?.canToggle !== false;
  const supportedEfforts = reasoningCfg?.supportedEfforts;
  const disableViaEffort = reasoningCfg?.disableViaEffort;

  const isEffortAllowed = (eff?: string): eff is string => {
    if (!eff || eff === 'auto') return false;
    if (!Array.isArray(supportedEfforts)) return true;
    if (supportedEfforts.length === 0) return false;
    return supportedEfforts.includes(eff);
  };

  if (reasoningSupported) {
    if (reasoningMode === 'off' && canToggleReasoning) {
      if (disableViaEffort) {
        payloadObj.reasoning_effort = disableViaEffort;
      }
      payloadObj.chat_template_kwargs = {
        ...(payloadObj.chat_template_kwargs || {}),
        thinking: false,
        enable_thinking: false,
      };
    } else if (reasoningMode === 'on' || isEffortAllowed(reasoningEffort)) {
      const explicitEffort = isEffortAllowed(reasoningEffort) ? reasoningEffort : undefined;
      payloadObj.chat_template_kwargs = {
        ...(payloadObj.chat_template_kwargs || {}),
        ...(canToggleReasoning ? { thinking: true, enable_thinking: true } : {}),
        ...(explicitEffort ? { reasoning_effort: explicitEffort } : {}),
      };
      if (explicitEffort) {
        payloadObj.reasoning_effort = explicitEffort;
      }
    }
  }

  if (model === 'deepseek-v4-flash') {
    payloadObj.model = 'deepseek-ai/deepseek-v4-flash';
    payloadObj.max_tokens = 16384;
    if (reasoningMode === 'off') {
      payloadObj.reasoning_effort = 'none';
      payloadObj.chat_template_kwargs = {
        ...(payloadObj.chat_template_kwargs || {}),
        thinking: false,
        enable_thinking: false,
      };
    } else {
      const dsEffort = reasoningEffort && reasoningEffort !== 'auto' ? reasoningEffort : 'high';
      payloadObj.chat_template_kwargs = {
        ...(payloadObj.chat_template_kwargs || {}),
        thinking: true,
        enable_thinking: true,
        reasoning_effort: dsEffort,
      };
      payloadObj.reasoning_effort = dsEffort;
    }
  } else if (model === 'glm-5.2') {
    payloadObj.model = 'glm-5.2'; 
  } else if (model.startsWith('mimo-v2.5')) {
    payloadObj.model = model; 
  }

  return payloadObj;
}
