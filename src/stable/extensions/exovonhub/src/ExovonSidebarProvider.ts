import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { AgentOrchestrator } from './agent/AgentOrchestrator';
import { DiagnosticsWatchdog } from './agent/DiagnosticsWatchdog';
import { FileSystemTools } from './agent/tools/FileSystemTools';
import { AuthService } from './auth/AuthService';
import { PlanReviewProvider } from './agent/PlanReviewProvider';
import { PlanViewerProvider } from './agent/PlanViewerProvider';
import { PlanCommentController } from './agent/PlanCommentController';
import { InspectorProxy } from './agent/InspectorProxy';
import { BrowserDriverService } from './agent/browser/BrowserDriverService';
import { DaemonManager } from './agent/DaemonManager';
import { WorkspacePreparer } from './agent/WorkspacePreparer';
import { DevServerManager } from './agent/DevServerManager';
import { DiffusionChatService, classifyDiffusionModel, inferDiffusionModality } from './agent/DiffusionChatService';
import { compactConversationWithLlm } from './agent/ContextCompactionService';
import { trimModelAndEngineMemory } from './agent/memoryTrimService';
import { openAndHighlightEditorBlock } from './agent/editorBlockHighlight';
import { resolveContextFilesContent } from './agent/ContextFileResolver';
import {
  buildDaemonLoadPayload,
  getModelPreference,
  loadAllModelPreferences,
  saveModelPreference,
  stripModelPrefix
} from './agent/ModelPreferencesStore';
import { RuntimeManagerService } from './agent/RuntimeManagerService';
import { searchAtMentionCandidates } from './agent/workspaceFileSearch';
import { buildLiveDateTimeLine } from './agent/systemDateContext';
import type { UserQuestionPrompt, UserQuestionResponse } from './agent/tools/userQuestionTool';
import {
  buildActivatedSkillsContext,
  discoverSkillsSnapshot,
  scaffoldSkillFile,
} from './agent/skillsRegistry';
import { readActiveTaskChecklist, resolveTaskFilePath } from './agent/tools/taskChecklistTool';

import { IBrainCoordinator } from './types/shared';

interface ToolCall {
  id: string;
  name: string;
  args: string;
  status: 'running' | 'success' | 'failed';
}

