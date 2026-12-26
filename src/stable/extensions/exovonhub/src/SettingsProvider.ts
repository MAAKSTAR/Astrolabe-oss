import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as cp from 'child_process';
import { AppUpdateService } from './agent/AppUpdateService';
import { LlamaUpdateService } from './agent/LlamaUpdateService';
import { RuntimeManagerService } from './agent/RuntimeManagerService';
import {
  buildDaemonLoadPayload,
  getModelPreference,
  loadAllModelPreferences,
  saveModelPreference
} from './agent/ModelPreferencesStore';
import { discoverSkillsSnapshot, scaffoldSkillFile } from './agent/skillsRegistry';

export class SettingsProvider {
  public static readonly viewType = 'exovonhubSettings';
  public static currentPanel: SettingsProvider | undefined;

  private readonly _panel: vscode.WebviewPanel;
  private readonly _context: vscode.ExtensionContext;
  private _disposables: vscode.Disposable[] = [];

  public static createOrShow(context: vscode.ExtensionContext) {
    if (SettingsProvider.currentPanel) {
      SettingsProvider.currentPanel._panel.reveal();
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      SettingsProvider.viewType,
      'Astrolabe Settings',
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'webview-ui', 'dist')],
        retainContextWhenHidden: true
      }
    );

    SettingsProvider.currentPanel = new SettingsProvider(panel, context);

    // Detach into dedicated auxiliary window immediately so Settings opens in its own window
    let moved = false;
    const moveListener = panel.onDidChangeViewState((e) => {
      if (e.webviewPanel.active && !moved) {
        moved = true;
        moveListener.dispose();
        vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow').then(
          () => {},
          (err) => console.warn('[SettingsProvider] moveEditorToNewWindow failed:', err)
        );
      }
    });

    const fallbackTimer = setTimeout(() => {
      if (!moved) {
        moved = true;
        moveListener.dispose();
        try {
          vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');
        } catch (_) {}
      }
    }, 150);

    panel.onDidDispose(() => {
      moveListener.dispose();
      clearTimeout(fallbackTimer);
    });
  }

  private constructor(panel: vscode.WebviewPanel, context: vscode.ExtensionContext) {
    this._panel = panel;
    this._context = context;

    this._update();

    this._panel.onDidDispose(() => this.dispose(), null, this._disposables);

    const llamaUpdateService = LlamaUpdateService.initialize(this._context);
    this._disposables.push(
      llamaUpdateService.onStateChange((state) => {
        try {
          this._panel.webview.postMessage({
            type: 'llamaUpdateStatus',
            ...state,
          });
        } catch {
          // Ignore disposed panel post errors
        }
      })
    );

    const runtimeManagerService = RuntimeManagerService.initialize(this._context);
    this._disposables.push(
      runtimeManagerService.onStateChange((state) => {
        try {
          this._panel.webview.postMessage({
            type: 'runtimesState',
            ...state,
          });
        } catch {
          // Ignore disposed panel post errors
        }
      })
    );

    this._panel.webview.onDidReceiveMessage(
      async (data) => {
        switch (data.command) {
          case 'getWorkspaceInfo': {
            // Need to pass isLoggedIn and tokenQuota
            // For now, ask sidebar provider or service to provide it, 
            // or just trigger the sidebar provider's logic
            vscode.commands.executeCommand('exovonhub.triggerSettingsState');
            break;
          }
          case 'getSettingsState': {
            const config = vscode.workspace.getConfiguration('exovonhub');
            const { DEFAULT_LOCAL_SYSTEM_PROMPT } = require('./agent/prompts');
            const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
            const skillsSnapshot = discoverSkillsSnapshot(workspaceRoot);
            this._panel.webview.postMessage({ 
              type: 'settingsState', 
              model: config.get<string>('preferredModel') || 'Qwen/Qwen3-235B-A22B-Instruct-2507',
              localModelsDirectory: config.get<string>('localModelsDirectory') || '',
              localLlmModelName: config.get<string>('localLlmModelName') || '',
              inlineGhostModel: config.get<string>('inlineGhostModel') || '',
              enableGhostText: config.get<boolean>('enableGhostText', true),
              autonomousMode: config.get<boolean>('autonomousMode', false),
              enableSubAgents: config.get<boolean>('enableSubAgents', true),
              maxSubAgents: config.get<number>('maxSubAgents', 2),
              systemConstitution: config.get<string>('systemConstitution', ''),
              taskCompletionSounds: config.get<boolean>('taskCompletionSounds', true),
              desktopNotifications: config.get<boolean>('desktopNotifications', false),
              verboseThinkingLogs: config.get<boolean>('verboseThinkingLogs', true),
              chatTheme: config.get<string>('chatTheme', 'glass'),
              codeBlockFontSize: config.get<number>('codeBlockFontSize', 13),
              microAnimations: config.get<boolean>('microAnimations', true),
              localModelSystemPrompt: config.get<string>('localModelSystemPrompt') || DEFAULT_LOCAL_SYSTEM_PROMPT,
              huggingFaceToken: config.get<string>('huggingFaceToken') || '',
              useHfMirror: config.get<boolean>('useHfMirror', false),
              searchProvider: config.get<string>('searchProvider') || 'tavily',
              tavilyApiKey: config.get<string>('tavilyApiKey') || '',
              firesearchApiKey: config.get<string>('firesearchApiKey') || '',
              tinyfishApiKey: config.get<string>('tinyfishApiKey') || '',
              browserEngine: config.get<string>('browserEngine') || 'headless',
              modelPreferences: loadAllModelPreferences(),
              discoveredSkills: skillsSnapshot.skills,
              agentsMdDocs: skillsSnapshot.agentsMdDocs.map(({ scope, filePath, relativePath }) => ({
                scope,
                filePath,
                relativePath,
              })),
            });
            break;
          }
          case 'updateSearchConfig': {
            try {
              const config = vscode.workspace.getConfiguration('exovonhub');
              if (data.provider !== undefined) {
                await config.update('searchProvider', data.provider, vscode.ConfigurationTarget.Global);
              }
              if (data.tavilyApiKey !== undefined) {
                await config.update('tavilyApiKey', data.tavilyApiKey, vscode.ConfigurationTarget.Global);
              }
              if (data.firesearchApiKey !== undefined) {
                await config.update('firesearchApiKey', data.firesearchApiKey, vscode.ConfigurationTarget.Global);
              }
              if (data.tinyfishApiKey !== undefined) {
                await config.update('tinyfishApiKey', data.tinyfishApiKey, vscode.ConfigurationTarget.Global);
              }
              if (data.browserEngine !== undefined) {
                await config.update('browserEngine', data.browserEngine, vscode.ConfigurationTarget.Global);
              }
              this._panel.webview.postMessage({
                type: 'settingsState',
                searchProvider: config.get<string>('searchProvider') || 'tavily',
                tavilyApiKey: config.get<string>('tavilyApiKey') || '',
                firesearchApiKey: config.get<string>('firesearchApiKey') || '',
                tinyfishApiKey: config.get<string>('tinyfishApiKey') || '',
                browserEngine: config.get<string>('browserEngine') || 'headless'
              });
              if (data.showNotification !== false) {
                vscode.window.showInformationMessage('Agent Web Search configuration saved.');
              }
            } catch (err: any) {
              vscode.window.showErrorMessage(`Failed to save web search settings: ${err.message}`);
            }
            break;
          }
          case 'setInlineGhostModel': {
            const config = vscode.workspace.getConfiguration('exovonhub');
            await config.update('inlineGhostModel', data.model, vscode.ConfigurationTarget.Global);
            vscode.window.showInformationMessage(`Inline Ghost Model set to: ${path.basename(data.model)}`);
            
            try {
              const fetch = (await import('node-fetch')).default;
              await fetch('http://127.0.0.1:47990/v1/models/load', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model_path: data.model })
              });
            } catch {}

            try {
              const { EngineStatusBarManager } = require('./agent/EngineStatusBarManager');
              EngineStatusBarManager.getInstance()?.checkHealth();
            } catch {}
            this._panel.webview.postMessage({ type: 'inlineGhostModelUpdated', model: data.model });
            break;
          }
          case 'toggleGhostText': {
            const config = vscode.workspace.getConfiguration('exovonhub');
            const current = config.get<boolean>('enableGhostText', true);
            const next = data.enabled !== undefined ? data.enabled : !current;
            await config.update('enableGhostText', next, vscode.ConfigurationTarget.Global);
            vscode.window.showInformationMessage(`Inline Ghost Autocomplete is now ${next ? 'Enabled' : 'Disabled'}.`);
            try {
              const { EngineStatusBarManager } = require('./agent/EngineStatusBarManager');
              EngineStatusBarManager.getInstance()?.updateDisplay();
            } catch {}
            this._panel.webview.postMessage({ type: 'ghostTextToggled', enabled: next });
            break;
          }
          case 'startDaemon': {
            const { DaemonManager } = require('./agent/DaemonManager');
            const daemon = DaemonManager.getInstance();
            const success = await daemon.startDaemon(this._context);
            this._panel.webview.postMessage({ type: 'daemonStatus', isRunning: success });
            break;
          }
          case 'stopDaemon': {
            const { DaemonManager } = require('./agent/DaemonManager');
            const daemon = DaemonManager.getInstance();
            daemon.stopDaemon();
            this._panel.webview.postMessage({ type: 'daemonStatus', isRunning: false });
            break;
          }
          case 'getDaemonStatus': {
            try {
              const { DaemonManager } = require('./agent/DaemonManager');
              const daemon = DaemonManager.getInstance();
              const alive = await daemon.isAlive();
              this._panel.webview.postMessage({ type: 'daemonStatus', isRunning: alive });
            } catch {
              this._panel.webview.postMessage({ type: 'daemonStatus', isRunning: false });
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
                this._panel.webview.postMessage({ type: 'daemonHealth', health: body });
                this._panel.webview.postMessage({ type: 'daemonStatus', isRunning: true });
              } else {
                this._panel.webview.postMessage({ type: 'daemonHealth', health: null });
              }
            } catch (e) {
              this._panel.webview.postMessage({ type: 'daemonHealth', health: null });
            }
            break;
          }
          case 'getLocalModels': {
            await this._refreshLocalModels();
            break;
          }
          case 'getActiveDownloads': {
            try {
              const fetch = (await import('node-fetch')).default;
              const res = await fetch('http://127.0.0.1:47990/v1/models/downloads');
              if (res.ok) {
                const body = await res.json() as any;
                this._panel.webview.postMessage({ type: 'activeDownloads', downloads: body.downloads || [] });
              }
            } catch (e) {
              // Fail silently for polling
            }
            break;
          }
          case 'setActiveModel':
          case 'setLocalLlmModelName': {
            if (data.model) {
              await vscode.workspace.getConfiguration('exovonhub').update('localLlmModelName', data.model, vscode.ConfigurationTarget.Global);
              const updatedModel = vscode.workspace.getConfiguration('exovonhub').get<string>('localLlmModelName');
              const preferredModel = vscode.workspace.getConfiguration('exovonhub').get<string>('preferredModel');
              this._panel.webview.postMessage({ type: 'settingsState', model: preferredModel, localLlmModelName: updatedModel });
              vscode.window.showInformationMessage(`Active Local Model set to ${data.model}`);
              if (data.openChat) {
                try {
                  vscode.commands.executeCommand('exovonhub.openSidebar');
                } catch {}
              }
            }
            break;
          }
          case 'browseLocalModelsDirectory': {
            try {
              const uri = await vscode.window.showOpenDialog({
                canSelectFiles: false,
                canSelectFolders: true,
                canSelectMany: false,
                openLabel: 'Select Models Directory'
              });
              if (uri && uri[0]) {
                const fsPath = uri[0].fsPath;
                await vscode.workspace.getConfiguration('exovonhub').update('localModelsDirectory', fsPath, vscode.ConfigurationTarget.Global);
                
                const { DaemonManager } = require('./agent/DaemonManager');
                const daemon = DaemonManager.getInstance();
                if (daemon.isRunning()) {
                  daemon.stopDaemon();
                  await daemon.startDaemon(this._context);
                  vscode.window.showInformationMessage(`Models directory updated to ${fsPath} and Engine restarted.`);
                  this._panel.webview.postMessage({ type: 'daemonStatus', isRunning: true });
                } else {
                  vscode.window.showInformationMessage(`Models directory updated to ${fsPath}. Start the Local Engine to see models.`);
                }
                this._panel.webview.postMessage({ type: 'settingsState', localModelsDirectory: fsPath });
              }
            } catch (err: any) {
              vscode.window.showErrorMessage(`Failed to update directory: ${err.message}`);
            }
            break;
          }
          case 'openFolder':
          case 'revealInOS': {
            try {
              let targetPath = (data && data.path) || vscode.workspace.getConfiguration('exovonhub').get<string>('localModelsDirectory') || '';
              if (targetPath.startsWith('~/')) {
                const home = process.env.HOME || process.env.USERPROFILE || '';
                targetPath = require('path').join(home, targetPath.slice(2));
              }
              const fs = require('fs');
              if (targetPath && fs.existsSync(targetPath)) {
                vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(targetPath));
              } else {
                vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(process.env.HOME || '/'));
              }
            } catch (err: any) {
              vscode.window.showErrorMessage(`Failed to reveal in OS: ${err.message}`);
            }
            break;
          }
          case 'setLocalModelsDirectory': {
            try {
              if (data.directory !== undefined) {
                await vscode.workspace.getConfiguration('exovonhub').update('localModelsDirectory', data.directory, vscode.ConfigurationTarget.Global);
                
                const { DaemonManager } = require('./agent/DaemonManager');
                const daemon = DaemonManager.getInstance();
                if (daemon.isRunning()) {
                  daemon.stopDaemon();
                  await daemon.startDaemon(this._context);
                  vscode.window.showInformationMessage(`Models directory updated and Engine restarted.`);
                  this._panel.webview.postMessage({ type: 'daemonStatus', isRunning: true });
                } else {
                  vscode.window.showInformationMessage(`Models directory updated. Start the Local Engine for changes to take effect.`);
                }
                this._panel.webview.postMessage({ type: 'settingsState', localModelsDirectory: data.directory });
              }
            } catch (err: any) {
              vscode.window.showErrorMessage(`Failed to save path: ${err.message}`);
            }
            break;
          }
          case 'loadLocalModel': {
            try {
              const fetch = (await import('node-fetch')).default;
              const savedPref = getModelPreference(data.modelId);
              const payload = buildDaemonLoadPayload(data.modelId, data, savedPref);
              const effectiveCtxSize = typeof payload.ctx_size === 'number' ? payload.ctx_size : data.ctxSize;
              const effectiveResolution = typeof payload.resolution === 'string' ? payload.resolution : data.resolution;
              if (payload.temperature !== undefined) {
                try {
                  await vscode.workspace.getConfiguration('exovonhub').update('modelTemperature', payload.temperature, vscode.ConfigurationTarget.Global);
                } catch {}
              }

              await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification,
                title: `Loading Model: ${path.basename(data.modelId)}`,
                cancellable: false
              }, async (progress) => {
                let lastPercent = 0;
                let lastStage = '';
                let isPolling = false;
                let finished = false;

                const emitProgress = (percent: number, stage: string) => {
                  const clamped = Math.max(0, Math.min(99, Math.round(percent)));
                  const increment = Math.max(0, clamped - lastPercent);
                  lastPercent = Math.max(lastPercent, clamped);
                  lastStage = stage || lastStage;
                  if (lastStage) {
                    progress.report({ increment, message: `${lastStage} (${lastPercent}%)` });
                    this._panel.webview.postMessage({
                      type: 'modelLoadProgress',
                      modelId: data.modelId,
                      percent: lastPercent,
                      message: lastStage
                    });
                  }
                };

                const pollStatus = async () => {
                  if (isPolling || finished) return;
                  isPolling = true;
                  try {
                    let status: any = null;
                    try {
                      const statusRes = await fetch('http://127.0.0.1:47990/v1/models/load/status');
                      if (statusRes.ok) {
                        status = await statusRes.json();
                      }
                    } catch {}
                    if (!status) {
                      try {
                        const healthRes = await fetch('http://127.0.0.1:47990/v1/health');
                        if (healthRes.ok) {
                          const health = await healthRes.json() as any;
                          status = health?.loading_model || null;
                        }
                      } catch {}
                    }
                    if (finished || !status || status.active === false) return;
                    const pct = typeof status.percent === 'number'
                      ? status.percent
                      : (typeof status.progress === 'number' ? status.progress : undefined);
                    const stage = String(status.stage || status.message || '');
                    if (pct !== undefined && (pct > lastPercent || (stage && stage !== lastStage))) {
                      emitProgress(pct, stage || lastStage);
                    } else if (stage && stage !== lastStage) {
                      emitProgress(lastPercent, stage);
                    }
                  } finally {
                    isPolling = false;
                  }
                };

                const poller = setInterval(() => { void pollStatus(); }, 250);

                try {
                  void pollStatus();
                  const res = await fetch('http://127.0.0.1:47990/v1/models/load', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                  });
                  finished = true;
                  clearInterval(poller);

                  if (res.ok) {
                    let loadResult: any = {};
                    try { loadResult = await res.json(); } catch {}

                    progress.report({ increment: Math.max(0, 100 - lastPercent), message: 'Model successfully loaded!' });
                    this._panel.webview.postMessage({
                      type: 'modelLoadProgress',
                      modelId: data.modelId,
                      percent: 100,
                      message: 'Ready'
                    });

                    const baseModelName = path.basename(data.modelId);
                    const normalizedPath = String(data.modelId || '').replace(/\\/g, '/').toLowerCase();
                    const baseLower = baseModelName.toLowerCase();
                    const explicitModality = String(loadResult?.modality || data.modality || '').toLowerCase();
                    const isVideo = explicitModality === 'video'
                      || normalizedPath.includes('/video/')
                      || normalizedPath.startsWith('video/')
                      || baseLower.includes('wan')
                      || baseLower.includes('ltx')
                      || baseLower.includes('hunyuanvideo')
                      || baseLower.includes('cogvideo')
                      || baseLower.includes('mochi');
                    const isImage = explicitModality === 'image'
                      || normalizedPath.includes('/image/')
                      || normalizedPath.startsWith('image/');
                    const isDiffusion = isVideo
                      || isImage
                      || data.target === 'diffusion'
                      || data.modelFamily === 'diffusion_flow'
                      || baseLower.includes('flux')
                      || baseLower.includes('sd-')
                      || baseLower.includes('sd_')
                      || baseLower.includes('sdxl')
                      || baseLower.includes('diffusion')
                      || (baseLower.includes('qwen') && baseLower.includes('image'))
                      || baseLower.includes('dit');
                    const resolvedModality = isVideo ? 'video' : (isDiffusion ? 'image' : 'llm');

                    this._panel.webview.postMessage({ type: 'modelLoaded', modelId: data.modelId, ctx_size: effectiveCtxSize, modality: resolvedModality });

                    if (data.maxTokens !== undefined) {
                      try {
                        await vscode.workspace.getConfiguration('exovonhub').update('localMaxTokens', data.maxTokens, vscode.ConfigurationTarget.Global);
                      } catch {}
                    }
                    try {
                      const { ExovonSidebarProvider } = await import('./ExovonSidebarProvider.js');
                      if (isDiffusion) {
                        ExovonSidebarProvider.getInstance()?.updateDiffusionModel(baseModelName, effectiveResolution, resolvedModality);
                        this._panel.webview.postMessage({
                          type: 'settingsState',
                          activeDiffusionModel: baseModelName,
                          activeDiffusionResolution: effectiveResolution,
                          activeDiffusionModality: resolvedModality,
                          model: `diffusion:${baseModelName}`
                        });
                      } else {
                        ExovonSidebarProvider.getInstance()?.updateActiveModel(baseModelName, effectiveCtxSize);
                        void RuntimeManagerService.getInstance()?.fetchRuntimes({ silent: true });
                      }
                    } catch {}
                    vscode.window.showInformationMessage(`${path.basename(data.modelId)} successfully loaded into memory.`);
                  } else {
                    let errorDetails = '';
                    try {
                      const errorJson = await res.json() as any;
                      errorDetails = errorJson.message || errorJson.error || JSON.stringify(errorJson);
                    } catch {
                      errorDetails = await res.text();
                    }
                    this._panel.webview.postMessage({ type: 'modelLoadError', error: errorDetails, modelId: data.modelId });
                    vscode.window.showErrorMessage(
                      `Failed to load model '${data.modelId}': ${errorDetails || 'Inference engine error'}`,
                      'View Logs',
                      'Retry'
                    ).then(action => {
                      if (action === 'View Logs') {
                        const logPath = path.join(os.tmpdir(), 'exovon_daemon_spawn.log');
                        vscode.commands.executeCommand('vscode.open', vscode.Uri.file(logPath));
                      }
                    });
                  }
                } catch (err: any) {
                  finished = true;
                  clearInterval(poller);
                  this._panel.webview.postMessage({ type: 'modelLoadError', error: err.message, modelId: data.modelId });
                  vscode.window.showErrorMessage(
                    `Failed to connect to Exovon Local Engine: ${err.message}`,
                    'Restart Engine',
                    'View Logs'
                  ).then(action => {
                    if (action === 'Restart Engine') {
                      vscode.commands.executeCommand('exovon.restartDaemon');
                    } else if (action === 'View Logs') {
                      const logPath = path.join(os.tmpdir(), 'exovon_daemon_spawn.log');
                      vscode.commands.executeCommand('vscode.open', vscode.Uri.file(logPath));
                    }
                  });
                } finally {
                  finished = true;
                  clearInterval(poller);
                }
              });
            } catch (e: any) {
              vscode.window.showErrorMessage(`Failed to load model: ${e.message}`);
            }
            break;
          }
          case 'unloadLocalModel': {
            try {
              const fetch = (await import('node-fetch')).default;
              const res = await fetch('http://127.0.0.1:47990/v1/models/unload', { method: 'POST' });
              if (res.ok) {
                vscode.window.showInformationMessage(`Model unloaded from memory.`);
                this._panel.webview.postMessage({ type: 'modelUnloaded', target: data.target });
                try {
                  const { ExovonSidebarProvider } = await import('./ExovonSidebarProvider.js');
                  if (data.target === 'diffusion') {
                    ExovonSidebarProvider.getInstance()?.updateDiffusionModel(null);
                  } else {
                    ExovonSidebarProvider.getInstance()?.updateActiveModel(null);
                    ExovonSidebarProvider.getInstance()?.updateDiffusionModel(null);
                  }
                } catch {}
              }
            } catch (e) {
              vscode.window.showErrorMessage('Failed to connect to local daemon.');
            }
            break;
          }
          case 'searchHuggingFace': {
            try {
              const fetch = (await import('node-fetch')).default;
              const page = data.page || 0;
              const res = await fetch(`http://127.0.0.1:47990/v1/models/search?q=${encodeURIComponent(data.query)}&page=${page}`);
              if (res.ok) {
                const body = await res.json() as any;
                this._panel.webview.postMessage({ type: 'hfSearchResults', results: body.results || [], page: page });
              } else {
                this._panel.webview.postMessage({ type: 'hfSearchResults', results: [] });
              }
            } catch (e) {
              vscode.window.showErrorMessage('Failed to connect to local daemon. Is it running?');
              this._panel.webview.postMessage({ type: 'hfSearchResults', results: [] });
            }
            break;
          }
          case 'getHfRepoTree': {
            try {
              if (data.repo) {
                const fetch = (await import('node-fetch')).default;
                const res = await fetch(`http://127.0.0.1:47990/v1/models/tree?repo=${encodeURIComponent(data.repo)}`);
                if (res.ok) {
                  const body = await res.json() as any;
                  this._panel.webview.postMessage({ type: 'hfRepoTree', repo: data.repo, files: body.files || [] });
                } else {
                  vscode.window.showErrorMessage('Failed to fetch repository files.');
                }
              }
            } catch (e) {
              vscode.window.showErrorMessage('Failed to connect to local daemon.');
            }
            break;
          }
          case 'updateHfToken': {
            try {
              const config = vscode.workspace.getConfiguration('exovonhub');
              await config.update('huggingFaceToken', data.token || '', vscode.ConfigurationTarget.Global);
              this._panel.webview.postMessage({ type: 'settingsState', huggingFaceToken: data.token || '' });
              vscode.window.showInformationMessage('Hugging Face Token saved.');
              const fetch = (await import('node-fetch')).default;
              await fetch('http://127.0.0.1:47990/v1/system/config', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ hf_token: data.token || '' })
              }).catch(() => {});
            } catch (err: any) {
              vscode.window.showErrorMessage(`Failed to save token: ${err.message}`);
            }
            break;
          }
          case 'saveModelPreference': {
            try {
              if (!data?.modelId) {
                break;
              }
              const updated = saveModelPreference(data.modelId, data.preference || {});
              this._panel.webview.postMessage({
                type: 'modelPreferencesUpdated',
                modelPreferences: updated,
                savedModelId: data.modelId
              });
              try {
                const { ExovonSidebarProvider } = await import('./ExovonSidebarProvider.js');
                ExovonSidebarProvider.getInstance()?.notifyModelPreferencesUpdated(updated);
              } catch {}
              vscode.window.showInformationMessage(`Saved tuning preferences for ${path.basename(String(data.modelId))}.`);
            } catch (err: any) {
              vscode.window.showErrorMessage(`Failed to save model preference: ${err.message}`);
            }
            break;
          }
          case 'toggleHfMirror': {
            try {
              const config = vscode.workspace.getConfiguration('exovonhub');
              const next = data.useMirror !== undefined ? data.useMirror : !config.get<boolean>('useHfMirror', false);
              await config.update('useHfMirror', next, vscode.ConfigurationTarget.Global);
              this._panel.webview.postMessage({ type: 'settingsState', useHfMirror: next });
              vscode.window.showInformationMessage(`High-Speed CDN Mirror ${next ? 'Enabled' : 'Disabled'}.`);
              const fetch = (await import('node-fetch')).default;
              await fetch('http://127.0.0.1:47990/v1/system/config', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ use_mirror: next })
              }).catch(() => {});
            } catch (err: any) {
              vscode.window.showErrorMessage(`Failed to update mirror: ${err.message}`);
            }
            break;
          }
          case 'downloadLocalModel': {
            try {
              const fetch = (await import('node-fetch')).default;
              const config = vscode.workspace.getConfiguration('exovonhub');
              const hfToken = config.get<string>('huggingFaceToken') || undefined;
              const useMirror = config.get<boolean>('useHfMirror', false);

              // Auto-ensure exovon-daemon is alive before initiating download
              const { DaemonManager } = require('./agent/DaemonManager');
              const daemon = DaemonManager.getInstance();
              if (!await daemon.isAlive()) {
                await daemon.startDaemon(this._context);
                for (let i = 0; i < 8; i++) {
                  if (await daemon.isAlive()) break;
                  await new Promise(r => setTimeout(r, 250));
                }
              }

              vscode.window.showInformationMessage(`Starting download for ${data.filename}... Priority 16-channel streaming active.`);
              const downloadPayload: any = {
                url: data.url,
                filename: data.filename,
                hf_token: hfToken,
                use_mirror: useMirror
              };
              if ((data.repo_id ?? data.repoId) !== undefined) downloadPayload.repo_id = data.repo_id ?? data.repoId;
              if ((data.pipeline_tag ?? data.pipelineTag) !== undefined) downloadPayload.pipeline_tag = data.pipeline_tag ?? data.pipelineTag;
              if (data.tags !== undefined) downloadPayload.tags = data.tags;
              if ((data.modality_hint ?? data.modalityHint) !== undefined) downloadPayload.modality_hint = data.modality_hint ?? data.modalityHint;
              if ((data.component_role ?? data.componentRole) !== undefined) downloadPayload.component_role = data.component_role ?? data.componentRole;

              const res = await fetch('http://127.0.0.1:47990/v1/models/download', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(downloadPayload)
              });
              
              if (!res.ok) {
                const errText = await res.text();
                vscode.window.showErrorMessage(`Failed to initiate download for ${data.filename}: ${errText}`);
              } else {
                // Immediately trigger active downloads refresh to the webview
                setTimeout(async () => {
                  try {
                    const dlRes = await fetch('http://127.0.0.1:47990/v1/models/downloads');
                    if (dlRes.ok) {
                      const dlBody = await dlRes.json() as any;
                      this._panel?.webview.postMessage({ type: 'activeDownloads', downloads: dlBody.downloads || [] });
                    }
                  } catch {}
                }, 300);
              }
            } catch (e: any) {
              vscode.window.showErrorMessage(`Failed to connect to local daemon: ${e.message}`);
            }
            break;
          }
          case 'updatePreferredModel': {
            const config = vscode.workspace.getConfiguration('exovonhub');
            await config.update('preferredModel', data.value, vscode.ConfigurationTarget.Global);
            vscode.window.showInformationMessage(`Exovon model updated to ${data.value}`);
            break;
          }
          case 'updateLocalModelSystemPrompt': {
            const config = vscode.workspace.getConfiguration('exovonhub');
            await config.update('localModelSystemPrompt', data.prompt, vscode.ConfigurationTarget.Global);
            this._panel.webview.postMessage({ 
              type: 'settingsState', 
              localModelSystemPrompt: data.prompt 
            });
            vscode.window.showInformationMessage('Local Agent System Instruction saved.');
            break;
          }
          case 'updateAutonomousMode': {
            const enabled = Boolean(data.value);
            const config = vscode.workspace.getConfiguration('exovonhub');
            await config.update('autonomousMode', enabled, vscode.ConfigurationTarget.Global);
            this._panel.webview.postMessage({
              type: 'autonomousModeUpdated',
              value: enabled,
            });
            vscode.window.showInformationMessage(
              `Exovon Command Policy: ${enabled ? 'Safe Auto (runs non-sensitive commands automatically; blocks destructive ones)' : 'Ask Permission for Terminal Commands'}`
            );
            break;
          }
          case 'updateSubAgentSettings': {
            const config = vscode.workspace.getConfiguration('exovonhub');
            if (typeof data.enabled === 'boolean') {
              await config.update('enableSubAgents', data.enabled, vscode.ConfigurationTarget.Global);
            }
            if (typeof data.maxSubAgents === 'number' && Number.isFinite(data.maxSubAgents)) {
              const clamped = Math.max(0, Math.min(8, Math.round(data.maxSubAgents)));
              await config.update('maxSubAgents', clamped, vscode.ConfigurationTarget.Global);
            }
            const enableSubAgents = config.get<boolean>('enableSubAgents', true);
            const maxSubAgents = config.get<number>('maxSubAgents', 2);
            this._panel.webview.postMessage({
              type: 'subAgentSettingsUpdated',
              enableSubAgents,
              maxSubAgents,
            });
            break;
          }
          case 'updateSystemConstitution': {
            const config = vscode.workspace.getConfiguration('exovonhub');
            const text = typeof data.text === 'string' ? data.text : '';
            await config.update('systemConstitution', text, vscode.ConfigurationTarget.Global);
            this._panel.webview.postMessage({
              type: 'systemConstitutionUpdated',
              text,
            });
            vscode.window.showInformationMessage('System Constitution saved.');
            break;
          }
          case 'updateNotificationSettings': {
            const config = vscode.workspace.getConfiguration('exovonhub');
            if (typeof data.taskCompletionSounds === 'boolean') {
              await config.update('taskCompletionSounds', data.taskCompletionSounds, vscode.ConfigurationTarget.Global);
            }
            if (typeof data.desktopNotifications === 'boolean') {
              await config.update('desktopNotifications', data.desktopNotifications, vscode.ConfigurationTarget.Global);
            }
            if (typeof data.verboseThinkingLogs === 'boolean') {
              await config.update('verboseThinkingLogs', data.verboseThinkingLogs, vscode.ConfigurationTarget.Global);
            }
            this._panel.webview.postMessage({
              type: 'notificationSettingsUpdated',
              taskCompletionSounds: config.get<boolean>('taskCompletionSounds', true),
              desktopNotifications: config.get<boolean>('desktopNotifications', false),
              verboseThinkingLogs: config.get<boolean>('verboseThinkingLogs', true),
            });
            break;
          }
          case 'updateAppearanceSettings': {
            const config = vscode.workspace.getConfiguration('exovonhub');
            if (data.chatTheme === 'glass' || data.chatTheme === 'obsidian' || data.chatTheme === 'native') {
              await config.update('chatTheme', data.chatTheme, vscode.ConfigurationTarget.Global);
            }
            if (typeof data.codeBlockFontSize === 'number' && Number.isFinite(data.codeBlockFontSize)) {
              const clamped = Math.max(10, Math.min(18, Math.round(data.codeBlockFontSize)));
              await config.update('codeBlockFontSize', clamped, vscode.ConfigurationTarget.Global);
            }
            if (typeof data.microAnimations === 'boolean') {
              await config.update('microAnimations', data.microAnimations, vscode.ConfigurationTarget.Global);
            }
            this._panel.webview.postMessage({
              type: 'appearanceSettingsUpdated',
              chatTheme: config.get<string>('chatTheme', 'glass'),
              codeBlockFontSize: config.get<number>('codeBlockFontSize', 13),
              microAnimations: config.get<boolean>('microAnimations', true),
            });
            break;
          }
          case 'resetLocalModelSystemPrompt': {
            const config = vscode.workspace.getConfiguration('exovonhub');
            const { DEFAULT_LOCAL_SYSTEM_PROMPT } = require('./agent/prompts');
            await config.update('localModelSystemPrompt', undefined, vscode.ConfigurationTarget.Global);
            this._panel.webview.postMessage({ 
              type: 'settingsState', 
              localModelSystemPrompt: DEFAULT_LOCAL_SYSTEM_PROMPT 
            });
            vscode.window.showInformationMessage('Local Agent System Instruction reset to default.');
            break;
          }
          case 'login': {
            vscode.commands.executeCommand('exovon.login');
            break;
          }
          case 'logout': {
            vscode.commands.executeCommand('exovon.logout');
            break;
          }
          case 'pasteAuthToken': {
            vscode.commands.executeCommand('exovon.pasteAuthToken');
            break;
          }
          case 'buyProPass': {
            vscode.commands.executeCommand('exovon.buyProPass', data.tier);
            break;
          }
          // IDE Core Commands
          case 'openNativeSettings': {
            vscode.commands.executeCommand('workbench.action.openSettings');
            break;
          }
          case 'openKeybindings': {
            vscode.commands.executeCommand('workbench.action.openGlobalKeybindings');
            break;
          }
          case 'selectTheme': {
            vscode.commands.executeCommand('workbench.action.selectTheme');
            break;
          }
          case 'showCommandPalette': {
            vscode.commands.executeCommand('workbench.action.showCommands');
            break;
          }
          case 'closeSettings': {
            this.dispose();
            break;
          }
          case 'popOutWindow': {
            try {
              await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');
            } catch (err) {
              console.warn('[SettingsProvider] popOutWindow failed:', err);
            }
            break;
          }
          case 'minimizeSettings': {
            break;
          }
          case 'toggleMaximizeSettings':
          case 'toggleFullScreen': {
            try {
              await vscode.commands.executeCommand('workbench.action.toggleFullScreen');
            } catch (_) {}
            break;
          }
          case 'setTabTitle': {
            if (data.title) {
              this._panel.title = `Settings - ${data.title}`;
            }
            break;
          }
          case 'controlDownload': {
            try {
              const fetch = (await import('node-fetch')).default;
              await fetch('http://127.0.0.1:47990/v1/models/downloads/control', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  filename: data.filename,
                  action: data.action,
                  url: data.url
                })
              });
            } catch (err) {
              console.error('Failed to control download:', err);
            }
            break;
          }
          case 'clearKvCache': {
            try {
              const fetch = (await import('node-fetch')).default;
              await fetch('http://127.0.0.1:47990/v1/models/clear_kv', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' }
              });
              vscode.window.showInformationMessage('KV Cache cleared.');
            } catch (err) {
              console.error('Failed to clear KV cache:', err);
            }
            break;
          }
          case 'organizeLocalModels': {
            try {
              const fetch = (await import('node-fetch')).default;
              const dryRun = Boolean(data.dry_run ?? data.dryRun);
              const res = await fetch('http://127.0.0.1:47990/v1/models/organize', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ dry_run: dryRun })
              });
              const rawBody = res.ok
                ? await res.json().catch(() => ({}))
                : { error: await res.text().catch(() => `HTTP ${res.status}`) };
              const bodyObj = rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody) ? rawBody as any : {};
              const moves = Array.isArray(rawBody)
                ? rawBody
                : (bodyObj.moves || bodyObj.plan || bodyObj.items || bodyObj.changes || bodyObj.preview || bodyObj.moved);
              this._panel.webview.postMessage({
                ...bodyObj,
                type: 'organizeLocalModelsResult',
                ok: res.ok,
                dry_run: dryRun,
                dryRun,
                ...(moves !== undefined ? { moves } : {}),
                ...(res.ok ? {} : { error: bodyObj.error || `HTTP ${res.status}` }),
                result: rawBody
              });
              if (res.ok && !dryRun) {
                await this._refreshLocalModels();
              }
            } catch (err: any) {
              this._panel.webview.postMessage({
                type: 'organizeLocalModelsResult',
                ok: false,
                error: err?.message || 'Failed to organize local models'
              });
            }
            break;
          }
          case 'moveLocalModel': {
            try {
              const fetch = (await import('node-fetch')).default;
              const movePayload: any = {
                model_path: data.model_path ?? data.modelPath ?? data.modelId ?? data.path,
                target_modality: data.target_modality ?? data.targetModality ?? data.modality ?? data.target
              };
              if ((data.component_role ?? data.componentRole) !== undefined) {
                movePayload.component_role = data.component_role ?? data.componentRole;
              }
              if (data.relative_path !== undefined || data.relativePath !== undefined) {
                movePayload.relative_path = data.relative_path ?? data.relativePath;
              }
              const res = await fetch('http://127.0.0.1:47990/v1/models/move', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(movePayload)
              });
              const rawBody = res.ok
                ? await res.json().catch(() => ({}))
                : { error: await res.text().catch(() => `HTTP ${res.status}`) };
              const bodyObj = rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody) ? rawBody as any : {};
              this._panel.webview.postMessage({
                ...bodyObj,
                type: 'moveLocalModelResult',
                ok: res.ok,
                ...(res.ok ? {} : { error: bodyObj.error || `HTTP ${res.status}` }),
                result: rawBody
              });
              if (res.ok) {
                await this._refreshLocalModels();
              } else {
                vscode.window.showErrorMessage(`Failed to move model: ${bodyObj.error || `HTTP ${res.status}`}`);
              }
            } catch (err: any) {
              this._panel.webview.postMessage({
                type: 'moveLocalModelResult',
                ok: false,
                error: err?.message || 'Failed to move model'
              });
              vscode.window.showErrorMessage(`Failed to move model: ${err?.message || err}`);
            }
            break;
          }
          case 'refreshSkills': {
            const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
            const skillsSnapshot = discoverSkillsSnapshot(workspaceRoot);
            this._panel.webview.postMessage({
              type: 'settingsState',
              discoveredSkills: skillsSnapshot.skills,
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
            this._panel.webview.postMessage({
              type: 'settingsState',
              discoveredSkills: refreshed.skills,
              agentsMdDocs: refreshed.agentsMdDocs.map(({ scope, filePath, relativePath }) => ({
                scope,
                filePath,
                relativePath,
              })),
            });
            break;
          }
          case 'openFile': {
            const rawPath = String(data.path || data.filePath || '').trim();
            if (rawPath) {
              const doc = await vscode.workspace.openTextDocument(rawPath);
              await vscode.window.showTextDocument(doc, { preview: false });
            }
            break;
          }
          case 'showNotification': {
            if (data.message) {
              vscode.window.showInformationMessage(data.message);
            }
            break;
          }
          case 'checkSystemUpdates': {
            try {
              const status = await AppUpdateService.checkForUpdates(this._context.extensionPath);
              this._panel.webview.postMessage({
                type: 'systemUpdateStatus',
                ...status,
              });
            } catch (err: any) {
              this._panel.webview.postMessage({
                type: 'systemUpdateStatus',
                hasUpdate: false,
                message: `Update check failed: ${err?.message || String(err)}`,
              });
            }
            break;
          }
          case 'installSystemUpdate': {
            await AppUpdateService.installUpdate({
              downloadUrl: data.downloadUrl,
              expectedSize: data.assetSize,
              latestVersion: data.latestVersion,
              onProgress: (progress) => {
                this._panel?.webview.postMessage({
                  type: 'systemUpdateProgress',
                  ...progress,
                });
              },
              onStatus: (status) => {
                this._panel?.webview.postMessage({
                  type: 'systemUpdateStatus',
                  ...status,
                });
              },
            });
            break;
          }
          case 'restartAstrolabeApp': {
            const defaultLinuxInstallDir = path.join(os.homedir(), '.local', 'share', 'astrolabe');
            const installDir =
              process.platform !== 'win32' && fs.existsSync(defaultLinuxInstallDir)
                ? defaultLinuxInstallDir
                : path.dirname(path.dirname(process.execPath));
            if (process.platform !== 'win32') {
              const relaunchBin = fs.existsSync(path.join(installDir, 'astrolabe'))
                ? path.join(installDir, 'astrolabe')
                : process.execPath;
              const child = cp.spawn(relaunchBin, ['--no-sandbox'], { detached: true, stdio: 'ignore' });
              child.unref();
            }
            await vscode.commands.executeCommand('workbench.action.quit');
            break;
          }
          case 'checkLlamaUpdate': {
            const service = LlamaUpdateService.initialize(this._context);
            const current = service.getState();
            if (data.silent === true && current.status && !current.status.error) {
              this._panel.webview.postMessage({
                type: 'llamaUpdateStatus',
                ...current,
              });
            } else {
              await service.checkForUpdates({
                interactive: data.silent !== true,
                respectCooldown: false,
              });
            }
            break;
          }
          case 'installLlamaUpdate': {
            await LlamaUpdateService.initialize(this._context).installUpdate(
              data.expectedTag,
              data.downloadUrl
            );
            break;
          }
          case 'clearSkippedLlamaBuild': {
            await LlamaUpdateService.initialize(this._context).clearSkippedBuild();
            break;
          }
          case 'getRuntimes': {
            await RuntimeManagerService.initialize(this._context).fetchRuntimes();
            break;
          }
          case 'installRuntime': {
            await RuntimeManagerService.initialize(this._context).installRuntime({
              runtimeId: data.runtimeId,
              backend: data.backend,
              releaseTag: data.releaseTag,
              downloadUrl: data.downloadUrl,
              endpointUrl: data.endpointUrl,
              customName: data.customName,
              localPath: data.localPath,
            });
            break;
          }
          case 'selectDefaultRuntime': {
            await RuntimeManagerService.initialize(this._context).selectDefaultRuntime({
              runtimeId: data.runtimeId,
              backend: data.backend,
            });
            break;
          }
          case 'removeRuntime': {
            await RuntimeManagerService.initialize(this._context).removeRuntime({
              runtimeId: data.runtimeId,
              backend: data.backend,
            });
            break;
          }
          case 'openExternalUrl': {
            if (typeof data.url === 'string' && /^https:\/\//i.test(data.url)) {
              await vscode.env.openExternal(vscode.Uri.parse(data.url));
            }
            break;
          }
          case 'getApiKeys': {
            try {
              const fetch = (await import('node-fetch')).default;
              const res = await fetch('http://127.0.0.1:47990/v1/auth/keys');
              if (res.ok) {
                const body = await res.json() as any;
                this._panel.webview.postMessage({
                  type: 'apiKeysLoaded',
                  keys: body.data || [],
                  authRequired: Boolean(body.auth_required)
                });
              }
            } catch (err: any) {
              console.error('[SettingsProvider] getApiKeys error:', err);
            }
            break;
          }
          case 'createApiKey': {
            try {
              const fetch = (await import('node-fetch')).default;
              const res = await fetch('http://127.0.0.1:47990/v1/auth/keys', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ label: data.label || 'Default' })
              });
              if (res.ok) {
                const body = await res.json() as any;
                this._panel.webview.postMessage({
                  type: 'apiKeyCreated',
                  key: body.key,
                  item: body
                });
                vscode.window.showInformationMessage(`Astrolabe API Key created: ${body.label}`);
              } else {
                vscode.window.showErrorMessage(`Failed to create API key: HTTP ${res.status}`);
              }
            } catch (err: any) {
              vscode.window.showErrorMessage(`Failed to create API key: ${err.message}`);
            }
            break;
          }
          case 'revokeApiKey': {
            try {
              const fetch = (await import('node-fetch')).default;
              const res = await fetch(`http://127.0.0.1:47990/v1/auth/keys/${encodeURIComponent(data.id)}`, {
                method: 'DELETE'
              });
              if (res.ok) {
                this._panel.webview.postMessage({
                  type: 'apiKeyRevoked',
                  id: data.id
                });
                vscode.window.showInformationMessage('Astrolabe API Key revoked.');
              }
            } catch (err: any) {
              vscode.window.showErrorMessage(`Failed to revoke key: ${err.message}`);
            }
            break;
          }
          case 'toggleAuthRequired': {
            try {
              const fetch = (await import('node-fetch')).default;
              const res = await fetch('http://127.0.0.1:47990/v1/auth/toggle', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ auth_required: Boolean(data.authRequired) })
              });
              if (res.ok) {
                this._panel.webview.postMessage({
                  type: 'authRequiredToggled',
                  authRequired: Boolean(data.authRequired)
                });
              }
            } catch (err: any) {
              console.error('[SettingsProvider] toggleAuthRequired error:', err);
            }
            break;
          }
        }
      },
      null,
      this._disposables
    );
  }

  public dispose() {
    SettingsProvider.currentPanel = undefined;
    this._panel.dispose();
    while (this._disposables.length) {
      const x = this._disposables.pop();
      if (x) {
        x.dispose();
      }
    }
  }

  public postMessage(message: any) {
    this._panel.webview.postMessage(message);
  }

  private async _refreshLocalModels(): Promise<any[]> {
    try {
      const fetch = (await import('node-fetch')).default;
      const controller = new AbortController();
      const timeout = setTimeout(() => { controller.abort(); }, 8000);
      const res = await fetch('http://127.0.0.1:47990/v1/models', { signal: controller.signal as any });
      clearTimeout(timeout);

      if (res.ok) {
        const body = await res.json() as any;
        const models = body.data || [];
        this._panel.webview.postMessage({ type: 'localModels', models });
        this._panel.webview.postMessage({ type: 'daemonStatus', isRunning: true });
        try {
          const { ExovonSidebarProvider } = await import('./ExovonSidebarProvider.js');
          ExovonSidebarProvider.getInstance()?.postMessage({ type: 'localModels', models });
        } catch {}
        return models;
      }
    } catch (e) {}
    this._panel.webview.postMessage({ type: 'localModels', models: [] });
    return [];
  }

  private _update() {
    this._panel.title = "Astrolabe Settings";
    this._panel.webview.html = this._getHtmlForWebview(this._panel.webview);
  }

  private _getHtmlForWebview(webview: vscode.Webview): string {
    const htmlPath = vscode.Uri.joinPath(this._context.extensionUri, 'webview-ui', 'dist', 'index.html');
    let htmlContent = '';
    
    try {
      htmlContent = fs.readFileSync(htmlPath.fsPath, 'utf8');
    } catch (e) {
      return `<html><body><h1>Build Not Found</h1></body></html>`;
    }

    const baseUri = vscode.Uri.joinPath(this._context.extensionUri, 'webview-ui', 'dist');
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

    // Inject __EXOVON_PAGE__ and window flags so React mounts SettingsApp full viewport
    webviewHtml = webviewHtml.replace('<head>', `<head>\n<script>window.__EXOVON_PAGE__ = "settings"; window.__IS_SEPARATE_WINDOW__ = true;</script>`);

    const cspMeta = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource} data:; script-src ${webview.cspSource} 'unsafe-inline' https://sdk.cashfree.com; img-src ${webview.cspSource} https: data:; connect-src ${webview.cspSource} https: http://127.0.0.1:47990 http://localhost:47990 https://*.cashfree.com; frame-src ${webview.cspSource} https://*.cashfree.com;">`;
    webviewHtml = webviewHtml.replace('<head>', `<head>\n    ${cspMeta}`);

    return webviewHtml;
  }
}
