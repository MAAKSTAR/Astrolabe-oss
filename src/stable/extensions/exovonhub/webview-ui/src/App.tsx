import { useState, useEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import type { Message, ToolCall, ChatThread, UserQuestionAnswer, TaskChecklistState } from './types'
import { ChatScreen, inferModelKind } from './components/ChatScreen'
import {
  resolveSavedModelPreference,
  type ModelPreferencesMap,
} from './components/settings/modelPreferencesClient'
import {
  clampReasoningSelection,
  getReasoningCapabilities,
  normalizeReasoningEffort,
  normalizeReasoningMode,
  type DaemonReasoningCapabilities,
  type ReasoningEffort,
  type ReasoningMode,
} from './utils/reasoningSupport'
import { ChatHistoryDrawer } from './components/ChatHistoryDrawer'
import { CortexCanvas } from './components/CortexCanvas'
import { HubScreen } from './components/HubScreen'
import { getVsCodeApi } from './vscodeApi'
import { buildEffectiveHistory, type ContextFileItem } from './utils/dragDropContext'
import { cleanupResolvedOrPendingUserQuestions, resolveUserQuestionInMessages } from './utils/userQuestionTimeline'
import { computeThreadTokenStats } from './utils/threadTokenStats'
import { resolveToolStepMeta } from './utils/toolStepMetadata'
import { stripLeakedThoughtMarkup } from './utils/timelineBlocks'
import type { SkillSummary } from './utils/slashCommandMatch'
import type { QueuedPromptItem } from './components/QueuedMessagesBar'

import { MotionStudioPanel } from './components/MotionStudioPanel'
import { LiveTelemetryTray, type LiveTelemetrySnapshot } from './components/LiveTelemetryTray'
import { applyAstrolabeUiPreferences, playCompletionChime } from './utils/uiPreferences'

type LocalModelEntry = {
  id: string;
  name: string;
  size_display?: string;
  quantization?: string;
  architecture?: string;
  loaded?: boolean;
  is_primary?: boolean;
  modality?: string;
  relative_path?: string;
  component_role?: string | null;
  model_family?: string;
  reasoning_capabilities?: DaemonReasoningCapabilities | null;
};

type ExtendedMessage = Message & {
  generatingModelName?: string;
  generatingMediaType?: 'image' | 'video';
  generatedMediaType?: 'image' | 'video';
  generatedMediaUrl?: string;
  generatedMediaMime?: string;
  savedPath?: string;
};

// Safely obtain VS Code API (graceful fail to mock in local browser HMR development)
const vscodeApi = getVsCodeApi();

// Clean utility function to bypass React compiler impure render warnings
let _idCounter = 0;
const generateMessageId = (prefix: string): string => {
  _idCounter++;
  return `${Date.now()}-${String(_idCounter).padStart(5, '0')}-${prefix}-${Math.random().toString(36).slice(2, 6)}`;
};

interface GovernorStatus {
  cpuThreads: number;
  allocatedMb: number;
  totalMemMb: number;
  engine: string;
  nodeCount: number;
  pruningGuardrails: string;
}

export default function App() {
  // Navigation
  const [activeTab, setActiveTab] = useState<'agent' | 'cortex' | 'motion' | 'hub'>('agent');
  
  // Workspace Info

  const [speculativeDiffs, setSpeculativeDiffs] = useState<Array<{ path: string; diffLines: Array<{ type: 'added' | 'removed' | 'unchanged'; text: string }> }>>([]);
  const [isGovernorModalOpen, setIsGovernorModalOpen] = useState<boolean>(false);
  const [governorStatus, setGovernorStatus] = useState<GovernorStatus | null>(null);
  const [selectedModel, setSelectedModel] = useState<string>('');
  const selectedModelRef = useRef<string>(selectedModel);
  useEffect(() => {
    selectedModelRef.current = selectedModel;
  }, [selectedModel]);
  const [activeLocalModel, setActiveLocalModel] = useState<string>('');
  const [activeDiffusionModel, setActiveDiffusionModel] = useState<string>('');
  const [activeDiffusionResolution, setActiveDiffusionResolution] = useState<string>('');
  const [activeDiffusionModality, setActiveDiffusionModality] = useState<string>('');
  const [taskChecklist, setTaskChecklist] = useState<TaskChecklistState | null>(null);
  const taskCompletionSoundsRef = useRef<boolean>(true);
  const activeDiffusionModalityRef = useRef<string>(activeDiffusionModality);
  useEffect(() => {
    activeDiffusionModalityRef.current = activeDiffusionModality;
  }, [activeDiffusionModality]);
  const [availableLocalModels, setAvailableLocalModels] = useState<LocalModelEntry[]>([]);

  const resolveVisualModelMeta = (modelStr: string, modelsList: LocalModelEntry[], currentDiffModality: string) => {
    const raw = (modelStr || '').replace(/^(?:diffusion|video|local):/i, '');
    const rawBase = raw.split(/[\\/]/).pop() || raw;
    const match = modelsList.find(m =>
      m.id === raw || m.name === raw || (m.id?.split(/[\\/]/).pop() || '') === rawBase
    );
    const explicitModality = match?.modality || (modelStr.startsWith('video:') ? 'video' : (modelStr.startsWith('diffusion:') ? currentDiffModality : undefined));
    const kind = inferModelKind({
      ...(match || {}),
      id: match?.id || raw,
      name: match?.name || raw,
      modality: explicitModality
    });
    const isVideo = kind === 'video' || (modelStr.startsWith('diffusion:') && currentDiffModality === 'video');
    const isVisual = isVideo || kind === 'image' || modelStr.startsWith('diffusion:') || modelStr.startsWith('video:');
    return {
      isVisual,
      isVideo,
      modality: (isVideo ? 'video' : (isVisual ? 'image' : 'llm')) as 'video' | 'image' | 'llm'
    };
  };
  
  // Cortex State
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [cortexElements, setCortexElements] = useState<any[]>([]);
  const [agentFocusNodes, setAgentFocusNodes] = useState<string[]>([]);

  // Tab 1: AI Agent Thread State
  const [inputValue, setInputValue] = useState<string>('');
  const [isAgentThinking, setIsAgentThinking] = useState<boolean>(false);
  const [isPreempting, setIsPreempting] = useState<boolean>(false);
  const [stopClicks, setStopClicks] = useState<number>(0);
  const [selectedContextFiles, setSelectedContextFiles] = useState<ContextFileItem[]>([]);
  const [attachedImages, setAttachedImages] = useState<string[]>([]);
  const [workspaceRoot, setWorkspaceRoot] = useState<string>('');
  const [isCompactingContext, setIsCompactingContext] = useState<boolean>(false);
  
  // Chat Persistence State
  const [chatThreads, setChatThreads] = useState<ChatThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [isThreadsSidebarOpen, setIsThreadsSidebarOpen] = useState<boolean>(false);

  const [isLoadingThread, setIsLoadingThread] = useState<boolean>(false);
  const [isTelemetryTrayOpen, setIsTelemetryTrayOpen] = useState<boolean>(false);
  const [liveTelemetry, setLiveTelemetry] = useState<LiveTelemetrySnapshot | null>(null);
  const [planLevel, setPlanLevel] = useState<'none' | 'auto' | 'strict'>('auto');
  const [inspectorActive, setInspectorActive] = useState<boolean>(false);

  // Quota Info State
  const [quotaInfo, setQuotaInfo] = useState<{ usedPercentage: number, dailyLimit: number, tokensUsed: number, currentTier: string, modelsUsed: string[], resetsIn: string } | null>(null);

  // Local & Agent Context Window State
  const [currentContextTokens, setCurrentContextTokens] = useState<number>(0);
  const [maxContextTokens, setMaxContextTokens] = useState<number>(8192);
  const [modelPreferences, setModelPreferences] = useState<ModelPreferencesMap>({});
  const [activeReasoningCapabilities, setActiveReasoningCapabilities] = useState<DaemonReasoningCapabilities | null>(null);
  const [reasoningMode, setReasoningMode] = useState<ReasoningMode>('auto');
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>('auto');
  const [discoveredSkills, setDiscoveredSkills] = useState<SkillSummary[]>([]);
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [queuedMessages, setQueuedMessages] = useState<QueuedPromptItem[]>([]);
  const queuedMessagesRef = useRef<QueuedPromptItem[]>([]);
  queuedMessagesRef.current = queuedMessages;
  const activeRunWasCancelledRef = useRef(false);

  const stripBaseLower = (val?: string) =>
    String(val || '')
      .replace(/^(local|diffusion|vision|video|music|audio):/i, '')
      .split(/[\\/]/)
      .pop()
      ?.toLowerCase() || '';

  const effectiveActiveModel = selectedModel || (activeLocalModel ? `local:${activeLocalModel}` : '');
  const matchedLocalModel = availableLocalModels.find((m) => {
    const cleanTarget = stripBaseLower(effectiveActiveModel);
    return (
      Boolean(cleanTarget) &&
      (m.id === effectiveActiveModel ||
        stripBaseLower(m.id) === cleanTarget ||
        stripBaseLower(m.name) === cleanTarget)
    );
  });
  const reasoningCapabilities = getReasoningCapabilities(
    effectiveActiveModel,
    matchedLocalModel
      ? {
          architecture: matchedLocalModel.architecture,
          name: matchedLocalModel.name,
          modality: matchedLocalModel.modality,
          model_family: matchedLocalModel.model_family,
          reasoning_capabilities:
            matchedLocalModel.reasoning_capabilities ??
            (stripBaseLower(activeLocalModel) === stripBaseLower(effectiveActiveModel)
              ? activeReasoningCapabilities
              : undefined),
        }
      : stripBaseLower(activeLocalModel) === stripBaseLower(effectiveActiveModel) &&
          activeReasoningCapabilities
        ? { reasoning_capabilities: activeReasoningCapabilities }
        : undefined,
  );

  useEffect(() => {
    const pref = resolveSavedModelPreference(modelPreferences, effectiveActiveModel, activeLocalModel);
    const clamped = clampReasoningSelection(
      normalizeReasoningMode(pref?.reasoningMode),
      normalizeReasoningEffort(pref?.reasoningEffort),
      reasoningCapabilities,
    );
    setReasoningMode(clamped.mode);
    setReasoningEffort(clamped.effort);
  }, [
    effectiveActiveModel,
    activeLocalModel,
    modelPreferences,
    reasoningCapabilities.supported,
    reasoningCapabilities.canToggle,
    reasoningCapabilities.modes.join(','),
    reasoningCapabilities.efforts.join(','),
  ]);

  useEffect(() => {
    // Fetch initial quota and live engine settings state
    if (vscodeApi) {
      vscodeApi.postMessage({ command: 'fetchQuota' });
      vscodeApi.postMessage({ command: 'getSettingsState' });
    }

    // Auto-poll engine state every 3.5s so when a new model is loaded, UI updates itself immediately
    const pollInterval = setInterval(() => {
      if (vscodeApi) {
        vscodeApi.postMessage({ command: 'getSettingsState' });
      }
    }, 3500);

    return () => clearInterval(pollInterval);
  }, []);

  const [messages, setMessages] = useState<Message[]>([
    {
      id: 'welcome',
      sender: 'agent',
      text: 'I am Astrolabe, your autonomous AI assistant. I can help you research topics, answer questions, analyze documentation, and build or modify your code. How can I assist you today?',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      isHistory: true
    }
  ]);
  
  const chatEndRef = useRef<HTMLDivElement>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedStateRef = useRef<Record<string, string>>({});
  const messagesRef = useRef<Message[]>(messages);
  messagesRef.current = messages;
  const activeThreadIdRef = useRef<string | null>(activeThreadId);
  activeThreadIdRef.current = activeThreadId;

  // Persist active thread selection in localStorage for instant restore on restart
  useEffect(() => {
    if (activeThreadId) {
      localStorage.setItem('astrolabe_last_active_thread_id', activeThreadId);
    }
  }, [activeThreadId]);

  const flushSaveMessages = (threadId: string | null, msgs: Message[]) => {
    if (!threadId || msgs.length === 0 || !vscodeApi) return;
    const msgsToSave = msgs.filter(m => m.id !== 'welcome' && !m.isFileApproval && !m.isCommandApproval && !m.isPlanReview && !(m.isUserQuestion && m.userQuestionStatus === 'pending')).map(msg => {
      const copy = { ...msg };
      if (copy.fileDetailsToApprove) copy.fileDetailsToApprove = undefined;
      if (copy.commandToApprove) copy.commandToApprove = undefined;
      return copy;
    });
    
    let changedCount = 0;
    msgsToSave.forEach(msg => {
      const stringified = JSON.stringify(msg);
      if (lastSavedStateRef.current[msg.id] !== stringified) {
        vscodeApi.postMessage({ command: 'saveChatMessage', threadId, message: msg });
        lastSavedStateRef.current[msg.id] = stringified;
        changedCount++;
      }
    });
    
    if (changedCount > 0) {
      vscodeApi.postMessage({ command: 'getChatThreads' });
    }
  };

  // Immediate save on IDE close, reload, or page hide to guarantee no lost turns
  useEffect(() => {
    const handleUnload = () => {
      if (activeThreadIdRef.current && messagesRef.current.length > 0) {
        flushSaveMessages(activeThreadIdRef.current, messagesRef.current);
      }
    };
    window.addEventListener('beforeunload', handleUnload);
    window.addEventListener('pagehide', handleUnload);
    return () => {
      window.removeEventListener('beforeunload', handleUnload);
      window.removeEventListener('pagehide', handleUnload);
    };
  }, []);

  useEffect(() => {
    return () => {
      // Flush before switching thread
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        flushSaveMessages(activeThreadIdRef.current, messagesRef.current);
      }
      lastSavedStateRef.current = {};
    };
  }, [activeThreadId]);

  // Save latest messages to SQLite with smooth debounce (do NOT flush synchronously on every streamed token)
  useEffect(() => {
    if (activeThreadId && messages.length > 0 && vscodeApi) {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }

      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        flushSaveMessages(activeThreadId, messages);
      }, 500);
    }

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, [messages, activeThreadId]);

  const clearMidTurnQueueState = () => {
    queuedMessagesRef.current = [];
    setQueuedMessages([]);
    vscodeApi?.postMessage({ command: 'clearMidTurnQueue' });
  };

  const handleRemoveQueuedMessage = (id: string) => {
    const next = queuedMessagesRef.current.filter((item) => item.id !== id);
    queuedMessagesRef.current = next;
    setQueuedMessages(next);
    vscodeApi?.postMessage({ command: 'removeMidTurnMessage', id });
  };

  const handleEditQueuedMessage = (id: string, newText: string) => {
    const trimmed = newText.trim();
    if (!trimmed) return;
    const next = queuedMessagesRef.current.map((item) =>
      item.id === id ? { ...item, promptText: trimmed } : item,
    );
    queuedMessagesRef.current = next;
    setQueuedMessages(next);
    vscodeApi?.postMessage({ command: 'editMidTurnMessage', id, promptText: trimmed });
  };

  const handleClearChat = () => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      if (activeThreadIdRef.current && messagesRef.current.length > 0) {
        flushSaveMessages(activeThreadIdRef.current, messagesRef.current);
      }
    }
    clearMidTurnQueueState();
    lastSavedStateRef.current = {};
    if (vscodeApi) {
      vscodeApi.postMessage({ command: 'createNewThread' });
    }
  };

  const handleSelectThread = (threadId: string) => {
    if (!vscodeApi) return;
    if (threadId === activeThreadId) {
      return;
    }
    // Flush pending changes before switching
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      if (activeThreadIdRef.current && messagesRef.current.length > 0) {
        flushSaveMessages(activeThreadIdRef.current, messagesRef.current);
      }
    }
    clearMidTurnQueueState();
    setIsLoadingThread(true);
    lastSavedStateRef.current = {};
    vscodeApi.postMessage({ command: 'loadChatThread', threadId });
  };

  const handleDeleteThread = (threadId: string) => {
    if (vscodeApi) {
      vscodeApi.postMessage({ command: 'requestDeleteChatThread', threadId });
    }
  };

  const handleRenameThread = (threadId: string, newTitle: string) => {
    if (vscodeApi) {
      vscodeApi.postMessage({ command: 'renameChatThread', threadId, title: newTitle });
    }
  };

  const handleClearAllThreads = () => {
    if (vscodeApi) {
      vscodeApi.postMessage({ command: 'clearAllChatThreads' });
    }
  };

  const handleExportThread = (threadId: string) => {
    if (vscodeApi) {
      vscodeApi.postMessage({ command: 'exportChatThread', threadId });
    }
  };

  // Auto-scroll is now handled by Smart Scroll inside ChatScreen

  // Auto-refresh quota when agent finishes generating
  useEffect(() => {
    if (!isAgentThinking && vscodeApi) {
      vscodeApi.postMessage({ command: 'fetchQuota' });
    }
  }, [isAgentThinking]);

  // Listen to messages from VS Code Extension Backend
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const message = event.data;
      switch (message.type) {
        case 'workspaceInfo':
          if (message.workspaceRoot) {
            setWorkspaceRoot(message.workspaceRoot);
          }
          break;
        case 'imageAttachedFromDisk':
          if (message.dataUrl) {
            setAttachedImages(prev => {
              if (prev.length >= 3) return prev;
              return [...prev, message.dataUrl];
            });
            if (vscodeApi) {
              vscodeApi.postMessage({ command: 'log', text: `Attached dropped image: ${message.filename}`, logType: 'info' });
            }
          }
          break;
        case 'settingsState': {
          const currentSelected = selectedModelRef.current;
          if (message.localLlmModelName !== undefined) {
            setActiveLocalModel(message.localLlmModelName || '');
          }
          if (message.activeDiffusionModel !== undefined) {
            setActiveDiffusionModel(message.activeDiffusionModel || '');
          }
          if (message.activeDiffusionResolution !== undefined) {
            setActiveDiffusionResolution(message.activeDiffusionResolution || '');
          }
          if (message.activeDiffusionModality !== undefined) {
            setActiveDiffusionModality(message.activeDiffusionModality || '');
          } else if (message.activeDiffusionModel === '') {
            setActiveDiffusionModality('');
          }

          if (message.model) {
            setSelectedModel(message.model);
          } else if (currentSelected?.startsWith('diffusion:')) {
            if (message.activeDiffusionModel) {
              setSelectedModel(`diffusion:${message.activeDiffusionModel}`);
            } else if (message.localLlmModelName) {
              setSelectedModel(`local:${message.localLlmModelName}`);
            } else {
              setSelectedModel('');
            }
          } else if (currentSelected?.startsWith('local:')) {
            if (message.localLlmModelName) {
              setSelectedModel(`local:${message.localLlmModelName}`);
            } else if (message.activeDiffusionModel) {
              setSelectedModel(`diffusion:${message.activeDiffusionModel}`);
            } else {
              setSelectedModel('');
            }
          } else {
            if (message.activeDiffusionModel && !message.localLlmModelName) {
              setSelectedModel(`diffusion:${message.activeDiffusionModel}`);
            } else if (message.localLlmModelName) {
              setSelectedModel(`local:${message.localLlmModelName}`);
            }
          }
          if (message.availableLocalModels && Array.isArray(message.availableLocalModels)) {
            setAvailableLocalModels(message.availableLocalModels);
          }
          if (message.ctx_size) {
            setMaxContextTokens(message.ctx_size);
          }
          if ('activeReasoningCapabilities' in message) {
            setActiveReasoningCapabilities(message.activeReasoningCapabilities || null);
          }
          if (message.modelPreferences && typeof message.modelPreferences === 'object') {
            setModelPreferences(message.modelPreferences);
          }
          if (Array.isArray(message.discoveredSkills)) {
            setDiscoveredSkills(message.discoveredSkills);
          }
          if (message.taskChecklist && Array.isArray(message.taskChecklist.tasks)) {
            setTaskChecklist({
              tasks: message.taskChecklist.tasks,
              taskFilePath: message.taskChecklist.taskFilePath || '.exovon/task.md',
            });
          } else if (message.taskChecklist === null) {
            setTaskChecklist(null);
          }
          if (typeof message.taskCompletionSounds === 'boolean') {
            taskCompletionSoundsRef.current = message.taskCompletionSounds;
          }
          if (typeof message.verboseThinkingLogs === 'boolean') {
            document.documentElement.dataset.astrolabeVerboseThinking = message.verboseThinkingLogs ? 'on' : 'off';
          }
          applyAstrolabeUiPreferences({
            chatTheme: message.chatTheme,
            codeBlockFontSize: message.codeBlockFontSize,
            microAnimations: message.microAnimations,
          });
          break;
        }

        case 'skillsUpdated':
          if (Array.isArray(message.discoveredSkills)) {
            setDiscoveredSkills(message.discoveredSkills);
          }
          if (message.taskChecklist && Array.isArray(message.taskChecklist.tasks)) {
            setTaskChecklist({
              tasks: message.taskChecklist.tasks,
              taskFilePath: message.taskChecklist.taskFilePath || '.exovon/task.md',
            });
          } else if (message.taskChecklist === null) {
            setTaskChecklist(null);
          }
          if (message.createdSkillId) {
            setSelectedSkills(prev => (
              prev.includes(message.createdSkillId) || prev.length >= 5
                ? prev
                : [...prev, message.createdSkillId]
            ));
          }
          break;

        case 'modelPreferencesUpdated':
          if (message.modelPreferences && typeof message.modelPreferences === 'object') {
            setModelPreferences(message.modelPreferences);
          }
          break;
          break;

        case 'contextFilesPicked':
          if (Array.isArray(message.files) && message.files.length > 0) {
            setSelectedContextFiles(prev => {
              const next = [...prev];
              for (const f of message.files) {
                const filePath = String(f.path || f.name || '').trim();
                const fileName = String(f.name || filePath.split(/[\\/]/).pop() || filePath).trim();
                if (!filePath || next.some(existing => existing.path === filePath)) continue;
                if (next.length >= 5) break;
                next.push({ name: fileName, path: filePath, type: 'file' });
              }
              return next;
            });
          }
          break;

        case 'imageGeneratingStart':
          setIsAgentThinking(true);
          setMessages(prev => {
            const copy = [...prev];
            const targetIdx = message.messageId ? copy.findIndex(m => m.id === message.messageId) : copy.length - 1;
            if (targetIdx !== -1) {
              const prevMsg = copy[targetIdx] as ExtendedMessage;
              const isVideoStart = message.mediaType === 'video'
                || prevMsg.generatingMediaType === 'video'
                || activeDiffusionModalityRef.current === 'video';
              copy[targetIdx] = {
                ...copy[targetIdx],
                isGeneratingImage: true,
                generatedImagePrompt: message.prompt,
                generatingModelName: message.modelName || prevMsg.generatingModelName,
                generatingMediaType: isVideoStart ? 'video' : 'image',
                diffusionStage: isVideoStart ? 'Loading video pipeline...' : 'Loading diffusion pipeline...',
                diffusionStep: 0,
                diffusionTotalSteps: 0,
                diffusionPercent: 5,
                startTime: Date.now()
              } as ExtendedMessage;
            }
            return copy;
          });
          break;

        case 'imageGeneratingComplete':
          setIsAgentThinking(false);
          setMessages(prev => {
            const copy = [...prev];
            const targetIdx = message.messageId ? copy.findIndex(m => m.id === message.messageId) : copy.length - 1;
            if (targetIdx !== -1) {
              const prevMsg = copy[targetIdx] as ExtendedMessage;
              const isVideoResult = message.mediaType === 'video'
                || String(message.mimeType || '').startsWith('video/')
                || prevMsg.generatingMediaType === 'video';
              const resolvedMediaUrl = message.mediaUrl
                || message.videoUrl
                || (!isVideoResult && message.b64_json ? `data:${message.mimeType || 'image/png'};base64,${message.b64_json}` : undefined);
              copy[targetIdx] = {
                ...copy[targetIdx],
                isGeneratingImage: false,
                endTime: Date.now(),
                text: '',
                generatedImageB64: isVideoResult ? undefined : message.b64_json,
                generatedMediaType: isVideoResult ? 'video' : 'image',
                generatedMediaUrl: resolvedMediaUrl,
                generatedMediaMime: message.mimeType,
                savedPath: message.savedPath
              } as ExtendedMessage;
            }
            return copy;
          });
          break;

        case 'imageGeneratingFailed':
          setIsAgentThinking(false);
          setMessages(prev => {
            const copy = [...prev];
            const targetIdx = message.messageId ? copy.findIndex(m => m.id === message.messageId) : copy.length - 1;
            if (targetIdx !== -1) {
              const prevMsg = copy[targetIdx] as ExtendedMessage;
              const isVideoFail = prevMsg.generatingMediaType === 'video' || activeDiffusionModalityRef.current === 'video';
              copy[targetIdx] = {
                ...copy[targetIdx],
                isGeneratingImage: false,
                endTime: Date.now(),
                text: `${isVideoFail ? 'Video' : 'Image'} generation failed: ${message.error || 'Visual Engine error'}`
              };
            }
            return copy;
          });
          break;

        case 'modelLoaded':
          if (message.modelId) {
            const baseName = message.modelId.split(/[\\/]/).pop() || message.modelId;
            const loadedModality = String(message.modality || '').toLowerCase();
            if (loadedModality === 'video' || loadedModality === 'image') {
              setActiveLocalModel('');
              setActiveDiffusionModel(baseName);
              setActiveDiffusionModality(loadedModality);
              setSelectedModel(`diffusion:${baseName}`);
            } else {
              setActiveDiffusionModel('');
              setActiveDiffusionModality('');
              setActiveLocalModel(baseName);
              setSelectedModel(`local:${baseName}`);
            }
          }
          if (message.ctx_size) {
            setMaxContextTokens(message.ctx_size);
          }
          if ('activeReasoningCapabilities' in message) {
            setActiveReasoningCapabilities(message.activeReasoningCapabilities || null);
          }
          break;

        case 'modelUnloaded':
          setActiveLocalModel('');
          setActiveDiffusionModel('');
          setActiveDiffusionModality('');
          setActiveDiffusionResolution('');
          setSelectedModel('');
          break;

        case 'quotaInfo':
          setQuotaInfo(message.data);
          break;

        case 'authStateChanged':
          if (message.loggedIn) {
             vscodeApi?.postMessage({ command: 'fetchQuota' });
          }
          break;
          
        case 'governorStatus':
          setGovernorStatus(message.status);
          break;
          
        case 'cortexGraphUpdate':
          setCortexElements(message.elements);
          break;
          
        case 'agentFocusNodes':
          setAgentFocusNodes(message.nodeIds);
          break;
          
        case 'activeEditorChanged':
          break;
          
        case 'agentLog':
          setIsPreempting(false);
          if (message.text.includes('🛑')) {
             setIsAgentThinking(false);
             setStopClicks(0);
          }
          if (!message.messageId) break;
          setMessages(prev => {
            const copy = [...prev];
            const targetIdx = copy.findIndex(m => m.id === message.messageId);
            if (targetIdx !== -1) {
              const lastMsg = copy[targetIdx];
              const timeline = [...(lastMsg.timeline || [])];
              
              let logTitle = message.text;
              // strip emojis and take first 25 chars
              logTitle = logTitle.replace(/^[^\w]+/g, '').substring(0, 25).trim();
              if (!logTitle) logTitle = 'System Log';
              
              const isInternalVerboseLog = 
                message.text.includes('Connected directly') ||
                message.text.includes('connected directly') ||
                message.text.includes('checkpoint safety') ||
                message.text.includes('Response delivered') ||
                message.text.includes('permanent project memory') ||
                message.text.includes('Failed to update project memory') ||
                message.text.includes('Extracting permanent') ||
                message.text.includes('Task completed successfully') ||
                message.text.includes('Initializing isolated') ||
                message.text.includes('Copy-on-Write Shadow') ||
                message.text.includes('Starting Exovon AI Agent') ||
                message.text.includes('AI reasoning step') ||
                message.text.includes('Auto-Retrigger');

              // Only real errors, warnings, or explicit user milestones belong in the task progress stepper
              if (!isInternalVerboseLog && (message.logType === 'error' || message.logType === 'warning' || message.text.includes('Plan approved') || message.text.includes('Plan submitted'))) {
                const isPlanLog = message.text.includes('Plan approved') || message.text.includes('Plan submitted');
                timeline.push({
                  id: 'log-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9),
                  type: 'log',
                  status: message.logType === 'error' ? 'failed' : 'success',
                  iconKind: isPlanLog ? 'plan' : 'log',
                  title: logTitle,
                  content: message.text
                });
              }

              copy[targetIdx] = {
                ...lastMsg,
                logs: [...(lastMsg.logs || []), { text: message.text, logType: message.logType }],
                timeline
              };
            }
            return copy;
          });
          break;
        case 'diffusionProgress':
          setMessages(prev => {
            const copy = [...prev];
            const targetIdx = message.messageId ? copy.findIndex(m => m.id === message.messageId) : copy.length - 1;
            if (targetIdx !== -1) {
              copy[targetIdx] = {
                ...copy[targetIdx],
                diffusionStage: message.stage || copy[targetIdx].diffusionStage,
                diffusionStep: message.step ?? copy[targetIdx].diffusionStep,
                diffusionTotalSteps: message.totalSteps ?? copy[targetIdx].diffusionTotalSteps,
                diffusionPercent: message.percent ?? copy[targetIdx].diffusionPercent,
              };
            }
            return copy;
          });
          break;

        case 'agentPromptProgress':
          if (message.promptTokens) {
            setCurrentContextTokens(message.promptTokens);
          }
          setLiveTelemetry(prev => ({
            ...(prev ?? { phase: 'prefilling', updatedAt: Date.now() }),
            phase: 'prefilling',
            ...(typeof message.promptTokens === 'number' ? { promptTokens: message.promptTokens } : {}),
            ...(typeof message.promptProcessed === 'number' ? { promptProcessed: message.promptProcessed } : {}),
            updatedAt: Date.now(),
          }));
          if (!message.messageId) break;
          setMessages(prev => {
            const copy = [...prev];
            const targetIdx = copy.findIndex(m => m.id === message.messageId);
            if (targetIdx !== -1) {
              copy[targetIdx] = {
                ...copy[targetIdx],
                promptTokens: message.promptTokens,
                promptProcessed: message.promptProcessed
              };
            }
            return copy;
          });
          break;

        case 'agentTelemetry':
          if (message.telemetry) {
            setLiveTelemetry(message.telemetry);
          }
          break;

        case 'agentMetrics': {
          const nextActiveCtx = Math.max(
            Number(message.metrics?.total_tokens || 0),
            Number(message.metrics?.prompt_tokens || 0),
          );
          if (nextActiveCtx > 0) {
            setCurrentContextTokens(prev => Math.max(prev, nextActiveCtx));
          }
          if (!message.messageId) break;
          setMessages(prev => {
            const copy = [...prev];
            const targetIdx = copy.findIndex(m => m.id === message.messageId);
            if (targetIdx !== -1) {
              const currentMetrics = copy[targetIdx].metrics || {};
              const merged = {
                ...currentMetrics,
                ...message.metrics
              };
              if (!merged.total_tokens && merged.prompt_tokens && merged.completion_tokens) {
                merged.total_tokens = merged.prompt_tokens + merged.completion_tokens;
              }
              copy[targetIdx] = {
                ...copy[targetIdx],
                metrics: merged,
                promptTokens: merged.prompt_tokens || copy[targetIdx].promptTokens
              };
            }
            return copy;
          });
          break;
        }

        case 'contextCompactingStart': {
          setIsCompactingContext(true);
          const compactionId = message.compactionId || generateMessageId('ctx-compact');
          setMessages(prev => {
            if (prev.some(m => m.id === compactionId)) return prev;
            const startMsg: Message = {
              id: compactionId,
              sender: 'agent',
              text: '',
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              timeline: [
                { id: `${compactionId}-think`, type: 'think', status: 'running', title: 'Think', content: '' },
                { id: `${compactionId}-tool`, type: 'tool', toolName: 'compactContext', iconKind: 'compact', status: 'running', title: 'Compacting context…', output: '' },
              ],
            };
            return [...prev, startMsg];
          });
          break;
        }

        case 'contextCompactionProgress': {
          const chunkText = typeof message.text === 'string' ? message.text : '';
          if (!chunkText) break;
          setMessages(prev => {
            const copy = [...prev];
            let targetIdx = message.compactionId
              ? copy.findIndex(m => m.id === message.compactionId)
              : -1;
            if (targetIdx === -1) {
              for (let i = copy.length - 1; i >= 0; i--) {
                if (copy[i].timeline?.some(e => e.toolName === 'compactContext' && e.status === 'running')) {
                  targetIdx = i;
                  break;
                }
              }
            }
            if (targetIdx === -1) return prev;
            const targetMsg = copy[targetIdx];
            const timeline = [...(targetMsg.timeline || [])];
            const thinkIdx = timeline.findIndex(e => e.type === 'think');
            const toolIdx = timeline.findIndex(e => e.toolName === 'compactContext');

            if (message.kind === 'reasoning') {
              if (thinkIdx !== -1) {
                timeline[thinkIdx] = {
                  ...timeline[thinkIdx],
                  status: 'running',
                  content: (timeline[thinkIdx].content || '') + chunkText,
                };
              } else {
                timeline.unshift({
                  id: `${targetMsg.id}-think`,
                  type: 'think',
                  status: 'running',
                  title: 'Think',
                  content: chunkText,
                });
              }
            } else if (message.kind === 'output') {
              if (thinkIdx !== -1) {
                if (String(timeline[thinkIdx].content || '').trim()) {
                  timeline[thinkIdx] = { ...timeline[thinkIdx], status: 'success' };
                } else {
                  timeline.splice(thinkIdx, 1);
                }
              }
              const nextToolIdx = timeline.findIndex(e => e.toolName === 'compactContext');
              if (nextToolIdx !== -1) {
                timeline[nextToolIdx] = {
                  ...timeline[nextToolIdx],
                  status: 'running',
                  output: (timeline[nextToolIdx].output || '') + chunkText,
                };
              } else if (toolIdx === -1) {
                timeline.push({
                  id: `${targetMsg.id}-tool`,
                  type: 'tool',
                  toolName: 'compactContext',
                  iconKind: 'compact',
                  status: 'running',
                  title: 'Compacting context…',
                  output: chunkText,
                });
              }
            }
            copy[targetIdx] = { ...targetMsg, timeline };
            return copy;
          });
          break;
        }

        case 'contextCompactionFailed': {
          setIsCompactingContext(false);
          setMessages(prev => {
            const copy = [...prev];
            let targetIdx = message.compactionId
              ? copy.findIndex(m => m.id === message.compactionId)
              : -1;
            if (targetIdx === -1) {
              for (let i = copy.length - 1; i >= 0; i--) {
                if (copy[i].timeline?.some(e => e.toolName === 'compactContext' && e.status === 'running')) {
                  targetIdx = i;
                  break;
                }
              }
            }
            if (targetIdx === -1) return prev;
            const targetMsg = copy[targetIdx];
            const timeline = [...(targetMsg.timeline || [])];
            const thinkIdx = timeline.findIndex(e => e.type === 'think');
            if (thinkIdx !== -1) {
              const mergedThought = String(timeline[thinkIdx].content || message.reasoningSummary || '').trim();
              if (mergedThought) {
                timeline[thinkIdx] = { ...timeline[thinkIdx], content: mergedThought, status: 'success' };
              } else {
                timeline.splice(thinkIdx, 1);
              }
            } else if (message.reasoningSummary?.trim()) {
              timeline.unshift({
                id: `${targetMsg.id}-think`,
                type: 'think',
                status: 'success',
                title: 'Think',
                content: message.reasoningSummary.trim(),
              });
            }
            const toolIdx = timeline.findIndex(e => e.toolName === 'compactContext');
            const errText = message.error || 'Failed to compact context.';
            if (toolIdx !== -1) {
              timeline[toolIdx] = { ...timeline[toolIdx], status: 'failed', title: 'Compacted context', output: errText };
            } else {
              timeline.push({
                id: `${targetMsg.id}-tool`,
                type: 'tool',
                toolName: 'compactContext',
                iconKind: 'compact',
                status: 'failed',
                title: 'Compacted context',
                output: errText,
              });
            }
            copy[targetIdx] = { ...targetMsg, timeline, endTime: Date.now() };
            return copy;
          });
          break;
        }

        case 'contextCleared':
          setIsCompactingContext(false);
          setCurrentContextTokens(0);
          lastSavedStateRef.current = {};
          setMessages(prev => {
            const hasTail = prev.some(m => m.id !== 'welcome') && prev[prev.length - 1]?.contextMarkerType !== 'cleared';
            if (!hasTail) {
              return prev;
            }
            const clearMsg: Message = {
              id: generateMessageId('ctx-clear'),
              sender: 'agent',
              text: 'Context cleared — next message starts with clean KV memory.',
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              contextMarkerType: 'cleared',
              endTime: Date.now(),
              isHistory: true,
            };
            return [...prev, clearMsg];
          });
          break;

        case 'contextPruned':
          setIsCompactingContext(false);
          lastSavedStateRef.current = {};
          if (message.estimatedTokens !== undefined) {
            setCurrentContextTokens(message.estimatedTokens);
          }
          if (message.compactedSummary) {
            const before = typeof message.beforeTokens === 'number' ? message.beforeTokens : 0;
            const after = typeof message.afterTokens === 'number' ? message.afterTokens : 0;
            const saved = Math.max(0, before - after);
            const targetDisplay = before && after
              ? `~${before.toLocaleString()} → ~${after.toLocaleString()} tokens${saved > 0 ? ` (-${saved.toLocaleString()})` : ''}`
              : undefined;
            setMessages(prev => {
              const copy = [...prev];
              let targetIdx = message.compactionId
                ? copy.findIndex(m => m.id === message.compactionId)
                : -1;
              if (targetIdx === -1) {
                for (let i = copy.length - 1; i >= 0; i--) {
                  if (copy[i].timeline?.some(e => e.toolName === 'compactContext' && e.status === 'running')) {
                    targetIdx = i;
                    break;
                  }
                }
              }
              const baseId = message.compactionId || generateMessageId('ctx-compact');
              const existingTimeline = targetIdx !== -1 ? [...(copy[targetIdx].timeline || [])] : [];
              const thinkIdx = existingTimeline.findIndex(e => e.type === 'think');
              if (thinkIdx !== -1) {
                const thought = String(existingTimeline[thinkIdx].content || message.reasoningSummary || '').trim();
                if (thought) {
                  existingTimeline[thinkIdx] = { ...existingTimeline[thinkIdx], content: thought, status: 'success' };
                } else {
                  existingTimeline.splice(thinkIdx, 1);
                }
              } else if (message.reasoningSummary?.trim()) {
                existingTimeline.unshift({
                  id: `${baseId}-think`,
                  type: 'think',
                  status: 'success',
                  title: 'Think',
                  content: message.reasoningSummary.trim(),
                });
              }
              const toolIdx = existingTimeline.findIndex(e => e.toolName === 'compactContext');
              const finalToolStep = {
                id: toolIdx !== -1 ? existingTimeline[toolIdx].id : `${baseId}-tool`,
                type: 'tool' as const,
                toolName: 'compactContext',
                iconKind: 'compact' as const,
                status: 'success' as const,
                title: 'Compacted context',
                targetDisplay,
                output: message.compactedSummary,
              };
              if (toolIdx !== -1) {
                existingTimeline[toolIdx] = finalToolStep;
              } else {
                existingTimeline.push(finalToolStep);
              }
              const compactMsg: Message = {
                ...(targetIdx !== -1 ? copy[targetIdx] : {
                  id: baseId,
                  sender: 'agent' as const,
                  timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                }),
                text: message.compactedSummary,
                contextMarkerType: 'compacted',
                beforeTokens: message.beforeTokens,
                afterTokens: message.afterTokens,
                timeline: existingTimeline,
                endTime: Date.now(),
                isHistory: false,
              };
              if (targetIdx !== -1) {
                copy[targetIdx] = compactMsg;
                return copy;
              }
              return [...copy, compactMsg];
            });
          }
          break;

        case 'agentContextCompacted': {
          if (typeof message.afterTokens === 'number') {
            setCurrentContextTokens(message.afterTokens);
          }
          const beforeT = typeof message.beforeTokens === 'number' ? message.beforeTokens : 0;
          const afterT = typeof message.afterTokens === 'number' ? message.afterTokens : 0;
          const savedT = typeof message.savedTokens === 'number' ? message.savedTokens : Math.max(0, beforeT - afterT);
          setMessages(prev => {
            const copy = [...prev];
            const targetIdx = message.messageId
              ? copy.findIndex(m => m.id === message.messageId)
              : copy.map(m => m.sender).lastIndexOf('agent');
            if (targetIdx !== -1) {
              const targetMsg = copy[targetIdx];
              const timeline = [...(targetMsg.timeline || [])];
              const compactStepId = `auto-compact-${targetMsg.id}`;
              const existingIdx = timeline.findIndex(e => e.id === compactStepId);
              const existingSaved = targetMsg.autoCompaction?.savedTokens || 0;
              const compactStep = {
                id: compactStepId,
                type: 'tool' as const,
                toolName: 'compactContext',
                status: 'success' as const,
                iconKind: 'compact' as const,
                title: 'Compacted context',
                targetDisplay: `~${beforeT.toLocaleString()} → ~${afterT.toLocaleString()} tokens${savedT > 0 ? ` (-${savedT.toLocaleString()})` : ''}`,
                output: message.text || `Agent auto-compacted older context (~${beforeT.toLocaleString()} → ~${afterT.toLocaleString()} tokens).`,
              };
              if (existingIdx !== -1) {
                timeline[existingIdx] = compactStep;
              } else {
                timeline.push(compactStep);
              }
              copy[targetIdx] = {
                ...targetMsg,
                autoCompaction: {
                  beforeTokens: Math.max(beforeT, targetMsg.autoCompaction?.beforeTokens || 0),
                  afterTokens: afterT,
                  savedTokens: existingSaved + savedT,
                },
                timeline,
              };
            }
            return copy;
          });
          break;
        }

        case 'agentReasoning':
          if (!message.messageId) break;
          setMessages(prev => {
            const copy = [...prev];
            const targetIdx = copy.findIndex(m => m.id === message.messageId);
            if (targetIdx !== -1) {
              const lastMsg = copy[targetIdx];
              const chunkText = String(message.text || '');
              const timeline = [...(lastMsg.timeline || [])];
              let lastEvent = timeline[timeline.length - 1];
              const hasOpenThink = Boolean(lastEvent && lastEvent.type === 'think' && lastEvent.status === 'running');

              if (!hasOpenThink && !chunkText.trim()) {
                return prev;
              }

              const rawStream = (lastMsg.rawStream || '') + chunkText;
              if (!hasOpenThink) {
                lastEvent = {
                  id: 'think-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9),
                  type: 'think',
                  status: 'running',
                  title: 'Think',
                  content: ''
                };
                timeline.push(lastEvent);
              } else {
                lastEvent = { ...lastEvent };
                timeline[timeline.length - 1] = lastEvent;
              }
              lastEvent.content += chunkText;

              copy[targetIdx] = {
                ...lastMsg,
                rawStream,
                timeline,
                endTime: undefined,
              };
            }
            return copy;
          });
          break;

        case 'agentAnswerChunk':
          setIsPreempting(false);
          if (!message.messageId || !message.text) break;
          setMessages(prev => {
            const copy = [...prev];
            const targetIdx = copy.findIndex(m => m.id === message.messageId);
            if (targetIdx !== -1) {
              const lastMsg = copy[targetIdx];
              const chunk = String(message.text);
              const timeline = [...(lastMsg.timeline || [])];
              for (let i = timeline.length - 1; i >= 0; i--) {
                if (timeline[i].type === 'think' && timeline[i].status === 'running') {
                  if (!String(timeline[i].content || '').trim()) {
                    timeline.splice(i, 1);
                  } else {
                    timeline[i] = { ...timeline[i], status: 'success' };
                  }
                }
              }

              const lastItem = timeline[timeline.length - 1];
              let nextFlatText = lastMsg.text || '';
              if (lastItem && lastItem.type === 'text' && lastItem.status === 'running') {
                const updatedContent = stripLeakedThoughtMarkup((lastItem.content || '') + chunk, false);
                timeline[timeline.length - 1] = {
                  ...lastItem,
                  content: updatedContent,
                };
                nextFlatText = stripLeakedThoughtMarkup(nextFlatText + chunk, false);
              } else if (chunk.trim().length > 0) {
                const cleanChunk = stripLeakedThoughtMarkup(chunk, false);
                if (cleanChunk.trim().length > 0) {
                  timeline.push({
                    id: 'text-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9),
                    type: 'text',
                    status: 'running',
                    content: cleanChunk,
                  });
                  const needsGap =
                    nextFlatText.length > 0 &&
                    !/\s$/.test(nextFlatText) &&
                    !/^\s/.test(cleanChunk);
                  nextFlatText = nextFlatText + (needsGap ? '\n\n' : '') + cleanChunk;
                }
              }

              copy[targetIdx] = {
                ...lastMsg,
                text: nextFlatText,
                timeline,
                endTime: undefined,
              };
            }
            return copy;
          });
          break;

        case 'agentFinalAnswer':
          setIsPreempting(false);
          if (!message.messageId) break;
          setMessages(prev => {
            const copy = [...prev];
            const targetIdx = copy.findIndex(m => m.id === message.messageId);
            if (targetIdx !== -1) {
              const lastMsg = copy[targetIdx];
              
              const finalText = message.text || '';
              
              // Clean up <thought>, <think>, channel, and malformed thought tags from the final text
              const cleanedText = stripLeakedThoughtMarkup(finalText, true);

              const timeline = [...(lastMsg.timeline || [])];
              
              // Remove the last think block ONLY if empty or overlapping with final answer
              if (timeline.length > 0 && timeline[timeline.length - 1].type === 'think') {
                const lastThinkTrimmed = String(timeline[timeline.length - 1].content || '').trim();
                if (!lastThinkTrimmed || (cleanedText && (lastThinkTrimmed === cleanedText || lastThinkTrimmed.includes(cleanedText)))) {
                  timeline.pop();
                } else if (timeline[timeline.length - 1].status === 'running') {
                  timeline[timeline.length - 1] = { ...timeline[timeline.length - 1], status: 'success' };
                }
              }

              // Finalize or append chronological text segment in timeline
              const lastItem = timeline[timeline.length - 1];
              const hasExistingText = timeline.some(e => e.type === 'text' && String(e.content || '').trim().length > 0);
              const isGenericFallback = /^I have completed the (requested|operations)/i.test(cleanedText);

              if (lastItem && lastItem.type === 'text' && lastItem.status === 'running') {
                const resolved = cleanedText && !isGenericFallback ? cleanedText : (lastItem.content || cleanedText);
                if (!String(resolved || '').trim()) {
                  timeline.pop();
                } else {
                  timeline[timeline.length - 1] = { ...lastItem, status: 'success', content: resolved };
                }
              } else if (cleanedText && !(hasExistingText && isGenericFallback)) {
                const lastTextEntry = [...timeline].reverse().find(e => e.type === 'text');
                if (!lastTextEntry || String(lastTextEntry.content || '').trim() !== cleanedText) {
                  timeline.push({
                    id: 'text-final-' + Date.now() + '-' + Math.random().toString(36).substr(2, 6),
                    type: 'text',
                    status: 'success',
                    content: cleanedText,
                  });
                }
              }

              const textSegments = timeline
                .filter(e => e.type === 'text' && String(e.content || '').trim().length > 0)
                .map(e => String(e.content || '').trim());
              const finalJoinedText = textSegments.length > 0 ? textSegments.join('\n\n') : cleanedText;

              copy[targetIdx] = {
                ...lastMsg,
                isGeneratingImage: false,
                text: finalJoinedText,
                timeline,
                ...(message.generatedMediaUrl ? {
                  generatedMediaUrl: message.generatedMediaUrl,
                  generatedMediaType: message.generatedMediaType,
                  generatedMediaMime: message.generatedMediaMime,
                  savedPath: message.savedPath,
                } : {}),
              } as ExtendedMessage;
            }
            return copy;
          });
          break;
          
        case 'agentTaskList':
          if (Array.isArray(message.tasks)) {
            setTaskChecklist(
              message.tasks.length > 0
                ? { tasks: message.tasks, taskFilePath: message.taskFilePath || '.exovon/task.md' }
                : null,
            );
          }
          break;

        case 'agentPlanUpdate':
          setIsPreempting(false);
          if (!message.messageId) break;
          setMessages(prev => {
            const copy = [...prev];
            const targetIdx = copy.findIndex(m => m.id === message.messageId);
            if (targetIdx !== -1) {
              const lastMsg = copy[targetIdx];
              copy[targetIdx] = {
                ...lastMsg,
                planSteps: message.planSteps
              };
            }
            return copy;
          });
          break;
        case 'agentUsage':
          if (!message.messageId) break;
          setMessages(prev => {
            const copy = [...prev];
            const targetIdx = copy.findIndex(m => m.id === message.messageId);
            if (targetIdx !== -1) {
              const currentMetrics = copy[targetIdx].metrics || {};
              copy[targetIdx] = {
                ...copy[targetIdx],
                metrics: {
                  ...currentMetrics,
                  total_tokens: message.totalTokens || currentMetrics.total_tokens
                }
              };
            }
            return copy;
          });
          break;
        case 'agentPreemptingQueue':
          setIsPreempting(true);
          break;
        case 'agentChat':
          setIsPreempting(false);
          setMessages(prev => [
            ...prev,
            {
              id: 'chat-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9),
              sender: 'agent',
              text: '',
              reasoning: message.text,
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            }
          ]);
          break;

        case 'agentMidTurnDispatched': {
          const dispatchedIds = new Set<string>(Array.isArray(message.ids) ? message.ids : []);
          if (dispatchedIds.size > 0) {
            const nextQueue = queuedMessagesRef.current.filter((item) => !dispatchedIds.has(item.id));
            queuedMessagesRef.current = nextQueue;
            setQueuedMessages(nextQueue);
          }
          const dispatchedItems: Array<{
            id: string;
            prompt: string;
            images?: string[];
            contextFiles?: string[];
            skills?: string[];
          }> = Array.isArray(message.items) ? message.items : [];
          const nextMsgId = typeof message.nextMessageId === 'string' && message.nextMessageId
            ? message.nextMessageId
            : generateMessageId('agent');
          const prevMsgId = typeof message.previousMessageId === 'string' ? message.previousMessageId : '';

          setMessages((prev) => {
            const copy = [...prev];
            if (prevMsgId) {
              const prevIdx = copy.findIndex((m) => m.id === prevMsgId);
              if (prevIdx !== -1 && !copy[prevIdx].endTime) {
                copy[prevIdx] = { ...copy[prevIdx], endTime: Date.now() };
              }
            }
            const nowLabel = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            for (const item of dispatchedItems) {
              copy.push({
                id: item.id || generateMessageId('user'),
                sender: 'user',
                text: item.prompt,
                images: item.images,
                contextFiles: item.contextFiles && item.contextFiles.length > 0 ? item.contextFiles : undefined,
                skills: item.skills && item.skills.length > 0 ? item.skills : undefined,
                timestamp: nowLabel,
              });
            }
            copy.push({
              id: nextMsgId,
              sender: 'agent',
              text: '',
              timestamp: nowLabel,
              startTime: Date.now(),
            } as ExtendedMessage);
            return copy;
          });
          setTimeout(() => {
            if (activeThreadIdRef.current) {
              flushSaveMessages(activeThreadIdRef.current, messagesRef.current);
            }
          }, 40);
          break;
        }

        case 'agentCancelled':
          activeRunWasCancelledRef.current = true;
          setIsAgentThinking(false);
          setStopClicks(0);
          setMessages(prev => {
            const copy = [...prev];
            for (let i = copy.length - 1; i >= 0; i--) {
              if (copy[i].sender === 'agent') {
                const msgCopy = {
                  ...copy[i],
                  isCancelled: true,
                  isGeneratingImage: false,
                  text: copy[i].text || (copy[i].isGeneratingImage ? 'Generation stopped by user.' : ''),
                  endTime: Date.now()
                };
                if (msgCopy.toolCalls) {
                  msgCopy.toolCalls = msgCopy.toolCalls.map(t => {
                    if (t.status === 'running') return { ...t, status: 'stopped' };
                    return t;
                  });
                }
                if (msgCopy.planSteps) {
                  msgCopy.planSteps = msgCopy.planSteps.map(p => {
                    if (p.status === 'running') return { ...p, status: 'stopped' };
                    return p;
                  });
                }
                if (msgCopy.timeline) {
                  msgCopy.timeline = msgCopy.timeline.map(e => {
                    if (e.status === 'running') {
                      return { ...e, status: 'stopped', ...(e.isPreparing ? { isPreparing: false } : {}) };
                    }
                    return e;
                  });
                }
                copy[i] = msgCopy;
                break;
              }
            }
            return cleanupResolvedOrPendingUserQuestions(copy);
          });
          setTimeout(() => {
            if (activeThreadIdRef.current) {
              flushSaveMessages(activeThreadIdRef.current, messagesRef.current);
            }
          }, 40);
          break;

        case 'agentComplete': {
          setLiveTelemetry(prev => prev ? { ...prev, phase: 'idle', updatedAt: Date.now() } : prev);
          const skipQueuedAutoSend = activeRunWasCancelledRef.current || Boolean(message.cancelled);
          if (!skipQueuedAutoSend && taskCompletionSoundsRef.current) {
            playCompletionChime();
          }
          activeRunWasCancelledRef.current = false;
          setIsAgentThinking(false);
          setStopClicks(0);
          setMessages(prev => {
            const copy = [...prev];
            const lastAgentIdx = copy.map(m => m.sender).lastIndexOf('agent');
            // Sweep ALL messages to force any stuck 'running' states to clean final states
            for (let i = 0; i < copy.length; i++) {
              if (copy[i].sender === 'agent') {
                let msgUpdated = false;
                const msgCopy = { ...copy[i] };
                const wasCancelled = Boolean(msgCopy.isCancelled);
                if (msgCopy.toolCalls) {
                  msgCopy.toolCalls = msgCopy.toolCalls.map(t => {
                    if (t.status === 'running') {
                      msgUpdated = true;
                      return { ...t, status: wasCancelled ? 'stopped' : 'failed' };
                    }
                    return t;
                  });
                }
                if (msgCopy.planSteps) {
                  msgCopy.planSteps = msgCopy.planSteps.map(p => {
                    if (p.status === 'running') {
                      msgUpdated = true;
                      return { ...p, status: wasCancelled ? 'stopped' : 'success' };
                    }
                    return p;
                  });
                }
                if (msgCopy.timeline) {
                  msgCopy.timeline = msgCopy.timeline.map(e => {
                    if (e.status === 'running') {
                      msgUpdated = true;
                      return {
                        ...e,
                        status: wasCancelled ? 'stopped' : (e.type === 'think' || e.type === 'text' ? 'success' : 'failed'),
                        ...(e.isPreparing ? { isPreparing: false } : {}),
                      };
                    }
                    return e;
                  });
                }
                if ((i === lastAgentIdx || (message.messageId && msgCopy.id === message.messageId)) && !msgCopy.endTime) {
                  msgCopy.endTime = Date.now();
                  msgUpdated = true;
                }
                if (msgUpdated) copy[i] = msgCopy;
              }
            }
            return cleanupResolvedOrPendingUserQuestions(copy);
          });
          if (!skipQueuedAutoSend && queuedMessagesRef.current.length > 0) {
            const [nextQueued, ...remainingQueue] = queuedMessagesRef.current;
            queuedMessagesRef.current = remainingQueue;
            setQueuedMessages(remainingQueue);
            setTimeout(() => {
              if (activeThreadIdRef.current) {
                flushSaveMessages(activeThreadIdRef.current, messagesRef.current);
              }
              dispatchPromptTurn(nextQueued, remainingQueue);
            }, 20);
          } else {
            setTimeout(() => {
              if (activeThreadIdRef.current) {
                flushSaveMessages(activeThreadIdRef.current, messagesRef.current);
              }
            }, 40);
          }
          break;
        }

        case 'agentSpeculativeDiffs':
          if (message.diffs) {
            setSpeculativeDiffs(message.diffs);
          }
          break;

        case 'agentTurnDiff':
          if (message.turnDiff) {
            setMessages(prev => {
              const copy = [...prev];
              let targetIdx = message.messageId
                ? copy.findIndex(m => m.id === message.messageId)
                : -1;
              if (targetIdx === -1) {
                targetIdx = copy.map(m => m.sender).lastIndexOf('agent');
              }
              if (targetIdx !== -1 && copy[targetIdx]?.sender === 'agent') {
                copy[targetIdx] = { ...copy[targetIdx], turnDiff: message.turnDiff };
              }
              return copy;
            });
          }
          break;

        case 'speculativeDiffResolved':
          if (message.filePath) {
            setSpeculativeDiffs(prev => prev.filter(diff => diff.path !== message.filePath));
          }
          break;

        case 'agentPlanReview':
          // C4: Plan-Before-Execute — show plan review card in chat
          setMessages(prev => [
            ...prev,
            {
              id: generateMessageId('plan-review'),
              sender: 'agent',
              text: '',
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              isPlanReview: true
            }
          ]);
          break;

        case 'agentPlanResolved':
          setMessages(prev => 
            prev.map(msg => 
              msg.isPlanReview 
                ? { 
                    ...msg, 
                    isPlanReview: false, 
                    text: message.approved ? 'Plan approved and executed.' : 'Implementation Plan was rejected.'
                  } 
                : msg
            )
          );
          break;

        case 'agentToolPreparing':
          setIsPreempting(false);
          setIsAgentThinking(true);
          if (!message.messageId || !message.streamToolKey) break;
          setMessages(prev => {
            const copy = [...prev];
            const targetIdx = copy.findIndex(m => m.id === message.messageId);
            if (targetIdx !== -1) {
              const lastMsg = copy[targetIdx];
              const timeline = [...(lastMsg.timeline || [])];

              const lastEvent = timeline[timeline.length - 1];
              if (lastEvent && (lastEvent.type === 'think' || lastEvent.type === 'text') && lastEvent.status === 'running') {
                if (!String(lastEvent.content || '').trim()) {
                  timeline.pop();
                } else {
                  timeline[timeline.length - 1] = { ...lastEvent, status: 'success' };
                }
              }

              const prepId = `prep-${message.streamToolKey}`;
              const stepMeta = resolveToolStepMeta({
                type: 'tool',
                toolName: message.toolName || '',
                content: message.partialTarget ? JSON.stringify({ path: message.partialTarget }) : '',
              });
              const existingIdx = timeline.findIndex(e => e.id === prepId);
              const prepTargetDisplay = stepMeta.isCommand
                ? ''
                : (message.partialTarget || stepMeta.targetDisplay);
              if (existingIdx !== -1) {
                const existing = timeline[existingIdx];
                timeline[existingIdx] = {
                  ...existing,
                  toolName: message.toolName || existing.toolName,
                  iconKind: stepMeta.iconKind,
                  actionVerb: stepMeta.actionVerb,
                  targetDisplay: stepMeta.isCommand ? '' : (message.partialTarget || existing.targetDisplay || stepMeta.targetDisplay),
                  bytesStreamed: typeof message.bytesStreamed === 'number' ? message.bytesStreamed : existing.bytesStreamed,
                };
              } else {
                timeline.push({
                  id: prepId,
                  type: 'tool',
                  status: 'running',
                  isPreparing: true,
                  title: `${stepMeta.actionVerb} ${prepTargetDisplay || ''}`.trim(),
                  iconKind: stepMeta.iconKind,
                  actionVerb: stepMeta.actionVerb,
                  targetDisplay: prepTargetDisplay,
                  bytesStreamed: typeof message.bytesStreamed === 'number' ? message.bytesStreamed : 0,
                  toolName: message.toolName,
                });
              }

              copy[targetIdx] = { ...lastMsg, timeline, endTime: undefined };
            }
            return copy;
          });
          break;

        case 'agentToolStart':
          setIsPreempting(false);
          setIsAgentThinking(true);
          if (!message.messageId) break;
          setMessages(prev => {
            const copy = [...prev];
            const targetIdx = copy.findIndex(m => m.id === message.messageId);
            if (targetIdx !== -1) {
              const lastMsg = copy[targetIdx];
              const existingTools = lastMsg.toolCalls || [];
              const newTool: ToolCall = {
                id: message.toolId,
                name: message.toolName,
                args: message.toolArgs,
                status: 'running'
              };
              
              const timeline = [...(lastMsg.timeline || [])];
              
              // If there was a running think or text block, seal it before pushing the tool call
              const lastEvent = timeline[timeline.length - 1];
              if (lastEvent && (lastEvent.type === 'think' || lastEvent.type === 'text') && lastEvent.status === 'running') {
                if (!String(lastEvent.content || '').trim()) {
                  timeline.pop();
                } else {
                  timeline[timeline.length - 1] = { ...lastEvent, status: 'success' };
                }
              }
              
              const stepMeta = resolveToolStepMeta({
                type: 'tool',
                toolName: message.toolName,
                content: message.toolArgs
              });
              const toolTitle = `${stepMeta.actionVerb} ${stepMeta.targetDisplay}`.trim();

              const runningPrepIndices = timeline
                .map((e, i) => (e.isPreparing && e.status === 'running' ? i : -1))
                .filter(i => i !== -1);
              let prepIdx = runningPrepIndices.find(i => {
                const prepTool = timeline[i].toolName;
                if (prepTool && prepTool === message.toolName) return true;
                return resolveToolStepMeta({ type: 'tool', toolName: prepTool }).canonicalToolName === stepMeta.canonicalToolName;
              });
              if (prepIdx === undefined && runningPrepIndices.length === 1) {
                prepIdx = runningPrepIndices[0];
              }

              const nextToolEvent = {
                id: message.toolId,
                type: 'tool' as const,
                status: 'running' as const,
                isPreparing: false,
                title: toolTitle,
                iconKind: stepMeta.iconKind,
                actionVerb: stepMeta.actionVerb,
                targetDisplay: stepMeta.targetDisplay,
                lineInfo: stepMeta.lineInfo,
                filePath: stepMeta.filePath,
                content: message.toolArgs,
                toolName: message.toolName,
                bytesStreamed: undefined,
              };

              if (prepIdx !== undefined) {
                timeline[prepIdx] = nextToolEvent;
              } else {
                timeline.push(nextToolEvent);
              }

              copy[targetIdx] = {
                ...lastMsg,
                toolCalls: [...existingTools, newTool],
                timeline,
                endTime: undefined,
              };
            }
            return copy;
          });
          break;

        case 'agentToolComplete':
          if (!message.messageId) break;
          setMessages(prev => {
            const copy = [...prev];
            const targetIdx = copy.findIndex(m => m.id === message.messageId);
            if (targetIdx !== -1) {
              const lastMsg = copy[targetIdx];
              if (lastMsg.toolCalls) {
                const updatedTools = lastMsg.toolCalls.map(t => 
                  t.id === message.toolId ? { ...t, status: message.toolStatus as 'running' | 'success' | 'failed' } : t
                );
                
                const timeline = [...(lastMsg.timeline || [])];
                const toolIdx = timeline.findIndex(e => e.id === message.toolId);
                if (toolIdx !== -1) {
                  let detectedLineInfo = timeline[toolIdx].lineInfo;
                  if (!detectedLineInfo && message.toolOutput) {
                    const rangeMatch = message.toolOutput.match(/Showing lines (\d+) to (\d+)/i);
                    const lineMatch = message.toolOutput.match(/\((\d+)\s*lines total\)/i);
                    if (rangeMatch) {
                      detectedLineInfo = `${rangeMatch[1]}-${rangeMatch[2]}`;
                    } else if (lineMatch) {
                      detectedLineInfo = `1-${lineMatch[1]}`;
                    }
                  }

                  timeline[toolIdx] = {
                    ...timeline[toolIdx],
                    status: message.toolStatus as 'running' | 'success' | 'failed',
                    lineInfo: detectedLineInfo || timeline[toolIdx].lineInfo,
                    output: message.toolOutput || timeline[toolIdx].output
                  };
                }

                copy[targetIdx] = {
                  ...lastMsg,
                  toolCalls: updatedTools,
                  timeline
                };
              }
            }
            return copy;
          });
          break;

        case 'checkpointCreated':
          if (message.checkpoint) {
            setMessages(prev => {
              const copy = [...prev];
              const targetIdx = message.messageId ? copy.findIndex(m => m.id === message.messageId) : copy.length - 1;
              if (targetIdx !== -1) {
                copy[targetIdx] = {
                  ...copy[targetIdx],
                  checkpointId: message.checkpoint.id,
                  checkpoint: message.checkpoint
                };
              }
              return copy;
            });
          }
          break;

        case 'checkpointRollbackComplete':
          if (message.checkpoint) {
            setMessages(prev => {
              const targetIdx = prev.findIndex(m => m.checkpointId === message.checkpoint.id);
              if (targetIdx !== -1) {
                return prev.slice(0, targetIdx + 1);
              }
              return prev;
            });
          }
          break;

        case 'commandApprovalRequested':
          setMessages(prev => [
            ...prev,
            {
              id: message.id,
              sender: 'agent',
              text: `Host terminal command requires your review and explicit approval:`,
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              isCommandApproval: true,
              approvalId: message.id,
              commandToApprove: message.command
            }
          ]);
          break;

        case 'fileApprovalRequested':
          setMessages(prev => [
            ...prev,
            {
              id: message.id,
              sender: 'agent',
              text: `Workspace file action requires your review and explicit approval:`,
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              isFileApproval: true,
              approvalId: message.id,
              fileChangeType: message.changeType,
              filePathToApprove: message.filePath,
              fileDetailsToApprove: message.details
            }
          ]);
          break;

        case 'userQuestionRequested':
          if (message.prompt && message.questionId) {
            setMessages(prev => {
              const cleaned = cleanupResolvedOrPendingUserQuestions(
                prev.filter(m => !(m.isUserQuestion && m.userQuestionPrompt?.questionId === message.questionId))
              );
              return [
                ...cleaned,
                {
                  id: message.questionId,
                  sender: 'agent',
                  text: '',
                  timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                  isUserQuestion: true,
                  parentMessageId: typeof message.messageId === 'string' ? message.messageId : undefined,
                  userQuestionPrompt: message.prompt,
                  userQuestionStatus: 'pending',
                },
              ];
            });
          }
          break;

        case 'userQuestionResolved':
          if (message.questionId) {
            setMessages(prev =>
              resolveUserQuestionInMessages(prev, {
                questionId: String(message.questionId),
                cancelled: Boolean(message.cancelled),
                answers: Array.isArray(message.answers) ? message.answers : [],
                parentMessageId: typeof message.messageId === 'string' ? message.messageId : undefined,
              })
            );
          }
          break;

        case 'chatThreadsLoaded':
          if (message.threads) {
            setChatThreads(message.threads);
          }
          if (message.workspaceRoot) {
            setWorkspaceRoot(message.workspaceRoot);
          }
          break;
        case 'newThreadCreated':
          clearMidTurnQueueState();
          setIsLoadingThread(false);
          setCurrentContextTokens(0);
          if (message.threadId) {
            setActiveThreadId(message.threadId);
            activeThreadIdRef.current = message.threadId;
            lastSavedStateRef.current = {};
            setMessages([{
              id: 'welcome',
              sender: 'agent',
              text: 'I am Astrolabe, your autonomous AI assistant. I can help you research topics, answer questions, analyze documentation, and build or modify your code. How can I assist you today?',
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              isHistory: true
            }]);
          }
          break;
        case 'chatHistoryLoaded':
          clearMidTurnQueueState();
          setIsLoadingThread(false);
          if (message.threadId) {
            setActiveThreadId(message.threadId);
            activeThreadIdRef.current = message.threadId;
          }
          lastSavedStateRef.current = {};
          if (message.messages && message.messages.length > 0) {
            const restoredMessages = message.messages.map((m: unknown) => ({ ...(m as object), isHistory: true })) as Message[];
            message.messages.forEach((m: any) => {
              if (m && m.id) {
                lastSavedStateRef.current[m.id] = JSON.stringify(m);
              }
            });
            setMessages(restoredMessages);
            setCurrentContextTokens(computeThreadTokenStats(restoredMessages).activeContextTokens);
          } else {
             setCurrentContextTokens(0);
             setMessages([{
              id: 'welcome',
              sender: 'agent',
              text: 'I am Astrolabe, your autonomous AI assistant. I can help you research topics, answer questions, analyze documentation, and build or modify your code. How can I assist you today?',
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              isHistory: true
            }]);
          }
          break;
        case 'focusInput': {
          setActiveTab('agent');
          const chatInputFocus = document.querySelector('textarea') as HTMLTextAreaElement;
          if (chatInputFocus) {
            chatInputFocus.focus();
          }
          break;
        }
        case 'appendInput': {
          setActiveTab('agent');
          setInputValue(prev => prev + (prev.endsWith(' ') || prev === '' ? '' : ' ') + message.text);
          const chatInputAppend = document.querySelector('textarea') as HTMLTextAreaElement;
          if (chatInputAppend) {
            chatInputAppend.focus();
          }
          break;
        }
        case 'inspectorElementSelected': {
          setActiveTab('agent');
          setInputValue(prev => prev + (prev.endsWith(' ') || prev === '' ? '' : '\n\n') + message.context + ' ');
          const chatInputInspector = document.querySelector('textarea') as HTMLTextAreaElement;
          if (chatInputInspector) {
            chatInputInspector.focus();
          }
          break;
        }
        case 'inspectorStateChanged': {
          setInspectorActive(message.isActive);
          break;
        }
        case 'appendInputAndSubmit': {
          setActiveTab('agent');
          setInputValue(''); // Clear input since we're submitting it
          if (vscodeApi) {
            vscodeApi.postMessage({
              command: 'agentChat',
              text: message.text,
              useContext: true
            });
          }
          break;
        }
        case 'openCssEditor': {
          // Scaffold for CSS Editor panel
          setActiveTab('agent'); // We'll add this tab if needed, or just show a modal
          // For now, let's just append it to chat as a command
          const prompt = `Please open the CSS editor or update the CSS for the following element: \n${message.elementData?.outerHTML}`;
          setInputValue(prompt);
          document.querySelector('textarea')?.focus();
          break;
        }
        case 'cancelAgentShortcut':
          if (vscodeApi) {
             vscodeApi.postMessage({ command: 'cancelAgent' });
          }
          break;
        case 'openHistory':
          setIsThreadsSidebarOpen(true);
          break;
        case 'toggleTelemetryTray':
          setIsTelemetryTrayOpen(prev => !prev);
          break;
        case 'toggleAutoMode':
          // Auto mode toggle event from native sidebar
          if (vscodeApi) {
            // Note: Since webview no longer tracks this state, we need the backend to flip its own state
            vscodeApi.postMessage({ command: 'toggleAutonomousModeNative' });
          }
          break;
      }
    };

    window.addEventListener('message', handleMessage);
    
    if (vscodeApi) {
      vscodeApi.postMessage({ command: 'getWorkspaceInfo' });
      vscodeApi.postMessage({ command: 'getSettingsState' });
      vscodeApi.postMessage({ command: 'getChatThreads' });
      // Start in a fresh new chat session for this workspace on launch
      vscodeApi.postMessage({ command: 'createNewThread' });
    }

    return () => window.removeEventListener('message', handleMessage);
  }, []);

  // Action: Developer responds to Host Command Approval
  const handleApproveCommand = (id: string, approved: boolean) => {
    setMessages(prev => prev.filter(msg => msg.id !== id));

    if (vscodeApi) {
      vscodeApi.postMessage({
        command: 'respondToCommandApproval',
        id,
        approved
      });
      // Also delete it from backend history so it doesn't reappear as a ghost on reload
      vscodeApi.postMessage({
        command: 'deleteChatMessage',
        threadId: activeThreadId,
        messageId: id
      });
    }
  };

  // Action: Developer responds to Workspace File Modification Approval
  const handleApproveFile = (id: string, approved: boolean) => {
    setMessages(prev => prev.filter(msg => msg.id !== id));

    if (vscodeApi) {
      vscodeApi.postMessage({
        command: 'respondToFileApproval',
        id,
        approved
      });
      // Also delete it from backend history so it doesn't reappear as a ghost on reload
      vscodeApi.postMessage({
        command: 'deleteChatMessage',
        threadId: activeThreadId,
        messageId: id
      });
    }
  };

  // Action: Ask active LLM to compact conversation context into essential working memory
  const handleCompactContext = () => {
    if (!vscodeApi || isAgentThinking || isCompactingContext) return;
    const { hasCompactableContent } = buildEffectiveHistory(messagesRef.current);
    if (!hasCompactableContent) return;

    const effectiveModel = selectedModel || (activeDiffusionModel && !activeLocalModel ? `diffusion:${activeDiffusionModel}` : (activeLocalModel ? `local:${activeLocalModel}` : ''));
    const compactionId = generateMessageId('ctx-compact');
    setIsCompactingContext(true);
    vscodeApi.postMessage({
      command: 'compactContext',
      compactionId,
      threadId: activeThreadIdRef.current,
      model: effectiveModel || undefined,
      maxContextTokens,
      currentContextTokens,
      messages: messagesRef.current
        .filter((m) => m.id !== 'welcome')
        .map((m) => ({
          id: m.id,
          sender: m.sender,
          text: m.text,
          contextFiles: m.contextFiles,
          contextMarkerType: m.contextMarkerType,
          timeline: m.timeline?.slice(-8),
        })),
    });
  };

  // Action: Clear active LLM context boundary while keeping chat readable on screen
  const handleClearContext = () => {
    if (!vscodeApi) return;
    const lastMsg = messagesRef.current[messagesRef.current.length - 1];
    vscodeApi.postMessage({
      command: 'clearKvCache',
      threadId: activeThreadIdRef.current,
      anchorMessageId: lastMsg?.id,
    });
  };

  const dispatchPromptTurn = (
    payload: {
      promptText: string;
      images: string[];
      contextFiles: ContextFileItem[];
      skills: string[];
    },
    remainingMidTurnQueue: QueuedPromptItem[] = []
  ) => {
    activeRunWasCancelledRef.current = false;

    // Ensure active thread ID exists synchronously so no messages are dropped
    let currentThreadId = activeThreadIdRef.current || activeThreadId;
    if (!currentThreadId) {
      currentThreadId = `thread-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setActiveThreadId(currentThreadId);
      activeThreadIdRef.current = currentThreadId;
    }

    const userMsgId = generateMessageId('user');
    const agentId = generateMessageId('agent');

    const imagesToSubmit = [...payload.images];
    const filesToSubmit = [...payload.contextFiles];
    const skillsToSubmit = Array.from(new Set([...payload.skills]));
    const { previousMessages: effectiveHistory } = buildEffectiveHistory(messagesRef.current);

    const userMsg: Message = {
      id: userMsgId,
      sender: 'user',
      text: payload.promptText,
      images: imagesToSubmit,
      contextFiles: filesToSubmit.length > 0 ? filesToSubmit.map(f => f.name) : undefined,
      skills: skillsToSubmit.length > 0 ? skillsToSubmit : undefined,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };

    // Use flushSync to guarantee state and DOM are fully committed before triggering backend.
    flushSync(() => {
      setInputValue('');
      setAttachedImages([]);
      setSelectedContextFiles([]);
      setSelectedSkills([]);
      setIsAgentThinking(true);

      const effectiveModel = selectedModel || (activeDiffusionModel && !activeLocalModel ? `diffusion:${activeDiffusionModel}` : (activeLocalModel ? `local:${activeLocalModel}` : ''));
      const visualMeta = resolveVisualModelMeta(effectiveModel, availableLocalModels, activeDiffusionModality);
      const isDiff = visualMeta.isVisual;
      const agentPlaceholderMsg: ExtendedMessage = {
        id: agentId,
        sender: 'agent',
        text: '',
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        startTime: Date.now(),
        isGeneratingImage: isDiff,
        generatedImagePrompt: isDiff ? payload.promptText : undefined,
        generatingModelName: isDiff ? (effectiveModel || activeDiffusionModel || activeLocalModel) : undefined,
        generatingMediaType: isDiff ? (visualMeta.isVideo ? 'video' : 'image') : undefined
      };

      setMessages(prev => [...prev, userMsg, agentPlaceholderMsg]);
    });

    flushSaveMessages(currentThreadId, [...messagesRef.current]);

    if (vscodeApi) {
      const effectiveModel = selectedModel || (activeDiffusionModel && !activeLocalModel ? `diffusion:${activeDiffusionModel}` : (activeLocalModel ? `local:${activeLocalModel}` : ''));
      const visualMeta = resolveVisualModelMeta(effectiveModel, availableLocalModels, activeDiffusionModality);
      const isDiff = visualMeta.isVisual;
      vscodeApi.postMessage({
        command: 'initiateAgent',
        mode: 'architect',
        model: effectiveModel || undefined,
        isDiffusion: isDiff,
        modality: isDiff ? visualMeta.modality : undefined,
        resolution: isDiff ? (activeDiffusionResolution || undefined) : undefined,
        prompt: payload.promptText,
        contextFiles: filesToSubmit.map(f => f.path || f.name),
        skills: skillsToSubmit,
        planLevel,
        images: imagesToSubmit,
        reasoningMode,
        reasoningEffort,
        messageId: agentId,
        threadId: currentThreadId,
        messages: effectiveHistory
      });

      for (const queued of remainingMidTurnQueue) {
        vscodeApi.postMessage({
          command: 'enqueueMidTurnMessage',
          item: {
            id: queued.id,
            prompt: queued.promptText,
            images: queued.images,
            contextFiles: queued.contextFiles.map(f => f.path || f.name),
            skills: queued.skills,
          },
        });
      }
    }
  };

  // Action: User submits prompt in Chat (or queues mid-turn when agent is busy)
  const handleSendMessage = (textToSend?: string) => {
    const rawPrompt = textToSend || inputValue;
    const trimmedRaw = rawPrompt.trim();
    if (trimmedRaw === '/compact' && !isAgentThinking) {
      setInputValue('');
      handleCompactContext();
      return;
    }
    if (trimmedRaw === '/clear' && !isAgentThinking) {
      setInputValue('');
      handleClearContext();
      return;
    }
    if (!trimmedRaw && attachedImages.length === 0 && selectedContextFiles.length === 0 && selectedSkills.length === 0) return;
    const promptText =
      trimmedRaw ||
      (selectedSkills.length > 0
        ? `Apply active skill${selectedSkills.length > 1 ? 's' : ''}: ${selectedSkills.map(s => `/${s}`).join(', ')}.`
        : selectedContextFiles.length > 0
          ? 'Inspect and analyze the attached context file(s).'
          : '');

    const imagesToSubmit = [...attachedImages];
    const filesToSubmit = [...selectedContextFiles];
    const skillsToSubmit = Array.from(new Set([...selectedSkills]));

    if (isAgentThinking) {
      const queuedItem: QueuedPromptItem = {
        id: generateMessageId('queued'),
        promptText,
        images: imagesToSubmit,
        contextFiles: filesToSubmit,
        skills: skillsToSubmit,
        createdAt: Date.now(),
      };
      const nextQueue = [...queuedMessagesRef.current, queuedItem];
      queuedMessagesRef.current = nextQueue;
      setQueuedMessages(nextQueue);
      setInputValue('');
      setAttachedImages([]);
      setSelectedContextFiles([]);
      setSelectedSkills([]);
      vscodeApi?.postMessage({
        command: 'enqueueMidTurnMessage',
        item: {
          id: queuedItem.id,
          prompt: queuedItem.promptText,
          images: queuedItem.images,
          contextFiles: queuedItem.contextFiles.map(f => f.path || f.name),
          skills: queuedItem.skills,
        },
      });
      return;
    }

    dispatchPromptTurn({
      promptText,
      images: imagesToSubmit,
      contextFiles: filesToSubmit,
      skills: skillsToSubmit,
    });
  };

  // Global capture for clipboard shortcuts (Ctrl+C, Ctrl+V, Ctrl+X, Ctrl+A) to guarantee native execution in inputs
  useEffect(() => {
    const handleCaptureKeyDown = (e: KeyboardEvent) => {
      const isCtrl = e.ctrlKey || e.metaKey;
      if (isCtrl && e.key) {
        const k = e.key.toLowerCase();
        if (['c', 'v', 'x', 'a', 'z', 'y'].includes(k)) {
          const target = e.target as HTMLElement;
          const isInput = target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable);
          if (isInput) {
            e.stopPropagation();
            if (k === 'a' && (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement)) {
              target.select();
            }
          }
        }
      }
    };
    window.addEventListener('keydown', handleCaptureKeyDown, true);
    return () => window.removeEventListener('keydown', handleCaptureKeyDown, true);
  }, []);

  return (
    <div className="h-screen overflow-hidden bg-transparent flex flex-col px-1.5 min-[360px]:px-3 py-2 min-[360px]:py-2.5 relative font-sans">

      {/* NATIVE NAVIGATION TABS */}
      <nav role="tablist" aria-label="Main Navigation" className="flex items-center justify-between pb-2 mb-2 border-b border-white/[0.06] text-xs select-none min-w-0">
        <div className="flex-1 flex items-center gap-1 min-w-0 overflow-x-auto no-scrollbar">
          {(
            [
              ['agent', 'Agent'],
              ['cortex', 'Cortex'],
              ['motion', 'Motion'],
              ['hub', 'Hub'],
            ] as const
          ).map(([tabId, label]) => (
            <button
              key={tabId}
              role="tab"
              aria-selected={activeTab === tabId}
              aria-controls={`tabpanel-${tabId}`}
              onClick={() => setActiveTab(tabId)}
              className={`py-1 px-2.5 font-medium transition-colors rounded-md text-center whitespace-nowrap cursor-pointer ${
                activeTab === tabId
                  ? 'text-zinc-100 bg-white/[0.06]'
                  : 'text-zinc-500 hover:text-zinc-300 hover:bg-white/[0.03]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* QUICK ACTION BUTTONS (NEW CHAT & PAST CHATS) */}
        <div className="flex items-center gap-1 ml-2 shrink-0">
          <button
            onClick={() => handleClearChat()}
            className="flex items-center gap-1 px-1.5 py-1 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] text-[11px] font-medium transition-colors shrink-0 cursor-pointer"
            title="Start New Chat"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4"/>
            </svg>
            <span className="hidden min-[400px]:inline">New</span>
          </button>

          <button
            onClick={() => setIsThreadsSidebarOpen(true)}
            className="p-1 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] transition-colors shrink-0 cursor-pointer"
            title="Past Chats & Threads"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </button>
        </div>
      </nav>

      {isTelemetryTrayOpen && (
        <div className="mb-2 shrink-0">
          <LiveTelemetryTray
            telemetry={liveTelemetry}
            open={isTelemetryTrayOpen}
            onClose={() => setIsTelemetryTrayOpen(false)}
          />
        </div>
      )}

      {/* MAIN CONTAINER */}
      <main className="flex-1 overflow-hidden flex flex-col relative" role="tabpanel" id={`tabpanel-${activeTab}`}>
        
        {/* TAB 1: CURSOR-STYLE AGENT */}
        {activeTab === 'agent' && (
          isLoadingThread ? (
            <div className="flex-1 flex items-center justify-center">
              <span className="animate-spin w-5 h-5 border-2 border-t-emerald-500 border-zinc-800 rounded-full"></span>
            </div>
          ) : (
          <ChatScreen
            messages={messages}
            isAgentThinking={isAgentThinking}
            stopClicks={stopClicks}
            inputValue={inputValue}
            setInputValue={setInputValue}
            handleSendMessage={handleSendMessage}
            setStopClicks={setStopClicks}
            handleApproveCommand={handleApproveCommand}
            handleApproveFile={handleApproveFile}
            selectedContextFiles={selectedContextFiles}
            setSelectedContextFiles={setSelectedContextFiles}
            speculativeDiffs={speculativeDiffs}
            setSpeculativeDiffs={setSpeculativeDiffs}
            planLevel={planLevel}
            setPlanLevel={setPlanLevel}
            vscodeApi={vscodeApi}
            chatEndRef={chatEndRef}
            workspaceRoot={workspaceRoot}
            isPreempting={isPreempting}
            isCompactingContext={isCompactingContext}
            onCompactContext={handleCompactContext}
            onClearContext={handleClearContext}
            selectedModel={selectedModel}
            inspectorActive={inspectorActive}
            attachedImages={attachedImages}
            setAttachedImages={setAttachedImages}
            taskChecklist={taskChecklist}
            quotaInfo={quotaInfo}
            activeLocalModel={activeLocalModel}
            activeDiffusionModel={activeDiffusionModel}
            activeDiffusionResolution={activeDiffusionResolution}
            activeDiffusionModality={activeDiffusionModality}
            availableLocalModels={availableLocalModels}
            currentContextTokens={currentContextTokens}
            maxContextTokens={maxContextTokens}
            reasoningCapabilities={reasoningCapabilities}
            reasoningMode={reasoningMode}
            reasoningEffort={reasoningEffort}
            discoveredSkills={discoveredSkills}
            selectedSkills={selectedSkills}
            setSelectedSkills={setSelectedSkills}
            queuedMessages={queuedMessages}
            onEditQueuedMessage={handleEditQueuedMessage}
            onRemoveQueuedMessage={handleRemoveQueuedMessage}
            onClearQueuedMessages={clearMidTurnQueueState}
            onChangeReasoningMode={(nextMode: ReasoningMode) => {
              const clamped = clampReasoningSelection(nextMode, reasoningEffort, reasoningCapabilities);
              setReasoningMode(clamped.mode);
              setReasoningEffort(clamped.effort);
              const effModel = selectedModel || (activeLocalModel ? `local:${activeLocalModel}` : '');
              if (vscodeApi && effModel) {
                vscodeApi.postMessage({
                  command: 'updateModelReasoning',
                  modelId: effModel,
                  reasoningMode: clamped.mode,
                  reasoningEffort: clamped.effort,
                });
              }
            }}
            onChangeReasoningEffort={(nextEffort: ReasoningEffort) => {
              const clamped = clampReasoningSelection(reasoningMode, nextEffort, reasoningCapabilities);
              setReasoningMode(clamped.mode);
              setReasoningEffort(clamped.effort);
              const effModel = selectedModel || (activeLocalModel ? `local:${activeLocalModel}` : '');
              if (vscodeApi && effModel) {
                vscodeApi.postMessage({
                  command: 'updateModelReasoning',
                  modelId: effModel,
                  reasoningMode: clamped.mode,
                  reasoningEffort: clamped.effort,
                });
              }
            }}
            handleModelChange={(model: string) => {

              setSelectedModel(model);
              if (vscodeApi) {
                vscodeApi.postMessage({ command: 'updatePreferredModel', value: model });
              }
            }}
            handlePlanApproval={(approved: boolean) => {
              setMessages(prev => prev.filter(msg => !msg.isPlanReview));
              vscodeApi?.postMessage({ command: 'respondToPlanApproval', approved });
            }}
            onSubmitUserQuestion={(questionId: string, answers: UserQuestionAnswer[]) => {
              setMessages(prev =>
                resolveUserQuestionInMessages(prev, {
                  questionId,
                  cancelled: false,
                  answers,
                })
              );
              vscodeApi?.postMessage({
                command: 'respondToUserQuestion',
                questionId,
                cancelled: false,
                answers,
              });
            }}
            onDismissUserQuestion={(questionId: string) => {
              setMessages(prev =>
                resolveUserQuestionInMessages(prev, {
                  questionId,
                  cancelled: true,
                  answers: [],
                })
              );
              vscodeApi?.postMessage({
                command: 'respondToUserQuestion',
                questionId,
                cancelled: true,
                answers: [],
              });
            }}
          />
          )
        )}

        {/* TAB 2: CORTEX GRAPH */}
        {activeTab === 'cortex' && (
          <div className="flex-1 min-h-0">
            <CortexCanvas elements={cortexElements} agentFocusNodeIds={agentFocusNodes} />
          </div>
        )}

        {/* TAB 4: MOTION STUDIO */}
        {activeTab === 'motion' && (
          <div className="flex-1 min-h-0 overflow-y-auto">
            <MotionStudioPanel />
          </div>
        )}

        {/* TAB 5: HUB (AGENTS MARKETPLACE) */}
        {activeTab === 'hub' && (
          <div className="flex-1 min-h-0 overflow-y-auto">
            <HubScreen 
              onInstallAgent={(agentId) => {
                vscodeApi?.postMessage({ command: 'installAgent', agentId });
              }}
            />
          </div>
        )}

      </main>


      {/* GOVERNOR MODAL */}
      {isGovernorModalOpen && (
        <div className="absolute inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={() => setIsGovernorModalOpen(false)}>
          <div role="dialog" aria-modal="true" aria-labelledby="governor-title" className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 w-full shadow-2xl flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3 border-b border-zinc-800 pb-2">
              <h2 id="governor-title" className="text-xs font-bold font-mono text-zinc-200">System Governor</h2>
              <button aria-label="Close System Governor" onClick={() => setIsGovernorModalOpen(false)} className="text-zinc-500 hover:text-zinc-300">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>
            
            {governorStatus ? (
              <div className="font-mono text-[10px] text-zinc-400 space-y-2">
                <div className="flex justify-between">
                  <span className="text-zinc-500">Architecture:</span>
                  <span className="text-zinc-200">{governorStatus.cpuThreads} Threads</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-500">Memory:</span>
                  <span className="text-zinc-200">{governorStatus.allocatedMb} MB / {governorStatus.totalMemMb} MB</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-500">Vector Engine:</span>
                  <span className="text-zinc-200">{governorStatus.engine}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-500">Code Entities:</span>
                  <span className="text-zinc-200">{governorStatus.nodeCount} Nodes Inferred</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-500">Pruning Rules:</span>
                  <span className="text-zinc-200">{governorStatus.pruningGuardrails}</span>
                </div>
              </div>
            ) : (
              <div className="text-[10px] font-mono text-zinc-500 text-center py-4 animate-pulse">
                Fetching Telemetry...
              </div>
            )}
          </div>
        </div>
      )}

      {/* CHAT HISTORY DRAWER */}
      <ChatHistoryDrawer
        isOpen={isThreadsSidebarOpen}
        onClose={() => setIsThreadsSidebarOpen(false)}
        chatThreads={chatThreads}
        activeThreadId={activeThreadId}
        onSelectThread={handleSelectThread}
        onNewChat={handleClearChat}
        onDeleteThread={handleDeleteThread}
        onRenameThread={handleRenameThread}
        onClearAllThreads={handleClearAllThreads}
        onExportThread={handleExportThread}
      />

    </div>
  );
}