export class ExovonSidebarProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'exovonhub.sidebar';
  private static _instance?: ExovonSidebarProvider;
  public static getInstance(): ExovonSidebarProvider | undefined {
    return ExovonSidebarProvider._instance;
  }

  private _view?: vscode.WebviewView;
  private _activeOrchestrator?: AgentOrchestrator;

  public notifyModelPreferencesUpdated(modelPreferences: Record<string, any>) {
    this._view?.webview.postMessage({ type: 'modelPreferencesUpdated', modelPreferences });
  }

  private _pendingApprovals = new Map<string, (approved: boolean) => void>();
  private _pendingQuestionResponses = new Map<string, (response: UserQuestionResponse | null) => void>();
  private _watchdog?: DiagnosticsWatchdog;
  private _isInspectorActive: boolean = false;
  private _inspectorProxy?: InspectorProxy;
  private _currentTargetPort: number | null = null;
  private _statusBarItem: vscode.StatusBarItem;
  private _cachedLocalModelName: string = '';
  private _cachedDiffusionModelName: string = '';
  private _cachedDiffusionResolution: string = '';
  private _cachedDiffusionModality: string = '';
  private _cachedLocalModels: any[] = [];

  private _inferDiffusionModality(modelIdOrName: string, explicitModality?: string, activeDiffusion?: any): 'video' | 'image' {
    return inferDiffusionModality(modelIdOrName, explicitModality, activeDiffusion, this._cachedLocalModels);
  }

  public updateActiveModel(modelName: string | null, ctxSize?: number) {
    const config = vscode.workspace.getConfiguration('exovonhub');
    if (modelName) {
      this._cachedLocalModelName = modelName;
      config.update('localLlmModelName', modelName, vscode.ConfigurationTarget.Global);
      this.postMessage({
        type: 'settingsState',
        localLlmModelName: modelName,
        model: `local:${modelName}`,
        ctx_size: ctxSize || 8192
      });
    } else {
      this._cachedLocalModelName = '';
      config.update('localLlmModelName', '', vscode.ConfigurationTarget.Global);
      this.postMessage({
        type: 'modelUnloaded'
      });
      this.postMessage({
        type: 'settingsState',
        localLlmModelName: '',
        model: ''
      });
    }
  }

  public updateDiffusionModel(modelName: string | null, resolution?: string, modality?: string) {
    if (modelName) {
      this._cachedDiffusionModelName = modelName;
      if (resolution) this._cachedDiffusionResolution = resolution;
      this._cachedDiffusionModality = this._inferDiffusionModality(modelName, modality);
      this.postMessage({
        type: 'settingsState',
        activeDiffusionModel: modelName,
        activeDiffusionResolution: this._cachedDiffusionResolution || resolution,
        activeDiffusionModality: this._cachedDiffusionModality,
        model: `diffusion:${modelName}`
      });
    } else {
      this._cachedDiffusionModelName = '';
      this._cachedDiffusionResolution = '';
      this._cachedDiffusionModality = '';
      this.postMessage({
        type: 'settingsState',
        activeDiffusionModel: '',
        activeDiffusionResolution: '',
        activeDiffusionModality: '',
        model: ''
      });
    }
  }

  constructor(
    private readonly _context: vscode.ExtensionContext,
    private readonly _authService?: AuthService,
    private readonly _brainCoordinator?: IBrainCoordinator,
    private readonly _planReviewProvider?: PlanReviewProvider,
    private readonly _planCommentController?: PlanCommentController
  ) {
    ExovonSidebarProvider._instance = this;
    this._statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this._statusBarItem.command = 'exovonhub.changeInspectorPort';
    this._statusBarItem.tooltip = 'Change Astrolabe Inspector Port';
    this._context.subscriptions.push(this._statusBarItem);

    this._watchdog = new DiagnosticsWatchdog((msg) => {
      if (msg.type === 'watchdogError') {
        this.postMessage({ type: 'agentLog', text: msg.text, logType: msg.logType });
        
        if (this._activeOrchestrator && !this._activeOrchestrator.isExecuting) {
          const config = vscode.workspace.getConfiguration('exovonhub');
          const isAutonomous = config.get<boolean>('autonomousMode') || false;
          if (isAutonomous) {
            const fixPrompt = `The compiler/linter returned an error in ${msg.relPath} at line ${msg.lineNum}:\n\n${msg.errorMsg}\n\nCode context:\n\`\`\`typescript\n${msg.brokenCode}\n\`\`\`\n\nPlease fix this error.`;
            this.postMessage({ type: 'appendInput', text: fixPrompt });
            // We will add retrigger to AgentOrchestrator next
            if ((this._activeOrchestrator as any).retrigger) {
              (this._activeOrchestrator as any).retrigger(fixPrompt);
            }
          }
        }
      } else {
        this.postMessage(msg);
      }
    });
    
    if (this._authService) {
      this._authService.onDidChangeAuthState(async (token) => {
        if (token) {
           const { ApiService } = await import('./agent/ApiService.js');
           const profile = await ApiService.getUserProfile(token);
           this.postMessage({ 
             type: 'workspaceInfo', 
             isLoggedIn: true, 
             tokenQuota: profile.remaining,
             modelRates: profile.modelRates,
             profilePic: profile.profilePic,
             membershipType: profile.membershipType,
             displayName: profile.displayName,
             email: profile.email
           });
        } else {
           this.postMessage({ type: 'workspaceInfo', isLoggedIn: false, tokenQuota: '...' });
        }
        this.postMessage({ type: 'authStateChanged', loggedIn: !!token });
        this.broadcastStateToSettings();
      });
    }
  }

  public postMessage(message: any) {
    if (this._view) {
      this._view.webview.postMessage(message);
    }
  }

  public async resetInspectorPort() {
    if (!this._inspectorProxy) return;
    
    const action = await vscode.window.showQuickPick(
      ['Change Target Port', 'Stop Inspector Server'],
      { placeHolder: `Inspector is running on port ${this._currentTargetPort}` }
    );

    if (action === 'Stop Inspector Server') {
      this._inspectorProxy.stop();
      DevServerManager.killServer();
      this._currentTargetPort = null;
      this._statusBarItem.hide();
      vscode.window.showInformationMessage('Astrolabe Inspector stopped.');
    } else if (action === 'Change Target Port') {
      this._inspectorProxy.stop();
      DevServerManager.killServer();
      this._currentTargetPort = null;
      this._statusBarItem.hide();
      
      this._handleToggleInspector();
    }
  }

  private async _handleToggleInspector() {
    if (!this._inspectorProxy) {
      this._inspectorProxy = new InspectorProxy((elementData) => {
        if (elementData.type === 'liveEdit') {
          const prompt = `I just visually edited the text on the page from "${elementData.oldText}" to "${elementData.newText}" at DOM path: ${elementData.domPath}. Please find this text in the codebase and apply the change.`;
          this.postMessage({ type: 'appendInputAndSubmit', text: prompt });
          vscode.window.showInformationMessage('Live Edit sent to Agent!');
        } else if (elementData.type === 'openCssEditor') {
          this.postMessage({ type: 'openCssEditor', elementData });
        } else if (elementData.type === 'openInEditor') {
          const filePath = elementData.file;
          const line = Math.max(0, parseInt(elementData.line || '1') - 1);
          const col = Math.max(0, parseInt(elementData.column || '1') - 1);
          vscode.workspace.openTextDocument(filePath).then(doc => {
            vscode.window.showTextDocument(doc, {
              selection: new vscode.Range(line, col, line, col)
            });
          });
        } else {
          // sendToAgent or legacy
          const compStr = elementData.component ? `, component="${elementData.component}"` : '';
          const htmlSnippet = `<${elementData.tagName}${elementData.id ? ` id="${elementData.id}"` : ''}${elementData.className ? ` class="${elementData.className}"` : ''}>${elementData.text ? elementData.text.substring(0, 30).trim() + (elementData.text.length > 30 ? '...' : '') : ''}</${elementData.tagName}>`;
          const formattedContext = `@selected_ui_element(path="${elementData.domPath}", html='${htmlSnippet}'${compStr})`;
          this.postMessage({ type: 'inspectorElementSelected', context: formattedContext });
          vscode.window.showInformationMessage('UI Element selected!');
        }
      });
    }

    let targetPortStr: string | undefined;

    // If we already know the target port from a previous click, just reuse it!
    if (this._currentTargetPort) {
        targetPortStr = this._currentTargetPort.toString();
    } else {
        const wsFolders = vscode.workspace.workspaceFolders;
        if (wsFolders && wsFolders.length > 0) {
            const wsPath = wsFolders[0].uri.fsPath;
            await WorkspacePreparer.prepareWorkspace(wsPath);
            const port = await DevServerManager.startServer(wsPath);
            if (port) {
                targetPortStr = port.toString();
            }
        }
        
        if (!targetPortStr) {
           targetPortStr = await vscode.window.showInputBox({
             prompt: 'Failed to start dev server. Enter your port manually:',
             placeHolder: '3000'
           });
        }
    }

    if (targetPortStr && !isNaN(parseInt(targetPortStr))) {
      const targetPort = parseInt(targetPortStr);
      this._currentTargetPort = targetPort; // Remember it!
      
      // Update Status Bar
      this._statusBarItem.text = `$(search) Astrolabe: ${targetPort}`;
      this._statusBarItem.show();

      try {
        const proxyPort = await this._inspectorProxy!.start(targetPort);
        vscode.commands.executeCommand('simpleBrowser.show', `http://127.0.0.1:${proxyPort}`);
      } catch (e: any) {
        this._currentTargetPort = null; // reset if it failed
        this._statusBarItem.hide();
        vscode.window.showErrorMessage(`Failed to start inspector proxy: ${e.message}`);
      }
    }
  }

  public async broadcastStateToSettings() {
    let isLoggedIn = false;
    let tokenQuota: string | number = '...';
    let profilePic: string | undefined = undefined;
    let membershipType: string | undefined = undefined;
    let displayName: string | undefined = undefined;
    
    let email: string | undefined = undefined;
    let modelRates: any[] | undefined = undefined;
    let usedPercentage: number | undefined = undefined;
    let dailyLimit: number | undefined = undefined;
    let tokensUsed: number | undefined = undefined;
    let resetsIn: string | undefined = undefined;
    
    if (this._authService) {
       const token = this._authService.getToken();
       isLoggedIn = !!token;
       if (isLoggedIn) {
          const { ApiService } = await import('./agent/ApiService.js');
          const profile = await ApiService.getUserProfile(token);
          tokenQuota = profile.remaining;
          profilePic = profile.profilePic || '';
          membershipType = profile.membershipType || 'Free';
          displayName = profile.displayName || profile.email || 'Astrolabe User';
          email = profile.email;
          modelRates = profile.modelRates;
          usedPercentage = profile.usedPercentage;
          dailyLimit = profile.dailyLimit;
          tokensUsed = profile.tokensUsed;
          resetsIn = profile.resetsIn;
       }
    }
    
    // We send this to the SettingsProvider's panel
    const { SettingsProvider } = await import('./SettingsProvider.js');
    if (SettingsProvider.currentPanel) {
      SettingsProvider.currentPanel.postMessage({
        type: 'workspaceInfo',
        isLoggedIn,
        tokenQuota,
        profilePic,
        membershipType,
        displayName,
        email,
        modelRates,
        usedPercentage,
        dailyLimit,
        tokensUsed,
        resetsIn
      });
    }
  }

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ) {
    this._view = webviewView;

    // Live bidirectional sync when the user edits .exovon/task.md or root task.md
    const taskSaveWatcher = vscode.workspace.onDidSaveTextDocument((doc) => {
      const normalized = doc.uri.fsPath.replace(/\\/g, '/').toLowerCase();
      if (!normalized.endsWith('/.exovon/task.md') && !normalized.endsWith('/task.md')) return;
      const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
      if (!wsRoot) return;
      const snapshot = readActiveTaskChecklist(wsRoot);
      if (snapshot) {
        webviewView.webview.postMessage({
          type: 'agentTaskList',
          tasks: snapshot.tasks,
          taskFilePath: snapshot.relativePath,
        });
      }
    });
    webviewView.onDidDispose(() => taskSaveWatcher.dispose());

    // Establish webview options
    const workspaceRoots = (vscode.workspace.workspaceFolders || []).map(f => f.uri);
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this._context.extensionUri, vscode.Uri.file(os.tmpdir()), ...workspaceRoots]
    };

    webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);
    vscode.commands.executeCommand('setContext', 'exovonhubSidebarVisible', true);

    // Memory safety: clean up when webview is disposed (sidebar hidden/closed)
    webviewView.onDidDispose(() => {
      vscode.commands.executeCommand('setContext', 'exovonhubSidebarVisible', false);
      this._activeOrchestrator?.cancel();
      this._activeOrchestrator?.dispose();
      this._activeOrchestrator = undefined;
      // Unblock all suspended approval promises after orchestrator/terminal disposal
      for (const [, resolve] of this._pendingApprovals) {
        resolve(false);
      }
      this._pendingApprovals.clear();
      for (const [, resolve] of this._pendingQuestionResponses) {
        resolve(null);
      }
      this._pendingQuestionResponses.clear();
      this._view = undefined;
      
      this._watchdog?.dispose();
      this._editorDisposable?.dispose();
    });

    // Set up message hooks
    webviewView.webview.onDidReceiveMessage(async (data) => {
      switch (data.command) {
        case 'getWorkspaceInfo': {
          const workspaceName = vscode.workspace.workspaceFolders?.[0]?.name || 'isolated-exovon';
          let filesCount = 0;
          try {
            const files = await vscode.workspace.findFiles('**/*', '**/node_modules/**');
            filesCount = files.length;
          } catch (e) { console.error('[Exovon Error]', e); }

          const config = vscode.workspace.getConfiguration('exovonhub');
          const isAutonomous = config.get<boolean>('autonomousMode') || false;
          
          let isLoggedIn = false;
          let tokenQuota: string | number = '...';
          let modelRates: any[] | undefined = undefined;
          let profilePic: string | undefined = undefined;
          let membershipType: string | undefined = undefined;
          let displayName: string | undefined = undefined;
          let email: string | undefined = undefined;
          let usedPercentage: number | undefined = undefined;
          let dailyLimit: number | undefined = undefined;
          let tokensUsed: number | undefined = undefined;
          let resetsIn: string | undefined = undefined;
          
          if (this._authService) {
             const token = this._authService.getToken();
             isLoggedIn = !!token;
             if (isLoggedIn) {
                const { ApiService } = await import('./agent/ApiService.js');
                const profile = await ApiService.getUserProfile(token);
                tokenQuota = profile.remaining;
                modelRates = profile.modelRates;
                profilePic = profile.profilePic;
                membershipType = profile.membershipType;
                displayName = profile.displayName;
                email = profile.email;
                usedPercentage = profile.usedPercentage;
                dailyLimit = profile.dailyLimit;
                tokensUsed = profile.tokensUsed;
                resetsIn = profile.resetsIn;
             }
          }

          webviewView.webview.postMessage({
            type: 'workspaceInfo',
            name: workspaceName,
            workspaceRoot: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '',
            filesCount: filesCount,
            isAutonomous: isAutonomous,
            isLoggedIn: isLoggedIn,
            tokenQuota: tokenQuota,
            modelRates: modelRates,
            profilePic: profilePic,
            membershipType: membershipType,
            displayName: displayName,
            email: email,
            usedPercentage: usedPercentage,
            dailyLimit: dailyLimit,
            tokensUsed: tokensUsed,
            resetsIn: resetsIn
          });

          // Send settings state
          webviewView.webview.postMessage({
             type: 'settingsState',
             model: config.get<string>('preferredModel') || 'Qwen/Qwen3-235B-A22B-Instruct-2507'
          });

          // Send initial Cortex Graph if an editor is already open
          if (vscode.window.activeTextEditor && this._brainCoordinator && !this.isInternalOrExcludedFile(vscode.window.activeTextEditor.document.fileName)) {
            const elements = this._brainCoordinator.getGraphForFile(vscode.window.activeTextEditor.document.uri.fsPath);
            webviewView.webview.postMessage({ type: 'cortexGraphUpdate', elements });
          }
          break;
        }

        case 'getGovernorStatus': {
          let status = {
            cpuThreads: 0,
            allocatedMb: 0,
            totalMemMb: 0,
            nodeCount: 0,
            engine: 'N/A',
            pruningGuardrails: 'N/A'
          };
          
          if (this._brainCoordinator) {
            status = this._brainCoordinator.getGovernorStatus();
          }

          webviewView.webview.postMessage({
            type: 'governorStatus',
            status
          });
          break;
        }
        
        case 'openSettings': {
          vscode.commands.executeCommand('exovon.openSettings');
          break;
        }

        case 'openMotionStudio': {
          vscode.commands.executeCommand('exovon.openMotionStudio');
          break;
        }

        case 'compileMotion': {
          vscode.commands.executeCommand('exovon.compileMotion');
          break;
        }

        case 'executeVscodeCommand': {
          if (data.vscodeCommand) {
            vscode.commands.executeCommand(data.vscodeCommand);
          }
          break;
        }

        case 'clearKvCache': {
          if (this._activeOrchestrator) {
            this._activeOrchestrator.cancel();
            this._activeOrchestrator.dispose();
            this._activeOrchestrator = undefined;
          }
          for (const [, resolve] of this._pendingApprovals) {
            resolve(false);
          }
          this._pendingApprovals.clear();
          for (const [, resolve] of this._pendingQuestionResponses) {
            resolve(null);
          }
          this._pendingQuestionResponses.clear();
          await trimModelAndEngineMemory(this._brainCoordinator);
          webviewView.webview.postMessage({
            type: 'contextCleared',
            threadId: data.threadId,
            anchorMessageId: data.anchorMessageId,
            text: 'Active model context has been reset and host RAM/KV caches trimmed for upcoming turns.'
          });
          vscode.window.showInformationMessage('Exovon Engine: Active Context & Cache Cleared.');
          break;
        }

        case 'rollbackToCheckpoint': {
          const { checkpointId } = data;
          const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
          if (workspaceRoot && checkpointId) {
            const { StateGraphCheckpointer } = await import('./agent/checkpoint/StateGraphCheckpointer.js');
            const storageDir = this._context?.globalStorageUri?.fsPath;
            const checkpointer = this._activeOrchestrator?.getCheckpointer() || new StateGraphCheckpointer(workspaceRoot, storageDir);
            const res = await checkpointer.rollback(undefined, checkpointId);
            if (res.success && res.restoredCheckpoint) {
              webviewView.webview.postMessage({
                type: 'checkpointRollbackComplete',
                checkpoint: res.restoredCheckpoint,
                checkpointId: res.restoredCheckpoint.id,
                text: `Restored files to Checkpoint #${res.restoredCheckpoint.stepNumber}`
              });
              vscode.window.showInformationMessage(`Exovon Engine: Restored files to Checkpoint #${res.restoredCheckpoint.stepNumber} (${res.restoredFiles.length} files restored)`);
            } else {
              vscode.window.showErrorMessage(`Rollback failed: ${res.error || 'Checkpoint not found'}`);
            }
          }
          break;
        }

        case 'branchFromCheckpoint': {
          const { checkpointId, branchName } = data;
          const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
          if (workspaceRoot && checkpointId) {
            const { StateGraphCheckpointer } = await import('./agent/checkpoint/StateGraphCheckpointer.js');
            const storageDir = this._context?.globalStorageUri?.fsPath;
            const checkpointer = this._activeOrchestrator?.getCheckpointer() || new StateGraphCheckpointer(workspaceRoot, storageDir);
            const newThreadId = `branch_${Date.now()}`;
            const branchedChk = checkpointer.branch('default_thread', checkpointId, newThreadId, branchName || 'Alternative Approach');
            if (branchedChk) {
              webviewView.webview.postMessage({
                type: 'checkpointBranchComplete',
                newThreadId,
                branchedCheckpoint: branchedChk
              });
              vscode.window.showInformationMessage(`Exovon Engine: Branched chat from Checkpoint #${branchedChk.stepNumber}`);
            }
          }
          break;
        }

        case 'compactContext':
        case 'pruneKvCache': {
          const config = vscode.workspace.getConfiguration('exovonhub');
          const localModelName = this._cachedLocalModelName || config.get<string>('localLlmModelName') || '';
          let activeModel = data.model || (localModelName ? `local:${localModelName}` : (config.get<string>('preferredModel') || ''));
          if (!activeModel) {
            try {
              const healthRes = await fetch('http://127.0.0.1:47990/v1/health', {
                signal: AbortSignal.timeout(600),
              });
              if (healthRes.ok) {
                const health = await healthRes.json() as any;
                if (typeof health?.active_model === 'string' && health.active_model.trim()) {
                  activeModel = `local:${health.active_model.trim()}`;
                }
              }
            } catch {}
          }

          let sourceMessages = Array.isArray(data.messages) ? data.messages : [];
          if (sourceMessages.length === 0 && data.threadId && this._brainCoordinator) {
            sourceMessages = this._brainCoordinator.loadChatThread(data.threadId);
          }

          const compactionId = data.compactionId || `ctx-compact-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

          webviewView.webview.postMessage({
            type: 'contextCompactingStart',
            threadId: data.threadId,
            compactionId,
          });

          const result = await compactConversationWithLlm({
            model: activeModel,
            messages: sourceMessages,
            context: this._context,
            maxContextTokens: typeof data.maxContextTokens === 'number' ? data.maxContextTokens : undefined,
            reportedContextTokens: typeof data.currentContextTokens === 'number' ? data.currentContextTokens : undefined,
            onProgress: (ev) => {
              webviewView.webview.postMessage({
                type: 'contextCompactionProgress',
                threadId: data.threadId,
                compactionId,
                kind: ev.type,
                text: ev.text,
              });
            },
          });

          if (result.success) {
            await trimModelAndEngineMemory(this._brainCoordinator);
            webviewView.webview.postMessage({
              type: 'contextPruned',
              threadId: data.threadId,
              compactionId,
              compactedSummary: result.compactedSummary,
              reasoningSummary: result.reasoningSummary || '',
              beforeTokens: result.beforeTokens,
              afterTokens: result.afterTokens,
              estimatedTokens: result.afterTokens,
              anchorMessageId: result.anchorMessageId,
              modelUsed: result.modelUsed,
            });
            vscode.window.showInformationMessage(
              `Exovon Engine: Context compacted (~${result.beforeTokens.toLocaleString()} → ~${result.afterTokens.toLocaleString()} tokens).`
            );
          } else {
            webviewView.webview.postMessage({
              type: 'contextCompactionFailed',
              threadId: data.threadId,
              compactionId,
              error: result.error || 'Failed to compact context.',
              reasoningSummary: result.reasoningSummary || '',
            });
            vscode.window.showWarningMessage(`Context compaction skipped: ${result.error || 'Unable to reach active LLM.'}`);
          }
          break;
        }

        case 'getSettingsState': {
          const config = vscode.workspace.getConfiguration('exovonhub');
          const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
          const skillsSnapshot = discoverSkillsSnapshot(workspaceRoot);
          let activeCtxSize = 8192;
          let liveActiveModel: string | null = null;
          let liveDiffusionModel: string | null = null;
          let liveReasoningCaps: any = null;
          let availableLocalModels: any[] = [];
          let activeDiffInfo: any = null;
          try {
            const fetch = (await import('node-fetch')).default;
            const healthRes = await fetch('http://127.0.0.1:47990/v1/health');
            if (healthRes.ok) {
              const data = await healthRes.json() as any;
              if (data.ctx_size) activeCtxSize = data.ctx_size;
              if (data.active_reasoning_capabilities) {
                liveReasoningCaps = data.active_reasoning_capabilities;
              }
              if (data?.active_diffusion?.model_path) {
                liveDiffusionModel = data.active_diffusion.model_path;
                activeDiffInfo = data.active_diffusion;
                this._cachedDiffusionModelName = path.basename(data.active_diffusion.model_path);
                if (data.active_diffusion.resolution) {
                  this._cachedDiffusionResolution = data.active_diffusion.resolution;
                }
              } else {
                liveDiffusionModel = null;
                this._cachedDiffusionModelName = '';
                this._cachedDiffusionResolution = '';
                this._cachedDiffusionModality = '';
              }

              const activeBase = data.active_model ? path.basename(data.active_model) : '';
              const diffBase = liveDiffusionModel ? path.basename(liveDiffusionModel) : '';
              if (data.active_model && (!diffBase || activeBase !== diffBase)) {
                liveActiveModel = data.active_model;
                this._cachedLocalModelName = activeBase;
              } else {
                liveActiveModel = null;
                this._cachedLocalModelName = '';
              }
            }

            // Fetch available models from daemon
            const modelsRes = await fetch('http://127.0.0.1:47990/v1/models');
            if (modelsRes.ok) {
              const modelsData = await modelsRes.json() as any;
              if (modelsData?.data && Array.isArray(modelsData.data)) {
                availableLocalModels = modelsData.data;
                this._cachedLocalModels = availableLocalModels;
              }
            }
          } catch {
            // Health probe timed out or failed (daemon busy generating/prefilling)
            // Use cached model name instead of falsely wiping to NO MODEL LOADED
            if (this._cachedLocalModelName) {
              liveActiveModel = this._cachedLocalModelName;
            }
            if (this._cachedDiffusionModelName) {
              liveDiffusionModel = this._cachedDiffusionModelName;
            }
            if (availableLocalModels.length === 0 && this._cachedLocalModels.length > 0) {
              availableLocalModels = this._cachedLocalModels;
            }
          }

          const resolvedLocalName = liveActiveModel ? path.basename(liveActiveModel) : (this._cachedLocalModelName || '');
          const resolvedDiffusionName = liveDiffusionModel ? path.basename(liveDiffusionModel) : (this._cachedDiffusionModelName || '');
          const resolvedDiffusionModality = resolvedDiffusionName
            ? this._inferDiffusionModality(liveDiffusionModel || resolvedDiffusionName, activeDiffInfo?.modality, activeDiffInfo)
            : '';
          this._cachedDiffusionModality = resolvedDiffusionModality;

          webviewView.webview.postMessage({ 
            type: 'settingsState', 
            model: resolvedLocalName ? `local:${resolvedLocalName}` : (resolvedDiffusionName ? `diffusion:${resolvedDiffusionName}` : (config.get<string>('preferredModel') || '')),
            localLlmModelName: resolvedLocalName,
            activeDiffusionModel: resolvedDiffusionName,
            activeDiffusionResolution: this._cachedDiffusionResolution || undefined,
            activeDiffusionModality: resolvedDiffusionModality || undefined,
            availableLocalModels,
            localModelsDirectory: config.get<string>('localModelsDirectory') || '~/.exovon/models',
            ctx_size: activeCtxSize,
            autonomousMode: config.get<boolean>('autonomousMode') || false,
            taskCompletionSounds: config.get<boolean>('taskCompletionSounds', true),
            desktopNotifications: config.get<boolean>('desktopNotifications', false),
            verboseThinkingLogs: config.get<boolean>('verboseThinkingLogs', true),
            chatTheme: config.get<string>('chatTheme', 'glass'),
            codeBlockFontSize: config.get<number>('codeBlockFontSize', 13),
            microAnimations: config.get<boolean>('microAnimations', true),
            activeReasoningCapabilities: liveReasoningCaps,
            modelPreferences: loadAllModelPreferences(),
            discoveredSkills: skillsSnapshot.skills,
            taskChecklist: (() => {
              const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
              const snap = readActiveTaskChecklist(wsRoot);
              return snap ? { tasks: snap.tasks, taskFilePath: snap.relativePath } : null;
            })(),
            agentsMdDocs: skillsSnapshot.agentsMdDocs.map(({ scope, filePath, relativePath }) => ({
              scope,
              filePath,
              relativePath,
            })),
          });
          break;
        }

        case 'loadLocalModel': {
          try {
            const fetch = (await import('node-fetch')).default;
            const targetPort = 47990; // Unified Rust daemon handles both LLM and Diffusion models on Port 47990
            const cleanModelId = stripModelPrefix(data.modelId);
            const savedPref = getModelPreference(cleanModelId);
            const baseName = path.basename(cleanModelId);
            const matchedModel = this._cachedLocalModels.find((m: any) =>
              m.id === cleanModelId || m.path === cleanModelId || m.id === data.modelId || path.basename(String(m.id || '')) === baseName
            );
            const enrichedData = {
              ...data,
              totalLayers: data.totalLayers ?? matchedModel?.total_layers,
              runtimeId: data.runtimeId ?? data.runtime_id ?? savedPref?.runtimeId ?? matchedModel?.runtime_id,
              tensorParallelSize: data.tensorParallelSize ?? data.tensor_parallel_size,
              gpuMemoryUtilization: data.gpuMemoryUtilization ?? data.gpu_memory_utilization,
            };
            const payload = buildDaemonLoadPayload(cleanModelId, enrichedData, savedPref);
            if (payload.temperature !== undefined) {
              try {
                await vscode.workspace.getConfiguration('exovonhub').update('modelTemperature', payload.temperature, vscode.ConfigurationTarget.Global);
              } catch {}
            }
            const effectiveCtxSize = Number(payload.ctx_size ?? data.ctxSize ?? 8192);
            const effectiveResolution = typeof payload.resolution === 'string' ? payload.resolution : data.resolution;

            const res = await fetch(`http://127.0.0.1:${targetPort}/v1/models/load`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload)
            });
            if (res.ok) {
              let loadBody: any = {};
              try { loadBody = await res.json(); } catch {}
              const baseName = path.basename(cleanModelId);
              const baseLower = baseName.toLowerCase();
              const normPath = cleanModelId.replace(/\\/g, '/').toLowerCase();
              const explicitMod = String(loadBody?.modality || payload.modality || '').toLowerCase();
              const matched = this._cachedLocalModels.find((m: any) =>
                m.id === cleanModelId || m.path === cleanModelId || m.id === data.modelId || path.basename(String(m.id || '')) === baseName
              );
              const matchedMod = String(matched?.modality || '').toLowerCase();
              const isDiff = data.target === 'diffusion'
                || payload.model_family === 'diffusion_flow'
                || explicitMod === 'video'
                || explicitMod === 'image'
                || matchedMod === 'video'
                || matchedMod === 'image'
                || normPath.includes('/video/')
                || normPath.startsWith('video/')
                || normPath.includes('/image/')
                || normPath.startsWith('image/')
                || baseLower.includes('wan')
                || baseLower.includes('ltx')
                || baseLower.includes('hunyuanvideo')
                || baseLower.includes('cogvideo')
                || baseLower.includes('mochi')
                || baseLower.includes('flux')
                || baseLower.includes('sd-')
                || baseLower.includes('sd_')
                || baseLower.includes('sdxl')
                || baseLower.includes('diffusion')
                || (baseLower.includes('qwen') && baseLower.includes('image'))
                || baseLower.includes('dit');

              if (isDiff) {
                const resolvedModality = this._inferDiffusionModality(cleanModelId, loadBody?.modality || payload.modality);
                this._cachedLocalModelName = '';
                this._cachedDiffusionModelName = baseName;
                if (effectiveResolution) this._cachedDiffusionResolution = effectiveResolution;
                this._cachedDiffusionModality = resolvedModality;
                this.updateDiffusionModel(baseName, effectiveResolution, resolvedModality);
                vscode.window.showInformationMessage(`${resolvedModality === 'video' ? 'Video' : 'Diffusion'} Model ${baseName} active${effectiveResolution ? ` (${effectiveResolution})` : ''}`);
                this._view?.webview.postMessage({
                  type: 'settingsState',
                  model: `diffusion:${baseName}`,
                  localLlmModelName: '',
                  activeDiffusionModel: baseName,
                  activeDiffusionResolution: this._cachedDiffusionResolution || effectiveResolution,
                  activeDiffusionModality: resolvedModality
                });
              } else {
                this._cachedDiffusionModelName = '';
                this._cachedDiffusionResolution = '';
                this._cachedDiffusionModality = '';
                this._cachedLocalModelName = baseName;
                this.updateActiveModel(baseName, effectiveCtxSize);
                void RuntimeManagerService.getInstance()?.fetchRuntimes({ silent: true });
                vscode.window.showInformationMessage(`Loaded ${baseName} into memory.`);
                this._view?.webview.postMessage({
                  type: 'settingsState',
                  model: `local:${baseName}`,
                  localLlmModelName: baseName,
                  activeDiffusionModel: '',
                  activeDiffusionModality: '',
                  ctx_size: effectiveCtxSize,
                  activeReasoningCapabilities: matched?.reasoning_capabilities || null,
                });
              }
            } else {
              const errText = await res.text().catch(() => `HTTP ${res.status}`);
              vscode.window.showErrorMessage(`Failed to load model: ${errText}`);
            }
          } catch (e: any) {
            vscode.window.showErrorMessage(`Failed to load model: ${e.message}`);
          }
          break;
        }

        case 'unloadLocalModel': {
          try {
            const fetch = (await import('node-fetch')).default;
            const targetPort = 47990; // Unified Rust daemon handles both LLM and Diffusion models on Port 47990
            const res = await fetch(`http://127.0.0.1:${targetPort}/v1/models/unload`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({})
            });
            if (res.ok) {
              if (data.target === 'diffusion') {
                this._cachedDiffusionModelName = '';
                this._cachedDiffusionResolution = '';
                this._cachedDiffusionModality = '';
                this.updateDiffusionModel(null);
                vscode.window.showInformationMessage('Diffusion Model unloaded from memory.');
              } else {
                this._cachedLocalModelName = '';
                this._cachedDiffusionModelName = '';
                this._cachedDiffusionResolution = '';
                this._cachedDiffusionModality = '';
                this.updateActiveModel(null);
                this.updateDiffusionModel(null);
                vscode.window.showInformationMessage('Model unloaded from memory. VRAM/RAM freed.');
              }
            }
          } catch (e: any) {
            vscode.window.showErrorMessage(`Failed to unload model: ${e.message}`);
          }
          break;
        }

        case 'updatePreferredModel': {
          const config = vscode.workspace.getConfiguration('exovonhub');
          await config.update('preferredModel', data.value, vscode.ConfigurationTarget.Global);
          const isDiff = data.value?.startsWith('diffusion:');
          const diffModel = isDiff ? data.value.replace('diffusion:', '') : undefined;
          webviewView.webview.postMessage({ 
            type: 'settingsState', 
            model: data.value,
            localLlmModelName: config.get<string>('localLlmModelName') || '',
            activeDiffusionModel: diffModel,
            localModelsDirectory: config.get<string>('localModelsDirectory') || '~/.exovon/models'
          });
          break;
        }

        case 'toggleInspector': {
          if (this._isInspectorActive) {
            this._isInspectorActive = false;
            if (this._inspectorProxy) this._inspectorProxy.stop();
            this._currentTargetPort = null;
            this._statusBarItem.hide();
            this.postMessage({ type: 'inspectorStateChanged', isActive: false });
            vscode.window.showInformationMessage('Inspector deactivated.');
            break;
          }
          this._isInspectorActive = true;
          this.postMessage({ type: 'inspectorStateChanged', isActive: true });

          if (!this._inspectorProxy) {
            this._inspectorProxy = new InspectorProxy((elementData) => {
              if (elementData.type === 'liveEdit') {
                const prompt = `I just visually edited the text on the page from "${elementData.oldText}" to "${elementData.newText}" at DOM path: ${elementData.domPath}. Please find this text in the codebase and apply the change.`;
                this.postMessage({ type: 'appendInputAndSubmit', text: prompt });
                vscode.window.showInformationMessage('Live Edit sent to Agent!');
              } else {
                // sendToAgent or legacy
                const compStr = elementData.component ? `, component="${elementData.component}"` : '';
                const htmlSnippet = `<${elementData.tagName}${elementData.id ? ` id="${elementData.id}"` : ''}${elementData.className ? ` class="${elementData.className}"` : ''}>${elementData.text ? elementData.text.substring(0, 30).trim() + (elementData.text.length > 30 ? '...' : '') : ''}</${elementData.tagName}>`;
                const formattedContext = `@selected_ui_element(path="${elementData.domPath}", html='${htmlSnippet}'${compStr})`;
                this.postMessage({ type: 'inspectorElementSelected', context: formattedContext });
                vscode.window.showInformationMessage('UI Element selected!');
              }
            });
          }
          await this._handleToggleInspector();
          break;
        }

        case 'initiateAgent': {
          const { mode, prompt, contextFiles, threadId, messageId } = data;
          let currentMessageId = messageId;

          const { isDiffusion } = classifyDiffusionModel(data.model || '', {
            modality: data.modality,
            isDiffusion: data.isDiffusion,
            cachedLocalModels: this._cachedLocalModels,
            cachedDiffusionModality: this._cachedDiffusionModality,
            cachedDiffusionModelName: this._cachedDiffusionModelName,
          });

          if (isDiffusion) {
            try {
              const genResult = await DiffusionChatService.generate(
                {
                  ...data,
                  initImage: Array.isArray(data.images) && data.images.length > 0 ? data.images[0] : undefined,
                  cachedLocalModels: this._cachedLocalModels,
                  cachedDiffusionModelName: this._cachedDiffusionModelName,
                  cachedDiffusionModality: this._cachedDiffusionModality,
                },
                {
                  onStart: ({ mediaType, displayModelName, prompt }) => {
                    webviewView.webview.postMessage({
                      type: 'imageGeneratingStart',
                      messageId: data.messageId,
                      prompt,
                      modelName: displayModelName,
                      mediaType,
                    });
                  },
                  onProgress: (prog) => {
                    webviewView.webview.postMessage({
                      type: 'diffusionProgress',
                      messageId: data.messageId,
                      modality: prog.modality,
                      model: prog.model,
                      step: prog.step,
                      totalSteps: prog.total_steps,
                      percent: prog.percent,
                      stage: prog.stage,
                      elapsedSecs: prog.elapsed_secs,
                    });
                  },
                },
              );

              if (genResult.updatedCache) {
                if (genResult.updatedCache.modelName) this._cachedDiffusionModelName = genResult.updatedCache.modelName;
                if (genResult.updatedCache.resolution) this._cachedDiffusionResolution = genResult.updatedCache.resolution;
                if (genResult.updatedCache.modality) this._cachedDiffusionModality = genResult.updatedCache.modality;
              }
              if (genResult.cancelled) {
                webviewView.webview.postMessage({
                  type: 'agentCancelled',
                  messageId: data.messageId,
                  text: 'Generation stopped by user.',
                });
                return;
              }
              if (genResult.savedPath) {
                this._ensureResourceRoot(webviewView.webview, path.dirname(genResult.savedPath));
                const mediaUrl = webviewView.webview.asWebviewUri(vscode.Uri.file(genResult.savedPath)).toString();
                webviewView.webview.postMessage({
                  type: 'imageGeneratingComplete',
                  messageId: data.messageId,
                  mediaType: genResult.mediaType,
                  mimeType: genResult.mimeType,
                  ext: genResult.ext,
                  mediaUrl,
                  videoUrl: genResult.mediaType === 'video' ? mediaUrl : undefined,
                  b64_json: genResult.mediaType === 'video' ? undefined : genResult.b64,
                  savedPath: genResult.savedPath,
                  modelName: genResult.displayModelName,
                  prompt: genResult.prompt,
                });
                return;
              }
            } catch (err: any) {
              webviewView.webview.postMessage({
                type: 'imageGeneratingFailed',
                messageId: data.messageId,
                error: err.message || 'Diffusion Engine generation failed on Port 47990',
              });
              return;
            }
          }

          let previousMessages: any[] = [];
          if (Array.isArray(data.messages)) {
            previousMessages = data.messages;
          } else if (threadId && this._brainCoordinator) {
            previousMessages = this._brainCoordinator.loadChatThread(threadId);
          }

          // 1. Gather Rich Active Editor Context (surrounding 200 lines to preserve token boundaries)
          const activeEditor = vscode.window.activeTextEditor;
          let activeFileContext = '';
          
          if (activeEditor && !this.isInternalOrExcludedFile(activeEditor.document.fileName)) {
            const document = activeEditor.document;
            const selection = activeEditor.selection;
            const cursorLine = selection.active.line;
            const cursorChar = selection.active.character;
            
            const startLine = Math.max(0, cursorLine - 100);
            const endLine = Math.min(document.lineCount - 1, cursorLine + 100);
            
            let surroundingLines: string[] = [];
            for (let i = startLine; i <= endLine; i++) {
              surroundingLines.push(`${i + 1}: ${document.lineAt(i).text}`);
            }
            
            activeFileContext = `
[Active File Details]
Path: ${document.fileName}
Cursor Position: Line ${cursorLine + 1}, Col ${cursorChar + 1}
Surrounding Lines range (${startLine + 1} to ${endLine + 1}):
\`\`\`
${surroundingLines.join('\n')}
\`\`\`
`;
          }

          // 2. Scan Workspace Linter Diagnostics (active Errors / Warnings warnings matrix)
          let diagnosticContext = '';
          const diagnostics = vscode.languages.getDiagnostics();
          let errorsCount = 0;
          let warningLines: string[] = [];
          
          for (const [uri, fileDiagnostics] of diagnostics) {
            const relativePath = vscode.workspace.asRelativePath(uri);
            for (const diag of fileDiagnostics) {
              if (diag.severity === vscode.DiagnosticSeverity.Error || diag.severity === vscode.DiagnosticSeverity.Warning) {
                errorsCount++;
                if (warningLines.length < 15) {
                  const severityText = diag.severity === vscode.DiagnosticSeverity.Error ? 'ERROR' : 'WARNING';
                  warningLines.push(`[${severityText}] ${relativePath}:${diag.range.start.line + 1} - ${diag.message}`);
                }
              }
            }
          }
          
          if (errorsCount > 0) {
            diagnosticContext = `
[Workspace Linter Warnings & Errors Matrix]
Total Errors/Warnings detected: ${errorsCount}
Recent Diagnostics:
${warningLines.join('\n')}
`;
          }

          // 3. Read user-selected/dropped context files & explicitly tagged /skills
          const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
          const contextFilesContent = await resolveContextFilesContent(workspaceRoot, contextFiles);
          const taggedSkillNames: string[] = Array.isArray(data.skills) ? data.skills.map(String) : [];
          const skillsSnapshot = discoverSkillsSnapshot(workspaceRoot);
          const activatedSkillsContent = buildActivatedSkillsContext(
            skillsSnapshot.skills,
            taggedSkillNames,
            String(prompt || ''),
          );

          // 4. Diagnostic Injection (Problem reporting)
          let finalPrompt = prompt;
          if (finalPrompt.includes('@problems')) {
             const diagnostics = vscode.languages.getDiagnostics();
             const problemLines: string[] = [];
             for (const [uri, diags] of diagnostics) {
                 const relPath = vscode.workspace.asRelativePath(uri, false);
                 for (const d of diags) {
                     const severity = d.severity === vscode.DiagnosticSeverity.Error ? 'ERROR' : 'WARNING';
                     problemLines.push(`[${severity}] ${relPath}:${d.range.start.line + 1} - ${d.message}`);
                 }
             }
             
             let problemsContext = "No problems found in workspace.";
             if (problemLines.length > 0) {
                 problemsContext = `The following problems exist in the workspace:\n${problemLines.join('\n')}`;
             }
             finalPrompt = finalPrompt.replace('@problems', problemsContext);
          }

          const liveTimeLine = buildLiveDateTimeLine();
          const dynamicContextSections = [
            activeFileContext.trim(),
            diagnosticContext.trim(),
            contextFilesContent.trim(),
            activatedSkillsContent.trim(),
          ].filter(Boolean);

          // Keep user message clean first for multi-turn KV prefix stability;
          // Workspace root & daily date are already pinned in static System Instruction.
          const richPrompt = dynamicContextSections.length > 0
            ? `${finalPrompt}\n\n[IDE WORKSPACE ACTIVE CONTEXT]\n${liveTimeLine}\n${dynamicContextSections.join('\n\n')}\n[/IDE WORKSPACE ACTIVE CONTEXT]`
            : `${finalPrompt}\n\n[${liveTimeLine}]`;

          // Clean up old orchestrator to prevent MCP router memory leaks (B6)
          if (this._activeOrchestrator) {
            this._activeOrchestrator.dispose();
          }

          // Initialize orchestrator with Webview messaging bridge
          const orchestrator = new AgentOrchestrator(
            async (command: string) => {
              // Wait for user decision or explicit cancellation without silently auto-rejecting
              return new Promise<boolean>((resolve) => {
                const approvalId = `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

                this._pendingApprovals.set(approvalId, (approved: boolean) => {
                  resolve(approved);
                });

                // Ask Webview for approval
                webviewView.webview.postMessage({
                  type: 'commandApprovalRequested',
                  id: approvalId,
                  command: command
                });
              });
            },
            async (fileChange: { type: 'modify' | 'create' | 'delete'; path: string; details: string }) => {
              return new Promise<boolean>((resolve) => {
                const approvalId = `file-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

                this._pendingApprovals.set(approvalId, (approved: boolean) => {
                  resolve(approved);
                });

                // Ask Webview for approval
                webviewView.webview.postMessage({
                  type: 'fileApprovalRequested',
                  id: approvalId,
                  changeType: fileChange.type,
                  filePath: fileChange.path,
                  details: fileChange.details
                });
              });
            },
            (update) => {
              if (update.type === 'midTurnDispatched') {
                const previousMessageId = currentMessageId;
                currentMessageId = update.nextMessageId || currentMessageId;
                webviewView.webview.postMessage({
                  type: 'agentMidTurnDispatched',
                  previousMessageId,
                  nextMessageId: currentMessageId,
                  ids: update.ids || [],
                  items: update.items || [],
                });
              } else if (update.type === 'turnDiffSummary' && update.turnDiff) {
                webviewView.webview.postMessage({
                  type: 'agentTurnDiff',
                  messageId: currentMessageId,
                  turnDiff: update.turnDiff,
                });
              } else if (update.type === 'complete') {
                webviewView.webview.postMessage({ type: 'agentComplete', messageId: currentMessageId });
                if (vscode.workspace.getConfiguration('exovonhub').get<boolean>('desktopNotifications', false)) {
                  vscode.window.showInformationMessage('Astrolabe agent finished the current task.');
                }
                // We keep _activeOrchestrator alive here so the user can still interact with speculative diffs
                this._pendingApprovals.clear();
                this._pendingQuestionResponses.clear();
              } else if (update.type === 'cancelled') {
                webviewView.webview.postMessage({ type: 'agentCancelled', messageId: currentMessageId, text: update.text });
              } else if (update.type === 'reasoning') {
                webviewView.webview.postMessage({ type: 'agentReasoning', text: update.text, messageId: currentMessageId });
              } else if (update.type === 'answerChunk') {
                webviewView.webview.postMessage({ type: 'agentAnswerChunk', text: update.text, messageId: currentMessageId });
              } else if (update.type === 'promptProgress') {
                webviewView.webview.postMessage({ 
                  type: 'agentPromptProgress', 
                  promptTokens: update.promptTokens, 
                  promptProcessed: update.promptProcessed, 
                  messageId: currentMessageId 
                });
              } else if (update.type === 'diffusionProgress') {
                webviewView.webview.postMessage({
                  type: 'diffusionProgress',
                  messageId: currentMessageId,
                  modality: update.mediaType,
                  step: update.step,
                  totalSteps: update.totalSteps,
                  percent: update.percent,
                  stage: update.stage,
                  elapsedSecs: update.elapsedSecs
                });
              } else if (update.type === 'metrics') {
                webviewView.webview.postMessage({ type: 'agentMetrics', metrics: update.metrics, messageId: currentMessageId });
              } else if (update.type === 'telemetry') {
                webviewView.webview.postMessage({ type: 'agentTelemetry', telemetry: update.telemetry, messageId: currentMessageId });
              } else if (update.type === 'finalAnswer') {
                if (update.generatedMedia?.savedPath) {
                  this._ensureResourceRoot(webviewView.webview, path.dirname(update.generatedMedia.savedPath));
                  const generatedMediaUrl = webviewView.webview.asWebviewUri(vscode.Uri.file(update.generatedMedia.savedPath)).toString();
                  webviewView.webview.postMessage({
                    type: 'agentFinalAnswer',
                    text: update.text,
                    messageId: currentMessageId,
                    generatedMediaUrl,
                    generatedMediaType: update.generatedMedia.mediaType,
                    generatedMediaMime: update.generatedMedia.mimeType,
                    savedPath: update.generatedMedia.savedPath
                  });
                } else {
                  webviewView.webview.postMessage({ type: 'agentFinalAnswer', text: update.text, messageId: currentMessageId });
                }
              } else if (update.type === 'log') {
                webviewView.webview.postMessage({ type: 'agentLog', text: update.text, logType: update.logType, messageId: currentMessageId });
              } else if (update.type === 'toolPreparing') {
                webviewView.webview.postMessage({
                  type: 'agentToolPreparing',
                  streamToolKey: update.streamToolKey,
                  toolName: update.toolName,
                  partialTarget: update.partialTarget,
                  bytesStreamed: update.bytesStreamed,
                  messageId: currentMessageId,
                });
              } else if (update.type === 'toolStart') {
                webviewView.webview.postMessage({ type: 'agentToolStart', toolId: update.toolId, toolName: update.toolName, toolArgs: update.toolArgs, messageId: currentMessageId });
              } else if (update.type === 'agentToolComplete') {
                webviewView.webview.postMessage({ type: 'agentToolComplete', toolId: update.toolId, toolStatus: update.toolStatus, toolOutput: update.toolOutput, messageId: currentMessageId });
              } else if (update.type === 'checkpointCreated') {
                webviewView.webview.postMessage({ type: 'checkpointCreated', checkpoint: update.checkpoint, checkpointId: update.checkpointId, messageId: currentMessageId });
              } else if (update.type === 'checkpointRollbackComplete') {
                webviewView.webview.postMessage({ type: 'checkpointRollbackComplete', checkpoint: update.checkpoint, text: update.text, messageId: currentMessageId });
              } else if (update.type === 'plan') {
                webviewView.webview.postMessage({ type: 'agentPlanUpdate', planSteps: update.planSteps, messageId: currentMessageId });
              } else if (update.type === 'taskList') {
                webviewView.webview.postMessage({
                  type: 'agentTaskList',
                  tasks: update.tasks || [],
                  taskFilePath: update.taskFilePath || '.exovon/task.md',
                  messageId: currentMessageId,
                });
              } else if (update.type === 'planReview') {
                // Send plan to webview for user review
                const planMarkdown = (update as any).planMarkdown || '';
                const planTitle = (update as any).title;
                webviewView.webview.postMessage({ type: 'planReview', planMarkdown, title: planTitle, messageId: currentMessageId });
                // Open the rich rendered implementation plan in a dedicated editor tab!
                PlanViewerProvider.createOrShow(this._context, planMarkdown, this._activeOrchestrator, planTitle);

                // Update the Read-Only Document Provider & Comment Controller if active
                if (this._planReviewProvider) {
                    this._planReviewProvider.updatePlan(planMarkdown);
                }
                if (this._planCommentController) {
                    this._planCommentController.setActiveOrchestrator(this._activeOrchestrator);
                }

                // Also save the plan to a persistent container
                try {
                    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
                    if (workspaceRoot) {
                        const plansDir = path.join(workspaceRoot, '.exovon', 'plans');
                        if (!fs.existsSync(plansDir)) {
                            fs.mkdirSync(plansDir, { recursive: true });
                        }
                        // Create a readable timestamp
                        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
                        const planPath = path.join(plansDir, `Implementation_Plan_${timestamp}.md`);
                        fs.writeFileSync(planPath, planMarkdown, 'utf8');
                        const activePlanPath = path.join(plansDir, 'Implementation_Plan.md');
                        fs.writeFileSync(activePlanPath, planMarkdown, 'utf8');
                    }
                } catch (e) {
                    console.error('Failed to save implementation plan', e);
                }
              } else if (update.type === ('planResolved' as any)) {
                webviewView.webview.postMessage({ type: 'agentPlanResolved', approved: (update as any).approved });
              } else if (update.type === ('diffs' as any)) {
                const diffsPayload = JSON.parse(update.text || '[]');
                webviewView.webview.postMessage({ type: 'agentSpeculativeDiffs', diffs: diffsPayload, messageId: currentMessageId });
              } else if (update.type === 'usage') {
                webviewView.webview.postMessage({ type: 'agentUsage', totalTokens: update.totalTokens, messageId: currentMessageId });
              } else if (update.type === 'contextAutoCompacted') {
                webviewView.webview.postMessage({
                  type: 'agentContextCompacted',
                  beforeTokens: update.beforeTokens,
                  afterTokens: update.afterTokens,
                  savedTokens: update.savedTokens,
                  maxContextTokens: update.maxContextTokens,
                  text: update.text,
                  messageId: currentMessageId
                });
              } else if (update.type === ('chat' as any)) {
                webviewView.webview.postMessage({ type: 'agentChat', text: update.text, messageId: currentMessageId });
              } else if (update.type === ('preemptingQueue' as any)) {
                webviewView.webview.postMessage({ type: 'agentPreemptingQueue', messageId: currentMessageId });
              } else if (update.type === ('agentFocusNodes' as any)) {
                webviewView.webview.postMessage({ type: 'agentFocusNodes', nodeIds: (update as any).nodeIds, messageId: currentMessageId });
              }
            },
            this._brainCoordinator,
            this._context,
            () => this._authService ? (this._authService.getToken() || null) : null,
            async (prompt: UserQuestionPrompt) => {
              return new Promise<UserQuestionResponse | null>((resolve) => {
                this._pendingQuestionResponses.set(prompt.questionId, (resp) => {
                  resolve(resp);
                });
                webviewView.webview.postMessage({
                  type: 'userQuestionRequested',
                  questionId: prompt.questionId,
                  prompt,
                  messageId: currentMessageId,
                });
              });
            }
          );

          this._activeOrchestrator = orchestrator;

          const config = vscode.workspace.getConfiguration('exovonhub');
          const localModelName = config.get<string>('localLlmModelName');
          const selectedModel = data.model || (localModelName ? `local:${localModelName}` : (config.get<string>('preferredModel') || ''));
          
          if (!selectedModel) {
            webviewView.webview.postMessage({
              type: 'agentLog',
              text: 'No model is currently loaded in memory. Please select or load a model from the Model Selector.',
              logType: 'error',
              messageId
            });
            webviewView.webview.postMessage({
              type: 'agentComplete',
              messageId
            });
            return;
          }

          // Run orchestrator with injected diagnostics & file lines matrix context
          orchestrator.execute(richPrompt, selectedModel, previousMessages, messageId, data.images, {
            reasoningMode: data.reasoningMode,
            reasoningEffort: data.reasoningEffort,
            planLevel: data.planLevel,
            taggedSkills: taggedSkillNames,
          });
          break;
        }

        case 'respondToCommandApproval':
        case 'respondToFileApproval': {
          const { id, approved, filePath } = data;
          const resolveApproval = this._pendingApprovals.get(id);
          if (resolveApproval) {
            resolveApproval(approved);
            this._pendingApprovals.delete(id);
            
            if (!approved && filePath) {
              this.revertShadowFile(filePath);
              webviewView.webview.postMessage({
                type: 'agentLog',
                text: `Reverted speculative file changes to ${path.basename(filePath)}`,
                logType: 'info'
              });
            }
          }
          break;
        }

        case 'acceptSpeculativeDiff': {
          await this.commitShadowFile(data.filePath);
          break;
        }

        case 'rejectSpeculativeDiff': {
          await this.revertShadowFile(data.filePath);
          break;
        }

        case 'openSpeculativeDiff': {
          const { filePath } = data;
          const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
          if (workspaceRoot) {
             const realUri = vscode.Uri.file(path.join(workspaceRoot, filePath));
             const shadowUri = vscode.Uri.file(path.join(workspaceRoot, '.exovon-shadow', filePath));
             vscode.commands.executeCommand('vscode.diff', realUri, shadowUri, `Shadow Sandbox Diff: ${filePath}`);
          }
          break;
        }

        case 'enqueueMidTurnMessage': {
          const item = data.item;
          if (!item || !item.id || !this._activeOrchestrator?.isExecuting) break;
          const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
          const ctxFiles = Array.isArray(item.contextFiles) ? item.contextFiles.map(String) : [];
          const skills = Array.isArray(item.skills) ? item.skills.map(String) : [];
          const resolvedCtx = await resolveContextFilesContent(wsRoot, ctxFiles);
          const skillsSnap = discoverSkillsSnapshot(wsRoot);
          const resolvedSkills = buildActivatedSkillsContext(skillsSnap.skills, skills, String(item.prompt || ''));
          const extras = [resolvedCtx, resolvedSkills].filter(Boolean).join('\n');
          this._activeOrchestrator.enqueueMidTurnMessage({
            id: String(item.id),
            prompt: String(item.prompt || ''),
            richPrompt: extras ? `${extras}\n\n${String(item.prompt || '')}` : String(item.prompt || ''),
            images: Array.isArray(item.images) ? item.images : undefined,
            contextFiles: ctxFiles,
            skills,
          });
          break;
        }

        case 'removeMidTurnMessage': {
          if (data.id && this._activeOrchestrator) {
            this._activeOrchestrator.removeMidTurnMessage(String(data.id));
          }
          break;
        }

        case 'editMidTurnMessage': {
          if (data.id && typeof data.promptText === 'string' && this._activeOrchestrator) {
            this._activeOrchestrator.editMidTurnMessage(String(data.id), data.promptText);
          }
          break;
        }

        case 'clearMidTurnQueue': {
          this._activeOrchestrator?.clearMidTurnQueue();
          break;
        }

        case 'cancelAgent': {
          DiffusionChatService.cancelActive();
          if (this._activeOrchestrator) {
            this._activeOrchestrator.cancel();
          }
          // Unblock any suspended approval callback after cancel() marks orchestrator/terminal cancelled
          for (const [, resolve] of this._pendingApprovals) {
            resolve(false);
          }
          this._pendingApprovals.clear();
          for (const [, resolve] of this._pendingQuestionResponses) {
            resolve(null);
          }
          this._pendingQuestionResponses.clear();
          for (const [, resolve] of this._pendingQuestionResponses) {
            resolve(null);
          }
          this._pendingQuestionResponses.clear();
          webviewView.webview.postMessage({ type: 'agentCancelled' });
          break;
        }

        case 'respondToUserQuestion': {
          const qId = String(data.questionId || '');
          const resolveQ = this._pendingQuestionResponses.get(qId);
          const response: UserQuestionResponse = {
            cancelled: Boolean(data.cancelled),
            answers: Array.isArray(data.answers) ? data.answers : [],
          };
          if (resolveQ) {
            this._pendingQuestionResponses.delete(qId);
            resolveQ(response);
          }
          webviewView.webview.postMessage({
            type: 'userQuestionResolved',
            questionId: qId,
            cancelled: response.cancelled,
            answers: response.answers,
          });
          break;
        }

        case 'respondToPlanApproval': {
          // C3: Forward plan approval/rejection to the orchestrator
          if (this._activeOrchestrator) {
            this._activeOrchestrator.resolvePlanApproval(data.approved);
            if (this._planCommentController) {
                this._planCommentController.setActiveOrchestrator(undefined);
            }
            // Close the plan tab if it's open
            const activeEditor = vscode.window.activeTextEditor;
            if (activeEditor && activeEditor.document.uri.scheme === PlanReviewProvider.scheme) {
                vscode.commands.executeCommand('workbench.action.closeActiveEditor');
            }
          }
          break;
        }

        case 'reviewPlanAgain': {
          const planMarkdown = this._planReviewProvider?.getPlan() || '';
          PlanViewerProvider.createOrShow(this._context, planMarkdown, this._activeOrchestrator);
          break;
        }

        case 'openPlan': {
          let planMarkdown = typeof data.planMarkdown === 'string' ? data.planMarkdown : '';
          const planTitle = typeof data.title === 'string' && data.title.trim() ? data.title.trim() : undefined;
          if (!planMarkdown.trim()) {
            planMarkdown = this._planReviewProvider?.getPlan() || '';
          }
          if (!planMarkdown.trim()) {
            try {
              const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
              if (wsRoot) {
                const activePlanPath = path.join(wsRoot, '.exovon', 'plans', 'Implementation_Plan.md');
                if (fs.existsSync(activePlanPath)) {
                  planMarkdown = fs.readFileSync(activePlanPath, 'utf8');
                }
              }
            } catch {
              // ignore disk fallback failure
            }
          }
          PlanViewerProvider.createOrShow(this._context, planMarkdown, this._activeOrchestrator, planTitle);
          break;
        }

        case 'revertSandbox': {
          const initChkId = this._activeOrchestrator?.getInitialCheckpointId();
          if (this._activeOrchestrator && initChkId) {
            const res = await this._activeOrchestrator.rollbackToCheckpoint(initChkId);
            webviewView.webview.postMessage({
              type: 'agentLog',
              text: res.success ? `ACID Rollback: Reverted workspace to pre-run checkpoint.` : `Rollback failed: ${res.error}`,
              logType: res.success ? 'info' : 'warning'
            });
            if (res.success && res.restoredCheckpoint) {
              webviewView.webview.postMessage({
                type: 'checkpointRollbackComplete',
                checkpoint: res.restoredCheckpoint,
                checkpointId: res.restoredCheckpoint.id,
                text: `Restored files to pre-run state`
              });
            }
          } else if (this._activeOrchestrator) {
            const res = await this._activeOrchestrator.getFsTools().clearShadowWorkspace();
            webviewView.webview.postMessage({ type: 'agentLog', text: `${res}`, logType: 'info' });
          } else {
            // Even if no active orchestrator, we can instantiate a fresh tool just to clean
            const fsTools = new FileSystemTools();
            const res = await fsTools.clearShadowWorkspace();
            webviewView.webview.postMessage({ type: 'agentLog', text: `${res}`, logType: 'info' });
          }
          break;
        }

        case 'updateAutonomousMode': {
          const enabled = Boolean(data.value);
          const config = vscode.workspace.getConfiguration('exovonhub');
          await config.update('autonomousMode', enabled, vscode.ConfigurationTarget.Global);
          webviewView.webview.postMessage({ type: 'autonomousModeUpdated', value: enabled });
          vscode.window.showInformationMessage(
            `Exovon Command Policy: ${enabled ? 'Safe Auto (auto-runs non-sensitive commands; blocks destructive ones)' : 'Ask Permission for Terminal Commands'}`
          );
          break;
        }

        case 'openUrl': {
          if (data.url) {
            vscode.env.openExternal(vscode.Uri.parse(data.url));
          }
          break;
        }

        case 'login': {
          if (this._authService) {
            this._authService.login();
          }
          break;
        }

        case 'startDaemon': {
          const daemon = DaemonManager.getInstance();
          const success = await daemon.startDaemon(this._context);
          webviewView.webview.postMessage({ type: 'daemonStatus', isRunning: success });
          break;
        }

        case 'stopDaemon': {
          const daemon = DaemonManager.getInstance();
          daemon.stopDaemon();
          webviewView.webview.postMessage({ type: 'daemonStatus', isRunning: false });
          break;
        }

        case 'getDaemonStatus': {
          try {
            const daemon = DaemonManager.getInstance();
            const alive = await daemon.isAlive();
            webviewView.webview.postMessage({ type: 'daemonStatus', isRunning: alive });
          } catch {
            webviewView.webview.postMessage({ type: 'daemonStatus', isRunning: false });
          }
          break;
        }

        case 'getDaemonHealth': {
          try {
            const fetch = (await import('node-fetch')).default;
            const controller = new AbortController();
            const timeout = setTimeout(() => { controller.abort(); }, 3000);
            const res = await fetch('http://127.0.0.1:47990/v1/health', { signal: controller.signal as any });
            clearTimeout(timeout);
            
            if (res.ok) {
              const body = await res.json() as any;
              webviewView.webview.postMessage({ type: 'daemonHealth', health: body });
              webviewView.webview.postMessage({ type: 'daemonStatus', isRunning: true });
            } else {
              webviewView.webview.postMessage({ type: 'daemonHealth', health: null });
            }
          } catch (e) {
            webviewView.webview.postMessage({ type: 'daemonHealth', health: null });
          }
          break;
        }

        case 'getLocalModels': {
          try {
            const fetch = (await import('node-fetch')).default;
            const controller = new AbortController();
            const timeout = setTimeout(() => { controller.abort(); }, 8000);
            const res = await fetch('http://127.0.0.1:47990/v1/models', { signal: controller.signal as any });
            clearTimeout(timeout);
            
            if (res.ok) {
              const body = await res.json() as any;
              webviewView.webview.postMessage({ type: 'localModels', models: body.data || [] });
              webviewView.webview.postMessage({ type: 'daemonStatus', isRunning: true });
            } else {
              webviewView.webview.postMessage({ type: 'localModels', models: [] });
            }
          } catch (e) {
            webviewView.webview.postMessage({ type: 'localModels', models: [] });
          }
          break;
        }

        case 'setLocalLlmModelName': {
          if (data.model) {
            await vscode.workspace.getConfiguration('exovonhub').update('localLlmModelName', data.model, vscode.ConfigurationTarget.Global);
            const updatedModel = vscode.workspace.getConfiguration('exovonhub').get<string>('localLlmModelName');
            const preferredModel = vscode.workspace.getConfiguration('exovonhub').get<string>('preferredModel');
            webviewView.webview.postMessage({ type: 'settingsState', model: preferredModel, localLlmModelName: updatedModel });
            vscode.window.showInformationMessage(`Active Local Model set to ${data.model}`);
          }
          break;
        }

        case 'browseLocalModelsDirectory': {
          const uri = await vscode.window.showOpenDialog({
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: false,
            openLabel: 'Select Models Directory'
          });
          if (uri && uri[0]) {
            const fsPath = uri[0].fsPath;
            await vscode.workspace.getConfiguration('exovonhub').update('localModelsDirectory', fsPath, vscode.ConfigurationTarget.Global);
            vscode.window.showInformationMessage(`Models directory updated. Please restart the Local Engine for changes to take effect.`);
            webviewView.webview.postMessage({ type: 'settingsState', localModelsDirectory: fsPath });
          }
          break;
        }

        case 'setLocalModelsDirectory': {
          if (data.directory !== undefined) {
            await vscode.workspace.getConfiguration('exovonhub').update('localModelsDirectory', data.directory, vscode.ConfigurationTarget.Global);
            vscode.window.showInformationMessage(`Models directory updated. Please restart the Local Engine for changes to take effect.`);
          }
          break;
        }

        case 'searchHuggingFace': {
          if (data.query) {
            try {
              const fetch = (await import('node-fetch')).default;
              const controller = new AbortController();
              const timeout = setTimeout(() => { controller.abort(); }, 8000);
              const res = await fetch(`http://127.0.0.1:47990/v1/models/search?q=${encodeURIComponent(data.query)}`, { signal: controller.signal as any });
              clearTimeout(timeout);

              if (res.ok) {
                const body = await res.json() as any;
                webviewView.webview.postMessage({ type: 'hfSearchResults', results: body.results || [] });
              } else {
                vscode.window.showErrorMessage('Failed to search Hugging Face models.');
              }
            } catch (e: any) {
              vscode.window.showErrorMessage(`Search error: ${e.message}`);
            }
          }
          break;
        }

        case 'downloadLocalModel': {
          if (data.url && data.filename) {
            try {
              const daemon = DaemonManager.getInstance();
              if (!daemon.isRunning()) {
                vscode.window.showErrorMessage('Please start the Local Engine first to download models.');
                break;
              }
              vscode.window.showInformationMessage(`Starting download for ${data.filename}... Check the terminal for progress if attached.`);
              const fetch = (await import('node-fetch')).default;
              
              const downloadPayload: any = { url: data.url, filename: data.filename };
              if ((data.repo_id ?? data.repoId) !== undefined) downloadPayload.repo_id = data.repo_id ?? data.repoId;
              if ((data.pipeline_tag ?? data.pipelineTag) !== undefined) downloadPayload.pipeline_tag = data.pipeline_tag ?? data.pipelineTag;
              if (data.tags !== undefined) downloadPayload.tags = data.tags;
              if ((data.modality_hint ?? data.modalityHint) !== undefined) downloadPayload.modality_hint = data.modality_hint ?? data.modalityHint;
              if ((data.component_role ?? data.componentRole) !== undefined) downloadPayload.component_role = data.component_role ?? data.componentRole;

              fetch('http://127.0.0.1:47990/v1/models/download', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(downloadPayload)
              })
              .then(async (res) => {
                if (res.ok) {
                  const body = await res.json() as any;
                  vscode.window.showInformationMessage(`Successfully downloaded ${data.filename} to ${body.path}`);
                  // Refresh models
                  this.postMessage({ command: 'getLocalModels' });
                } else {
                  vscode.window.showErrorMessage(`Failed to download ${data.filename}`);
                }
              })
              .catch((e: any) => {
                vscode.window.showErrorMessage(`Download error: ${e.message}`);
              });
            } catch (e: any) {
              vscode.window.showErrorMessage(`Download setup error: ${e.message}`);
            }
          }
          break;
        }

        case 'installSGLang': {
          vscode.window.showInformationMessage('Starting SGLang installation... This may take a few minutes.');
          try {
            const fetch = (await import('node-fetch')).default;
            const res = await fetch('http://127.0.0.1:47990/v1/system/install_sglang', {
              method: 'POST'
            });
            const body = await res.json() as any;
            if (res.ok) {
              vscode.window.showInformationMessage(`SGLang Installation: ${body.message}`);
            } else {
              vscode.window.showErrorMessage(`SGLang Installation failed: ${body.message}`);
            }
          } catch (e: any) {
             vscode.window.showErrorMessage(`Failed to connect to daemon: ${e.message}`);
          }
          break;
        }

        case 'pasteAuthToken': {
          vscode.commands.executeCommand('exovon.pasteAuthToken');
          break;
        }

        case 'checkAuth': {
          if (this._authService) {
            const token = this._authService.getToken();
            this.postMessage({ type: 'authStateChanged', loggedIn: !!token });
          }
          break;
        }

        case 'fetchQuota': {
          if (this._authService) {
            const token = this._authService.getToken();
            if (token) {
              const config = vscode.workspace.getConfiguration('exovon');
              const gatewayUrl = config.get<string>('apiGatewayUrl') || 'https://exovon.in';
              fetch(`${gatewayUrl}/api/user/quota`, {
                headers: { 'Authorization': `Bearer ${token}` }
              })
                .then(res => res.json())
                .then(data => {
                  this.postMessage({ type: 'quotaInfo', data });
                })
                .catch(err => {
                  console.error('Failed to fetch quota:', err);
                });
            }
          }
          break;
        }

        case 'logout': {
          if (this._authService) {
            this._authService.logout();
          }
          break;
        }

        case 'openTurnFileDiff': {
          const file = data.file;
          if (file?.beforePath && file?.afterPath) {
            const label = file.baseName || path.basename(String(file.relativePath || 'file'));
            const beforeUri = vscode.Uri.file(String(file.beforePath));
            const afterUri = vscode.Uri.file(String(file.afterPath));
            vscode.commands.executeCommand(
              'vscode.diff',
              beforeUri,
              afterUri,
              `${label} (Turn Changes: +${file.addedLines ?? 0} -${file.deletedLines ?? 0})`,
              { preview: false, preserveFocus: false },
            );
          }
          break;
        }

        case 'reviewTurnDiffs': {
          const files = Array.isArray(data.files) ? data.files : [];
          if (files.length > 0) {
            const first = files[0];
            if (first?.beforePath && first?.afterPath) {
              const label = first.baseName || path.basename(String(first.relativePath || 'file'));
              vscode.commands.executeCommand(
                'vscode.diff',
                vscode.Uri.file(String(first.beforePath)),
                vscode.Uri.file(String(first.afterPath)),
                `${label} (Turn Changes: +${first.addedLines ?? 0} -${first.deletedLines ?? 0})`,
                { preview: false, preserveFocus: false },
              );
            }
          }
          break;
        }

        case 'openTaskFile': {
          const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
          if (wsRoot) {
            const target = data.filePath
              ? (path.isAbsolute(data.filePath) ? data.filePath : path.resolve(wsRoot, data.filePath))
              : resolveTaskFilePath(wsRoot).fullPath;
            if (fs.existsSync(target)) {
              const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(target));
              await vscode.window.showTextDocument(doc, { preview: false, viewColumn: vscode.ViewColumn.One });
            }
          }
          break;
        }

        case 'openFile': {
          const rawTarget = data.path || data.filePath;
          if (rawTarget) {
            const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
            const fullPath = path.isAbsolute(rawTarget) ? rawTarget : path.resolve(workspaceRoot, rawTarget);
            const fileUri = vscode.Uri.file(fullPath);
            const lowerPath = fullPath.toLowerCase();

            if (!data.edit && !data.lineInfo && !data.startLine && (lowerPath.endsWith('.md') || lowerPath.endsWith('.markdown'))) {
              try {
                const mdExt = vscode.extensions.getExtension('vscode.markdown-language-features');
                if (mdExt && !mdExt.isActive) {
                  mdExt.activate();
                }
              } catch (e) {
                console.warn('[Astrolabe] Failed to activate markdown extension:', e);
              }

              vscode.commands.executeCommand('vscode.openWith', fileUri, 'vscode.markdown.preview.editor', {
                viewColumn: vscode.ViewColumn.One,
                preview: false
              }).then(undefined, () => {
                vscode.commands.executeCommand('markdown.showPreview', fileUri).then(undefined, () => {
                  openAndHighlightEditorBlock({
                    filePath: fullPath,
                    startLine: data.startLine,
                    endLine: data.endLine,
                    lineInfo: data.lineInfo,
                    isEdit: Boolean(data.edit),
                    preserveFocus: false,
                    autoClearMs: 10000,
                  });
                });
              });
              break;
            }

            if (/\.(png|jpe?g|gif|webp|svg|ico|bmp|pdf|mp4|webm|avi|mov|mkv)$/i.test(lowerPath)) {
              vscode.commands.executeCommand('vscode.open', fileUri, { preview: false }).then(undefined, (err) => {
                console.warn('[Astrolabe] vscode.open media failed:', err);
                vscode.window.showErrorMessage(`Failed to open media: ${rawTarget}`);
              });
              break;
            }

            try {
              const opened = await openAndHighlightEditorBlock({
                filePath: fullPath,
                startLine: data.startLine,
                endLine: data.endLine,
                lineInfo: data.lineInfo,
                isEdit: Boolean(data.edit),
                preserveFocus: false,
                autoClearMs: 10000,
              });
              if (!opened) {
                vscode.commands.executeCommand('vscode.open', fileUri).then(undefined, () => {
                  vscode.window.showErrorMessage(`Failed to open file: ${rawTarget}`);
                });
              }
            } catch {
              vscode.commands.executeCommand('vscode.open', fileUri).then(undefined, () => {
                vscode.window.showErrorMessage(`Failed to open file: ${rawTarget}`);
              });
            }
          }
          break;
        }

        case 'openBrowserPreview': {
          if (data.url) {
            void BrowserDriverService.getInstance().openOrNavigate(String(data.url), { preserveFocus: false });
          }
          break;
        }

        case 'readImageAsBase64': {
          if (data.path) {
            try {
              let cleanPath = data.path;
              if (cleanPath.startsWith('file://')) {
                cleanPath = decodeURIComponent(cleanPath.replace(/^file:\/\//, ''));
              }
              const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
              const fullPath = path.isAbsolute(cleanPath) ? cleanPath : path.resolve(workspaceRoot, cleanPath);
              if (fs.existsSync(fullPath)) {
                const ext = path.extname(fullPath).toLowerCase().replace('.', '');
                const mime = ext === 'png' ? 'image/png' : ext === 'svg' ? 'image/svg+xml' : ext === 'webp' ? 'image/webp' : ext === 'gif' ? 'image/gif' : 'image/jpeg';
                const buffer = fs.readFileSync(fullPath);
                const dataUrl = `data:${mime};base64,${buffer.toString('base64')}`;
                webviewView.webview.postMessage({ 
                  type: 'imageAttachedFromDisk', 
                  dataUrl, 
                  filename: path.basename(fullPath) 
                });
              }
            } catch (err: any) {
              console.warn('[Astrolabe] Failed to read image as base64:', err);
            }
          }
          break;
        }

        case 'showNotification': {
          if (data.type === 'error') {
            vscode.window.showErrorMessage(data.message);
          } else if (data.type === 'warning') {
            vscode.window.showWarningMessage(data.message);
          } else {
            vscode.window.showInformationMessage(data.message);
          }
          break;
        }

        case 'getChatThreads': {
          if (this._brainCoordinator) {
             const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
             const threads = this._brainCoordinator.getChatThreads(workspaceRoot);
             webviewView.webview.postMessage({ type: 'chatThreadsLoaded', threads, workspaceRoot });
          }
          break;
        }

        case 'createNewThread': {
          if (this._brainCoordinator) {
             const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
             const threadId = this._brainCoordinator.createNewThread(workspaceRoot);
             webviewView.webview.postMessage({ type: 'newThreadCreated', threadId });
             const threads = this._brainCoordinator.getChatThreads(workspaceRoot);
             webviewView.webview.postMessage({ type: 'chatThreadsLoaded', threads, workspaceRoot });
          }
          break;
        }

        case 'requestDeleteChatThread': {
          if (this._brainCoordinator && data.threadId) {
             vscode.window.showWarningMessage('Are you sure you want to delete this chat?', { modal: true }, 'Yes', 'No').then(selection => {
                if (selection === 'Yes') {
                    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
                    this._brainCoordinator!.deleteChatThread(data.threadId);
                    webviewView.webview.postMessage({ type: 'threadDeleted', threadId: data.threadId });
                    const threads = this._brainCoordinator!.getChatThreads(workspaceRoot);
                    webviewView.webview.postMessage({ type: 'chatThreadsLoaded', threads, workspaceRoot });
                }
             });
          }
          break;
        }

        case 'renameChatThread': {
          if (this._brainCoordinator && data.threadId && data.title) {
            const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
            this._brainCoordinator.renameChatThread(data.threadId, data.title);
            const threads = this._brainCoordinator.getChatThreads(workspaceRoot);
            webviewView.webview.postMessage({ type: 'chatThreadsLoaded', threads, workspaceRoot });
          }
          break;
        }

        case 'clearAllChatThreads': {
          if (this._brainCoordinator) {
            const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
            vscode.window.showWarningMessage('Are you sure you want to delete chat history for this workspace?', { modal: true }, 'Yes, Delete', 'Cancel').then(selection => {
              if (selection === 'Yes, Delete') {
                this._brainCoordinator!.clearAllChatThreads(workspaceRoot);
                const newThreadId = this._brainCoordinator!.createNewThread(workspaceRoot);
                const threads = this._brainCoordinator!.getChatThreads(workspaceRoot);
                webviewView.webview.postMessage({ type: 'chatThreadsLoaded', threads, workspaceRoot });
                webviewView.webview.postMessage({ type: 'newThreadCreated', threadId: newThreadId });
                vscode.window.showInformationMessage('Workspace chat history cleared.');
              }
            });
          }
          break;
        }

        case 'exportChatThread': {
          if (this._brainCoordinator && data.threadId) {
            const messages = this._brainCoordinator.loadChatThread(data.threadId);
            const thread = this._brainCoordinator.getChatThreads().find(t => t.id === data.threadId);
            const title = thread?.title || 'Chat';
            let markdown = `# ${title}\n\n*Exported on ${new Date().toLocaleString()}*\n\n---\n\n`;
            for (const msg of messages) {
              const sender = msg.sender === 'user' ? 'User' : 'Astrolabe Agent';
              markdown += `### ${sender} (${msg.timestamp || ''})\n\n${msg.text || ''}\n\n`;
              if (msg.toolCalls && msg.toolCalls.length > 0) {
                markdown += `> **Tools Used**: ${msg.toolCalls.map((tc: any) => tc.name).join(', ')}\n\n`;
              }
              markdown += `---\n\n`;
            }
            vscode.env.clipboard.writeText(markdown);
            vscode.window.showInformationMessage(`Chat "${title}" copied to clipboard as Markdown!`);
          }
          break;
        }

        case 'loadChatThread': {
          if (this._brainCoordinator && data.threadId) {
            const rawMessages = this._brainCoordinator.loadChatThread(data.threadId);
            const messages = Array.isArray(rawMessages)
              ? rawMessages.map((msg: any) => {
                  let savedPath = msg?.savedPath;
                  if ((!savedPath || typeof savedPath !== 'string') && typeof msg?.text === 'string') {
                    const savedMatch = msg.text.match(/\*?Saved to:?\s*`?(\/[^\n`*]+\.(?:png|jpe?g|webp|gif|mp4|webm|mov|mkv|avi))`?\*?/i);
                    if (savedMatch?.[1]) {
                      savedPath = savedMatch[1].trim();
                    }
                  }
                  if (savedPath && typeof savedPath === 'string' && fs.existsSync(savedPath)) {
                    this._ensureResourceRoot(webviewView.webview, path.dirname(savedPath));
                    const isVid = msg.generatedMediaType === 'video' || /\.(mp4|webm|mov|mkv|avi)$/i.test(savedPath);
                    const refreshedUrl = webviewView.webview.asWebviewUri(vscode.Uri.file(savedPath)).toString();
                    return {
                      ...msg,
                      savedPath,
                      generatedMediaType: isVid ? 'video' : (msg.generatedMediaType || 'image'),
                      generatedMediaUrl: refreshedUrl
                    };
                  }
                  return msg;
                })
              : rawMessages;
            webviewView.webview.postMessage({
              type: 'chatHistoryLoaded',
              messages,
              threadId: data.threadId
            });
          }
          break;
        }

        case 'installAgent': {
          vscode.window.showInformationMessage(`Agent ${data.agentId} installed successfully!`);
          break;
        }

        case 'saveChatMessage': {
          if (this._brainCoordinator && data.threadId && data.message) {
            this._brainCoordinator.saveChatMessage(data.threadId, data.message);
          }
          break;
        }

        case 'deleteChatMessage': {
          if (this._brainCoordinator && data.threadId && data.messageId) {
            this._brainCoordinator.deleteChatMessage(data.threadId, data.messageId);
          }
          break;
        }

        case 'updateModelReasoning': {
          const targetModelId = data.modelId || data.model;
          if (targetModelId) {
            const existing = getModelPreference(targetModelId) || {};
            const updated = saveModelPreference(targetModelId, {
              ...existing,
              ...(data.reasoningMode !== undefined ? { reasoningMode: data.reasoningMode } : {}),
              ...(data.reasoningEffort !== undefined ? { reasoningEffort: data.reasoningEffort } : {}),
            });
            webviewView.webview.postMessage({
              type: 'modelPreferencesUpdated',
              modelPreferences: updated,
              savedModelId: targetModelId,
            });
          }
          break;
        }

        case 'searchAtMentionFiles': {
          const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
          const items = await searchAtMentionCandidates(
            String(data.query || ''),
            workspaceRoot,
            async () => {
              const uris = await vscode.workspace.findFiles(
                '**/*',
                '**/{node_modules,.git,dist,out,target,build,.next,.venv}/**',
                1000,
              );
              return uris.map((u) => vscode.workspace.asRelativePath(u, false));
            },
          );
          webviewView.webview.postMessage({
            type: 'atMentionFilesResult',
            requestId: data.requestId,
            query: String(data.query || ''),
            items,
          });
          break;
        }

        case 'browseContextFiles': {
          const uris = await vscode.window.showOpenDialog({
            canSelectMany: true,
            canSelectFiles: true,
            canSelectFolders: false,
            openLabel: 'Tag File Context',
          });
          if (uris && uris.length > 0) {
            const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
            const files = uris.map((u) => {
              const fsPath = u.fsPath;
              const isInsideWorkspace =
                workspaceRoot &&
                (fsPath === workspaceRoot || fsPath.startsWith(workspaceRoot + path.sep));
              const displayName = isInsideWorkspace
                ? vscode.workspace.asRelativePath(u, false)
                : fsPath;
              return {
                name: displayName,
                path: fsPath,
                type: 'file',
              };
            });
            webviewView.webview.postMessage({
              type: 'contextFilesPicked',
              files,
            });
          }
          break;
        }

        case 'refreshSkills': {
          const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
          const skillsSnapshot = discoverSkillsSnapshot(workspaceRoot);
          webviewView.webview.postMessage({
            type: 'skillsUpdated',
            discoveredSkills: skillsSnapshot.skills,
            taskChecklist: (() => {
              const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
              const snap = readActiveTaskChecklist(wsRoot);
              return snap ? { tasks: snap.tasks, taskFilePath: snap.relativePath } : null;
            })(),
            agentsMdDocs: skillsSnapshot.agentsMdDocs.map(({ scope, filePath, relativePath }) => ({
              scope,
              filePath,
              relativePath,
            })),
          });
          break;
        }

        case 'createSkillTemplate': {
          const rawName = await vscode.window.showInputBox({
            prompt: 'Enter a kebab-case skill name (e.g. react-performance, api-security)',
            placeHolder: 'my-skill',
            validateInput: (value) => (value && value.trim().length > 0 ? null : 'Skill name is required'),
          });
          if (!rawName) break;
          const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
          const created = scaffoldSkillFile(workspaceRoot || undefined, rawName);
          const doc = await vscode.workspace.openTextDocument(created.skillFilePath);
          await vscode.window.showTextDocument(doc, { preview: false });

          const refreshed = discoverSkillsSnapshot(workspaceRoot);
          webviewView.webview.postMessage({
            type: 'skillsUpdated',
            discoveredSkills: refreshed.skills,
            agentsMdDocs: refreshed.agentsMdDocs.map(({ scope, filePath, relativePath }) => ({
              scope,
              filePath,
              relativePath,
            })),
            createdSkillId: created.id,
          });
          break;
        }
      }
    });

    // Send active editor updates to webview
    this._editorDisposable = vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (webviewView) {
        const fileName = (editor && !this.isInternalOrExcludedFile(editor.document.fileName))
          ? path.basename(editor.document.fileName)
          : '';
        webviewView.webview.postMessage({
          type: 'activeEditorChanged',
          fileName
        });
      }
    });

    if (vscode.window.activeTextEditor && webviewView) {
      const fileName = !this.isInternalOrExcludedFile(vscode.window.activeTextEditor.document.fileName)
        ? path.basename(vscode.window.activeTextEditor.document.fileName)
        : '';
      webviewView.webview.postMessage({
        type: 'activeEditorChanged',
        fileName
      });
    }
  }

  private isInternalOrExcludedFile(filePath?: string): boolean {
    if (!filePath) return true;
    const normalized = filePath.replace(/\\/g, '/');
    return (
      normalized.includes('/.exovon/') ||
      normalized.includes('/.exovon-shadow/') ||
      normalized.includes('/.git/') ||
      normalized.includes('/.vscode/') ||
      normalized.includes('/node_modules/') ||
      normalized.endsWith('/sessions.json') ||
      normalized.endsWith('sessions.json') ||
      normalized.endsWith('.exovon_brain.db') ||
      normalized.includes('/dist/') ||
      normalized.includes('/build/') ||
      normalized.includes('/out/') ||
      normalized.startsWith('extension-output-') ||
      normalized.startsWith('output:')
    );
  }

  public async commitShadowFile(filePath: string) {
    if (this._activeOrchestrator) {
      const res = await this._activeOrchestrator.getFsTools().commitShadowFile(filePath);
      this._view?.webview.postMessage({ type: 'agentLog', text: `Committed sandboxed changes: ${res}`, logType: 'success' });
      // Notify webview to remove it from the list
      this._view?.webview.postMessage({ type: 'speculativeDiffResolved', filePath });
    }
  }

  public async revertShadowFile(filePath: string) {
    if (this._activeOrchestrator) {
      const res = await this._activeOrchestrator.getFsTools().revertShadowFile(filePath);
      this._view?.webview.postMessage({ type: 'agentLog', text: `Reverted sandbox changes: ${res}`, logType: 'warning' });
      // Notify webview to remove it from the list
      this._view?.webview.postMessage({ type: 'speculativeDiffResolved', filePath });
    }
  }

  private _ensureResourceRoot(webview: vscode.Webview, dirPath: string) {
    try {
      const existing = webview.options.localResourceRoots || [];
      const targetUri = vscode.Uri.file(dirPath);
      const alreadyAllowed = existing.some(
        (uri) => targetUri.fsPath === uri.fsPath || targetUri.fsPath.startsWith(uri.fsPath + path.sep)
      );
      if (!alreadyAllowed) {
        webview.options = {
          ...webview.options,
          localResourceRoots: [...existing, targetUri]
        };
      }
    } catch {
      // Ignore invalid URI updates
    }
  }

  private _editorDisposable?: vscode.Disposable;

  private _getHtmlForWebview(webview: vscode.Webview): string {
    const htmlPath = vscode.Uri.joinPath(this._context.extensionUri, 'webview-ui', 'dist', 'index.html');
    let htmlContent = '';
    
    try {
      htmlContent = fs.readFileSync(htmlPath.fsPath, 'utf8');
    } catch (e) {
      return `<!DOCTYPE html>
      <html>
        <head>
          <meta charset="UTF-8">
          <style>
            body { font-family: sans-serif; padding: 24px; color: var(--vscode-editor-foreground, #cccccc); background: var(--vscode-editor-background, #121212); text-align: center; }
            .card { border: 1px dashed #333333; padding: 24px; border-radius: 12px; max-width: 320px; margin: 40px auto; }
            .btn { background: #5856d6; color: white; border: none; padding: 8px 16px; border-radius: 6px; font-weight: bold; cursor: pointer; }
            code { background: #222222; padding: 2px 6px; border-radius: 4px; font-family: monospace; }
          </style>
        </head>
        <body>
          <div class="card">
            <h3 style="color:#8b5cf6;">Exovon Hub UI Not Built</h3>
            <p style="font-size:12px; line-height:1.5; color:#888888;">The React compiled assets were not found under <code>webview-ui/dist</code>.</p>
            <p style="font-size:12px; margin-bottom: 20px; color:#888888;">Please execute compile scripts in the root project directory:</p>
            <p><code>npm run compile</code></p>
          </div>
        </body>
      </html>`;
    }

    const baseUri = vscode.Uri.joinPath(this._context.extensionUri, 'webview-ui', 'dist');

    // Rewrite all attributes starting with absolute or relative paths like src="/assets/index.js" or href="./assets/index.css"
    // to their corresponding webview-safe URIs and append a cache-buster
    const cacheBuster = `?v=${Date.now()}`;
    let webviewHtml = htmlContent.replace(
      /(href|src)="(?:\.\/|\/)?(assets\/[^"]+|favicon\.svg[^"]*)"/g,
      (match, attr, assetPath) => {
        const assetUri = vscode.Uri.joinPath(baseUri, assetPath);
        const webviewUri = webview.asWebviewUri(assetUri);
        return `${attr}="${webviewUri}${cacheBuster}"`;
      }
    );

    // Strip crossorigin attributes which can cause load blocks in Webviews due to protocol restrictions
    webviewHtml = webviewHtml.replace(/\scrossorigin(="")?/g, '');

    // Inject compatible CSP meta tag (allows locally bundled .woff2 fonts from webview.cspSource)
    const cspMeta = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource} data:; script-src ${webview.cspSource} 'unsafe-inline'; img-src ${webview.cspSource} https: data: blob:; media-src ${webview.cspSource} https: data: blob:; connect-src ${webview.cspSource} https:;">`;
    webviewHtml = webviewHtml.replace('<head>', `<head>\n    ${cspMeta}`);

    return webviewHtml;
  }
}
