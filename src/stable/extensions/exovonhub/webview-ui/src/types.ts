import type { ToolIconKind } from './utils/toolStepMetadata';

export interface PlanStep {
  id: string;
  text: string;
  status: 'pending' | 'running' | 'success' | 'failed' | 'stopped';
}

export interface TaskChecklistItem {
  title: string;
  status: 'pending' | 'in_progress' | 'done' | 'failed';
}

export interface TaskChecklistState {
  tasks: TaskChecklistItem[];
  taskFilePath: string;
}

export interface ToolCall {
  id: string;
  name: string;
  args: string;
  status: 'running' | 'success' | 'failed' | 'stopped';
}

export interface TimelineEvent {
  id: string;
  type: 'think' | 'tool' | 'log' | 'text';
  status: 'running' | 'success' | 'failed' | 'pending' | 'stopped';
  title?: string;
  content?: string;
  toolName?: string;
  iconKind?: ToolIconKind;
  output?: string;
  checkpointId?: string;
  actionVerb?: string;
  targetDisplay?: string;
  lineInfo?: string;
  filePath?: string;
  isPreparing?: boolean;
  bytesStreamed?: number;
}

export interface UserQuestionOption {
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface UserQuestionItem {
  id: string;
  question: string;
  multiSelect: boolean;
  allowCustom: boolean;
  options: UserQuestionOption[];
}

export interface UserQuestionPrompt {
  questionId: string;
  title?: string;
  questions: UserQuestionItem[];
}

export interface UserQuestionAnswer {
  id: string;
  question: string;
  selected: string[];
  customText?: string;
}

export interface InferenceMetrics {
  prompt_tokens?: number;
  prompt_time_ms?: number;
  prompt_tps?: number;
  completion_tokens?: number;
  completion_time_ms?: number;
  completion_tps?: number;
  tps?: number;
  total_time_ms?: number;
  total_tokens?: number;
}

export interface Message {
  id: string;
  sender: 'user' | 'agent';
  text: string;
  reasoning?: string; // Legacy
  timestamp: string;
  planSteps?: PlanStep[];
  toolCalls?: ToolCall[]; // Legacy
  rawStream?: string;
  logs?: { text: string; logType?: string }[]; // Legacy
  timeline?: TimelineEvent[]; // New unified timeline
  checkpointId?: string;
  checkpoint?: any;

  isCommandApproval?: boolean;
  isFileApproval?: boolean;
  approvalId?: string;
  commandToApprove?: string;
  fileChangeType?: 'modify' | 'create' | 'delete';
  filePathToApprove?: string;
  fileDetailsToApprove?: string;
  isHistory?: boolean;
  isCancelled?: boolean;
  isPlanReview?: boolean;
  planMarkdown?: string;
  isUserQuestion?: boolean;
  parentMessageId?: string;
  userQuestionPrompt?: UserQuestionPrompt;
  userQuestionStatus?: 'pending' | 'answered' | 'dismissed';
  userQuestionAnswers?: UserQuestionAnswer[];
  startTime?: number;
  endTime?: number;
  images?: string[]; // Array of base64 data URLs
  isGeneratingImage?: boolean;
  generatedImagePrompt?: string;
  generatedImageB64?: string;
  diffusionStage?: string;
  diffusionStep?: number;
  diffusionTotalSteps?: number;
  diffusionPercent?: number;
  promptTokens?: number;
  promptProcessed?: number;
  metrics?: InferenceMetrics;
  contextFiles?: string[];
  skills?: string[];
  contextMarkerType?: 'compacted' | 'cleared';
  beforeTokens?: number;
  afterTokens?: number;
  autoCompaction?: {
    beforeTokens: number;
    afterTokens: number;
    savedTokens: number;
  };
  turnDiff?: TurnDiffSummary;
}

export interface TurnFileDiffEntry {
  relativePath: string;
  baseName: string;
  dirLabel: string;
  status: 'modified' | 'added' | 'deleted';
  addedLines: number;
  deletedLines: number;
  beforePath: string;
  afterPath: string;
}

export interface TurnDiffSummary {
  turnId: string;
  totalFiles: number;
  totalAdded: number;
  totalDeleted: number;
  files: TurnFileDiffEntry[];
}

export interface Deployment {
  id: string;
  subdomain: string;
  url: string;
  status: 'active' | 'building' | 'failed';
  date: string;
  buildTime: string;
}

export interface ChatThread {
  id: string;
  title: string;
  updated_at: number;
  message_count?: number;
  preview?: string;
}

export interface VsCodeApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}
