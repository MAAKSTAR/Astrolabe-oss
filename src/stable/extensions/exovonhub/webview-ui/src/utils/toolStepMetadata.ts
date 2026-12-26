export type ToolIconKind =
  | 'think'
  | 'log'
  | 'compact'
  | 'chatHistory'
  | 'fetchPage'
  | 'webSearch'
  | 'readFile'
  | 'listDir'
  | 'codeEdit'
  | 'createDoc'
  | 'deleteFile'
  | 'codeSearch'
  | 'terminal'
  | 'plan'
  | 'memoryGraph'
  | 'imageGen'
  | 'subAgent'
  | 'cloudDeploy'
  | 'toolbox';

export interface ToolStepMetaInput {
  id?: string;
  type?: 'think' | 'tool' | 'log' | string;
  toolName?: string;
  content?: string;
  title?: string;
  actionVerb?: string;
  targetDisplay?: string;
  lineInfo?: string;
  filePath?: string;
  output?: string;
  iconKind?: ToolIconKind | string;
}

export interface BatchFileItem {
  filePath: string;
  baseName: string;
  lineInfo?: string;
}

export interface ResolvedToolStepMeta {
  canonicalToolName: string;
  iconKind: ToolIconKind;
  actionVerb: string;
  targetDisplay: string;
  rawTarget: string;
  lineInfo: string;
  filePath: string;
  fileItems?: BatchFileItem[];
  parsedPayload: Record<string, unknown>;
  isCommand: boolean;
  commandText: string;
}

const TOOL_NAME_MAP: Record<string, string> = {
  // Plan & rules
  submitplan: 'submitPlan',
  submitplane: 'submitPlan',
  editplan: 'submitPlan',
  editplane: 'submitPlan',
  updateplan: 'submitPlan',
  updateplane: 'submitPlan',
  modifyplan: 'submitPlan',
  askuser: 'askUser',
  askuserquestion: 'askUser',
  askuserquestions: 'askUser',
  askquestion: 'askUser',
  multiplechoice: 'askUser',
  mcq: 'askUser',
  queryconstitution: 'queryConstitution',
  getconstitution: 'queryConstitution',
  readconstitution: 'queryConstitution',
  updateconstitution: 'updateConstitution',
  addconstitutionrule: 'updateConstitution',
  saveconstitution: 'updateConstitution',
  readcoordination: 'readCoordination',
  updatecoordination: 'updateCoordination',
  // Workspace files & docs
  listdir: 'listDir',
  listdirectory: 'listDir',
  ls: 'listDir',
  viewfile: 'viewFile',
  readfile: 'viewFile',
  multireadfiles: 'multiReadFiles',
  readmultiplefiles: 'multiReadFiles',
  viewfiles: 'multiReadFiles',
  readfiles: 'multiReadFiles',
  applypatch: 'applyPatch',
  multireplacefilecontent: 'multiReplaceFileContent',
  replacefilecontent: 'multiReplaceFileContent',
  multireplacefiles: 'multiReplaceFiles',
  multieditfiles: 'multiReplaceFiles',
  editmultiplefiles: 'multiReplaceFiles',
  writetofile: 'createFile',
  writefilecontent: 'createFile',
  savefile: 'createFile',
  createfile: 'createFile',
  writefile: 'createFile',
  deletefile: 'deleteFile',
  removefile: 'deleteFile',
  createdoc: 'createDoc',
  writedoc: 'createDoc',
  savedoc: 'createDoc',
  synthesizedoc: 'createDoc',
  renderdoc: 'createDoc',
  // Search, memory & graph
  grepsearch: 'grepSearch',
  semanticsearch: 'semanticSearch',
  queryprojectmemory: 'queryProjectMemory',
  getprojectmemory: 'queryProjectMemory',
  readprojectmemory: 'queryProjectMemory',
  projectmemory: 'queryProjectMemory',
  querymemory: 'queryProjectMemory',
  getmemory: 'queryProjectMemory',
  querygraph: 'queryGraph',
  querysemanticvector: 'querySemanticVector',
  getworkspacehash: 'getWorkspaceHash',
  // Web & browser
  searchweb: 'searchWeb',
  fetchwebpage: 'fetchWebPage',
  fetchurl: 'fetchWebPage',
  readwebpage: 'fetchWebPage',
  readurl: 'fetchWebPage',
  scrapewebpage: 'fetchWebPage',
  openbrowserpreview: 'openBrowserPreview',
  browsernavigate: 'browserNavigate',
  browserclick: 'browserClick',
  browsertype: 'browserType',
  browserfill: 'browserType',
  browsermovecursor: 'browserMoveCursor',
  browserhover: 'browserMoveCursor',
  browserscroll: 'browserScroll',
  browserpresskey: 'browserPressKey',
  browserreadpage: 'browserReadPage',
  browsersnapshot: 'browserReadPage',
  browserwait: 'browserWait',
  browserscreenshot: 'browserScreenshot',
  takescreenshot: 'browserScreenshot',
  capturescreenshot: 'browserScreenshot',
  screenshot: 'browserScreenshot',
  renderhtml: 'renderHtml',
  showhtml: 'renderHtml',
  displayhtml: 'renderHtml',
  previewhtml: 'renderHtml',
  createhtml: 'renderHtml',
  writehtml: 'renderHtml',
  renderwidget: 'renderHtml',
  showwidget: 'renderHtml',
  generativeui: 'renderHtml',
  renderui: 'renderHtml',
  showpreview: 'renderHtml',
  highlightbrowserelement: 'highlightBrowserElement',
  inspectimage: 'inspectImage',
  viewimage: 'inspectImage',
  readimage: 'inspectImage',
  verifyhttpservice: 'verifyHttpService',
  verifyhttp: 'verifyHttpService',
  checkhttp: 'verifyHttpService',
  probeurl: 'verifyHttpService',
  captureappwindow: 'captureAppWindow',
  capturescreen: 'captureAppWindow',
  screenshotwindow: 'captureAppWindow',
  // Terminal
  runcommand: 'runCommand',
  executecommand: 'runCommand',
  sendterminalinput: 'sendTerminalInput',
  checkterminalstatus: 'checkTerminalStatus',
  killprocess: 'killProcess',
  stopprocess: 'killProcess',
  terminateprocess: 'killProcess',
  settimer: 'setTimer',
  starttimer: 'setTimer',
  waittimer: 'setTimer',
  canceltimer: 'cancelTimer',
  stoptimer: 'cancelTimer',
  cleartimer: 'cancelTimer',
  killtimer: 'cancelTimer',
  // Chat, agent, media, cloud, tools
  getchathistory: 'getChatHistory',
  chathistory: 'getChatHistory',
  listusermessages: 'getChatHistory',
  getusermessages: 'getChatHistory',
  spawnsubagent: 'spawnSubAgent',
  generateimage: 'generateImage',
  deploytoexovoncloud: 'deployToExovonCloud',
  deploytocloud: 'deployToExovonCloud',
  listavailabletools: 'listAvailableTools',
  listtools: 'listAvailableTools',
  getavailabletools: 'listAvailableTools',
  help: 'listAvailableTools',
  // Context compaction
  compactcontext: 'compactContext',
  contextcompaction: 'compactContext',
  kvcompact: 'compactContext',
  // Open Skills
  useskill: 'useSkill',
  readskill: 'useSkill',
  loadskill: 'useSkill',
  activateskill: 'useSkill',
};

const ICON_KEYWORD_RULES: Array<[string[], ToolIconKind]> = [
  [['chat', 'history', 'conversation', 'thread'], 'chatHistory'],
  [['fetch', 'webpage', 'browser', 'highlight', 'scrape', 'url', 'page'], 'fetchPage'],
  [['web'], 'webSearch'],
  [['command', 'terminal', 'shell'], 'terminal'],
  [['delete', 'remove', 'unlink'], 'deleteFile'],
  [['plan', 'constitution', 'coordinat'], 'plan'],
  [['memory', 'graph', 'vector', 'hash'], 'memoryGraph'],
  [['image', 'diffusion'], 'imageGen'],
  [['subagent', 'agent'], 'subAgent'],
  [['deploy', 'cloud'], 'cloudDeploy'],
  [['doc'], 'createDoc'],
  [['dir', 'folder'], 'listDir'],
  [['patch', 'edit', 'replace', 'create', 'write'], 'codeEdit'],
  [['search', 'grep', 'find'], 'codeSearch'],
  [['view', 'read', 'file'], 'readFile'],
];

const VALID_ICON_KINDS = new Set<string>([
  'think', 'log', 'compact', 'chatHistory', 'fetchPage', 'webSearch', 'readFile',
  'listDir', 'codeEdit', 'createDoc', 'deleteFile', 'codeSearch', 'terminal',
  'plan', 'memoryGraph', 'imageGen', 'subAgent', 'cloudDeploy', 'toolbox',
]);

function truncate(text: string, maxLen: number): string {
  return text.length <= maxLen ? text : text.substring(0, Math.max(0, maxLen - 3)) + '...';
}

function formatCompactUrl(url: string): string {
  return truncate(url.trim().replace(/^https?:\/\//i, '') || url, 40);
}

function getBaseName(filePath: string): string {
  if (!filePath) return '';
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || filePath;
}

export function parseToolPayload(rawContent?: string): Record<string, unknown> {
  if (!rawContent) return {};
  try {
    const parsed = JSON.parse(rawContent);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch { /* fall through */ }
  return { raw: rawContent };
}

export function canonicalizeToolName(rawName?: string): string {
  if (!rawName) return '';
  const compact = rawName.toLowerCase().replace(/[-_]/g, '');
  return TOOL_NAME_MAP[compact] || rawName;
}

function formatFallbackToolVerb(rawName: string): string {
  if (!rawName) return 'Tool';
  return (
    rawName
      .replace(/^mcp_{1,2}/i, '')
      .replace(/__/g, ' · ')
      .replace(/_/g, ' ')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .trim() || 'Tool'
  );
}

function inferIconKindFromName(rawName: string): ToolIconKind {
  const tool = rawName.toLowerCase();
  for (const [keywords, kind] of ICON_KEYWORD_RULES) {
    if (keywords.some((kw) => tool.includes(kw))) return kind;
  }
  return 'toolbox';
}

function extractLineInfo(args: Record<string, unknown>, output?: string, preset?: string): string {
  if (preset) return preset;
  if (output) {
    const rangeMatch = output.match(/Showing lines (\d+) to (\d+)/i);
    if (rangeMatch) return `${rangeMatch[1]}-${rangeMatch[2]}`;
    const lineMatch = output.match(/\((\d+)\s*lines total\)/i);
    if (lineMatch) return `1-${lineMatch[1]}`;
  }
  const startLine = args.startLine ?? args.StartLine ?? args.start_line ?? args.fromLine;
  const endLine = args.endLine ?? args.EndLine ?? args.end_line ?? args.toLine;
  if (startLine !== undefined && endLine !== undefined) return `${startLine}-${endLine}`;
  return startLine !== undefined ? `line ${startLine}` : '';
}

function quoteTruncate(val: unknown, maxLen = 35): string {
  const s = String(val ?? '').trim();
  return s ? `"${truncate(s, maxLen)}"` : '';
}

function extractBatchFileItems(args: Record<string, unknown>, output?: string): BatchFileItem[] {
  const seen = new Map<string, BatchFileItem>();
  const addItem = (rawPath: unknown, startVal?: unknown, endVal?: unknown) => {
    const filePath = String(rawPath ?? '').trim();
    if (!filePath || filePath === '.') return;
    const s = startVal !== undefined ? Number(startVal) : NaN;
    const e = endVal !== undefined ? Number(endVal) : NaN;
    const lineInfo = Number.isFinite(s) && s >= 1
      ? (Number.isFinite(e) && e >= s ? `${Math.floor(s)}-${Math.floor(e)}` : `line ${Math.floor(s)}`)
      : undefined;
    if (!seen.has(filePath)) {
      seen.set(filePath, { filePath, baseName: getBaseName(filePath) || filePath, lineInfo });
    }
  };

  const candidates = [args.files, args.paths, args.edits, args.changes, args.replacements];
  for (const list of candidates) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (typeof entry === 'string') {
        addItem(entry);
      } else if (entry && typeof entry === 'object') {
        const rec = entry as Record<string, unknown>;
        const p = rec.relativePath ?? rec.file_path ?? rec.filePath ?? rec.path ?? rec.file;
        addItem(p, rec.startLine ?? rec.start_line ?? rec.StartLine, rec.endLine ?? rec.end_line ?? rec.EndLine);
      }
    }
  }

  if (seen.size === 0 && output) {
    const readHeaderRe = /^===\s+(.+?)\s+\(lines\s+(\d+)-(\d+)\s+of\s+\d+\)\s+===/gm;
    let m: RegExpExecArray | null;
    while ((m = readHeaderRe.exec(output)) !== null) {
      addItem(m[1], m[2], m[3]);
    }
    const editHeaderRe = /^\[OK\]\s+"?([^"\s:(]+)"?/gm;
    while ((m = editHeaderRe.exec(output)) !== null) {
      addItem(m[1]);
    }
  }
  return [...seen.values()];
}

function buildToolOverrides(
  canonical: string,
  args: Record<string, unknown>,
  rawFilePath: string,
  baseFileName: string,
  lineInfo: string,
  cmdText: string,
  output?: string
): Partial<ResolvedToolStepMeta> | null {
  switch (canonical) {
    case 'viewFile':
      return { iconKind: 'readFile', actionVerb: 'Read', targetDisplay: baseFileName || rawFilePath || 'file', rawTarget: rawFilePath || baseFileName, lineInfo };
    case 'multiReadFiles': {
      const fileItems = extractBatchFileItems(args, output);
      const targetDisplay = fileItems.length === 1
        ? fileItems[0].baseName
        : fileItems.length > 1
          ? `${fileItems.length} files`
          : (baseFileName || rawFilePath || 'files');
      return {
        iconKind: 'readFile',
        actionVerb: fileItems.length === 1 ? 'Read' : 'Read Files',
        targetDisplay,
        rawTarget: targetDisplay,
        filePath: fileItems[0]?.filePath || rawFilePath,
        lineInfo: fileItems.length === 1 ? (fileItems[0].lineInfo || lineInfo) : '',
        fileItems,
      };
    }
    case 'listDir': {
      const rawDir = String(args.relativePath || args.DirectoryPath || args.directory || args.dir || args.path || rawFilePath || '.').trim();
      const dirDisplay = rawDir === '.' || rawDir === './' || rawDir === '' ? 'workspace root' : truncate(rawDir, 40);
      return { iconKind: 'listDir', actionVerb: 'List', targetDisplay: dirDisplay, rawTarget: rawDir || '.', filePath: rawDir || '.' };
    }
    case 'applyPatch':
    case 'multiReplaceFileContent':
      return { iconKind: 'codeEdit', actionVerb: 'Edit', targetDisplay: baseFileName || rawFilePath || 'file', rawTarget: rawFilePath || baseFileName, lineInfo };
    case 'multiReplaceFiles': {
      const fileItems = extractBatchFileItems(args, output);
      const rawEdits = Array.isArray(args.edits) ? args.edits : Array.isArray(args.files) ? args.files : [];
      const targetDisplay = fileItems.length === 1
        ? fileItems[0].baseName
        : fileItems.length > 1
          ? `${fileItems.length} files`
          : rawEdits.length > 0
            ? `${rawEdits.length} edits`
            : (baseFileName || rawFilePath || 'files');
      return {
        iconKind: 'codeEdit',
        actionVerb: 'Multi-Edit',
        targetDisplay,
        rawTarget: targetDisplay,
        filePath: fileItems[0]?.filePath || rawFilePath,
        lineInfo: fileItems.length === 1 ? (fileItems[0].lineInfo || lineInfo) : '',
        fileItems,
      };
    }
    case 'createFile':
      return { iconKind: 'codeEdit', actionVerb: 'Create', targetDisplay: baseFileName || rawFilePath || 'file', rawTarget: rawFilePath || baseFileName, lineInfo };
    case 'createDoc': {
      const docFile = String(args.fileName || args.filename || args.filePath || args.path || '');
      const docTitle = String(args.title || '').trim();
      return { iconKind: 'createDoc', actionVerb: 'Create Doc', targetDisplay: getBaseName(docFile) || truncate(docTitle, 35), rawTarget: docFile || docTitle, filePath: docFile };
    }
    case 'deleteFile':
      return { iconKind: 'deleteFile', actionVerb: 'Delete', targetDisplay: baseFileName || rawFilePath || 'file', rawTarget: rawFilePath || baseFileName };
    case 'runCommand':
      return { iconKind: 'terminal', actionVerb: 'Run command', targetDisplay: '', rawTarget: cmdText, isCommand: true };
    case 'sendTerminalInput': {
      const pid = String(args.processId || '');
      const typed = args.input !== undefined ? String(args.input) : '';
      const target = typed ? `"${truncate(typed, 18)}"${pid ? ` → ${pid}` : ''}` : pid;
      return { iconKind: 'terminal', actionVerb: 'Terminal Input', targetDisplay: target, rawTarget: typed ? `${typed} (${pid})` : pid, commandText: typed };
    }
    case 'checkTerminalStatus':
      return { iconKind: 'terminal', actionVerb: 'Terminal Status', targetDisplay: truncate(String(args.processId || ''), 35), rawTarget: String(args.processId || '') };
    case 'killProcess': {
      const targetId = String(args.processId || args.timerId || args.id || '');
      return { iconKind: 'terminal', actionVerb: 'Kill Process', targetDisplay: truncate(targetId, 35) || 'process', rawTarget: targetId };
    }
    case 'setTimer': {
      const secs = args.seconds ?? args.durationSeconds ?? args.delay;
      const lbl = String(args.label || '').trim();
      const target = secs !== undefined ? `${secs}s${lbl ? ` (${truncate(lbl, 22)})` : ''}` : lbl || 'timer';
      return { iconKind: 'terminal', actionVerb: 'Timer', targetDisplay: target, rawTarget: target };
    }
    case 'cancelTimer': {
      const tid = String(args.timerId || args.id || args.processId || '');
      return { iconKind: 'terminal', actionVerb: 'Cancel Timer', targetDisplay: truncate(tid, 35) || 'timer', rawTarget: tid };
    }
    case 'grepSearch':
    case 'semanticSearch': {
      const q = String(args.query || args.Query || args.concept || args.pattern || '').trim();
      const targetDisplay = q === '.' || q === './' ? 'workspace root' : quoteTruncate(q);
      return { iconKind: 'codeSearch', actionVerb: 'Search', targetDisplay, rawTarget: q };
    }
    case 'searchWeb': {
      const q = String(args.query || args.Query || '');
      return { iconKind: 'webSearch', actionVerb: 'Web', targetDisplay: quoteTruncate(q), rawTarget: q };
    }
    case 'fetchWebPage': {
      const url = String(args.url || args.targetUrl || args.link || args.query || '');
      return { iconKind: 'fetchPage', actionVerb: 'Fetch', targetDisplay: url ? formatCompactUrl(url) : '', rawTarget: url };
    }
    case 'openBrowserPreview':
    case 'browserNavigate': {
      const url = String(args.url || args.targetUrl || '');
      return { iconKind: 'fetchPage', actionVerb: canonical === 'browserNavigate' ? 'Browse' : 'Preview', targetDisplay: url ? formatCompactUrl(url) : '', rawTarget: url };
    }
    case 'browserClick': {
      const sel = String(args.selector || args.text || (args.x !== undefined ? `${args.x},${args.y}` : ''));
      return { iconKind: 'fetchPage', actionVerb: 'Click', targetDisplay: truncate(sel, 35) || 'element', rawTarget: sel };
    }
    case 'browserType': {
      const sel = String(args.selector || args.value || args.text || '');
      return { iconKind: 'fetchPage', actionVerb: 'Type', targetDisplay: truncate(sel, 35) || 'input', rawTarget: sel };
    }
    case 'browserMoveCursor': {
      const sel = String(args.selector || args.text || (args.x !== undefined ? `${args.x},${args.y}` : ''));
      return { iconKind: 'fetchPage', actionVerb: 'Hover', targetDisplay: truncate(sel, 35) || 'cursor', rawTarget: sel };
    }
    case 'browserScroll': {
      const dir = String(args.direction || args.selector || 'down');
      return { iconKind: 'fetchPage', actionVerb: 'Scroll', targetDisplay: truncate(dir, 30), rawTarget: dir };
    }
    case 'browserPressKey': {
      const key = String(args.key || 'Enter');
      return { iconKind: 'fetchPage', actionVerb: 'Key', targetDisplay: truncate(key, 24), rawTarget: key };
    }
    case 'browserReadPage':
      return { iconKind: 'fetchPage', actionVerb: 'Inspect Page', targetDisplay: 'DOM snapshot', rawTarget: 'DOM snapshot' };
    case 'browserWait': {
      const w = String(args.selector || (args.ms !== undefined ? `${args.ms}ms` : 'page'));
      return { iconKind: 'fetchPage', actionVerb: 'Wait', targetDisplay: truncate(w, 30), rawTarget: w };
    }
    case 'browserScreenshot': {
      const delay = args.delaySeconds ?? args.afterSeconds ?? args.waitSeconds;
      const target = args.selector
        ? truncate(String(args.selector), 30)
        : delay
          ? `in ${delay}s`
          : 'preview';
      return { iconKind: 'imageGen', actionVerb: 'Screenshot', targetDisplay: target, rawTarget: target };
    }
    case 'renderHtml': {
      const title = String(args.title || 'Live HTML Preview').trim();
      return { iconKind: 'fetchPage', actionVerb: 'Render HTML', targetDisplay: truncate(title, 35), rawTarget: title };
    }
    case 'highlightBrowserElement': {
      const selector = String(args.selector || '');
      return { iconKind: 'fetchPage', actionVerb: 'Highlight', targetDisplay: truncate(selector, 35), rawTarget: selector };
    }
    case 'inspectImage': {
      const imgPath = baseFileName || String(args.relativePath || args.path || 'image');
      return { iconKind: 'imageGen', actionVerb: 'Inspect Image', targetDisplay: truncate(imgPath, 35), rawTarget: imgPath };
    }
    case 'verifyHttpService': {
      const method = String(args.method || 'GET').toUpperCase();
      const targetUrl = String(args.url || '');
      const label = targetUrl ? `${method} ${targetUrl}` : method;
      return { iconKind: 'fetchPage', actionVerb: 'Verify HTTP', targetDisplay: truncate(label, 35), rawTarget: targetUrl };
    }
    case 'captureAppWindow': {
      const win = String(args.windowTitle || 'desktop window');
      return { iconKind: 'imageGen', actionVerb: 'Capture Window', targetDisplay: truncate(win, 35), rawTarget: win };
    }
    case 'getChatHistory': {
      const numericLimit = Number(args.limit ?? args.n);
      const userOnly = args.userOnly !== false;
      const target = Number.isFinite(numericLimit) && numericLimit > 0
        ? `last ${numericLimit} ${userOnly ? 'user' : 'msgs'}`
        : userOnly ? 'user messages' : 'all messages';
      return { iconKind: 'chatHistory', actionVerb: 'Chat History', targetDisplay: target, rawTarget: target };
    }
    case 'submitPlan': {
      const planTitle = String(args.title || '').trim();
      return { iconKind: 'plan', actionVerb: 'Plan', targetDisplay: planTitle ? truncate(planTitle, 35) : 'Implementation Plan', rawTarget: planTitle || 'Implementation Plan' };
    }
    case 'askUser': {
      const qTitle = String(args.title || '').trim();
      const firstQ = Array.isArray(args.questions) && args.questions[0]?.question
        ? String(args.questions[0].question).trim()
        : '';
      const label = qTitle || firstQ || 'User preferences';
      return {
        iconKind: 'plan',
        actionVerb: 'Ask User',
        targetDisplay: truncate(label, 35),
        rawTarget: label,
        lineInfo,
      };
    }
    case 'queryConstitution': {
      const topic = String(args.topic || args.category || '').trim() || 'all';
      return { iconKind: 'plan', actionVerb: 'Constitution', targetDisplay: truncate(topic, 35), rawTarget: topic };
    }
    case 'updateConstitution': {
      const category = String(args.category || '').trim() || 'Constitution';
      return { iconKind: 'plan', actionVerb: 'Save Rule', targetDisplay: truncate(category, 35), rawTarget: String(args.rule_description || category) };
    }
    case 'readCoordination':
      return { iconKind: 'plan', actionVerb: 'Read Coordination', targetDisplay: '', rawTarget: '.exovon/coordination.json' };
    case 'updateCoordination': {
      const label = String(args.task || args.target_symbol || baseFileName || '').trim();
      return { iconKind: 'plan', actionVerb: 'Log Coordination', targetDisplay: truncate(label, 35), rawTarget: label };
    }
    case 'queryProjectMemory': {
      const mode = String(args.mode || 'auto').trim();
      const target = mode === 'recent' && args.count !== undefined
        ? `recent ${args.count}`
        : mode === 'specific' && args.index !== undefined
        ? `session #${args.index}`
        : mode;
      return { iconKind: 'memoryGraph', actionVerb: 'Memory', targetDisplay: truncate(target, 35), rawTarget: target };
    }
    case 'queryGraph': {
      const sym = String(args.symbolName || args.symbol || args.query || '').trim();
      return { iconKind: 'memoryGraph', actionVerb: 'Graph', targetDisplay: truncate(sym, 35), rawTarget: sym };
    }
    case 'querySemanticVector': {
      const concept = String(args.concept || args.query || '').trim();
      return { iconKind: 'memoryGraph', actionVerb: 'Vector Search', targetDisplay: quoteTruncate(concept), rawTarget: concept };
    }
    case 'getWorkspaceHash':
      return { iconKind: 'memoryGraph', actionVerb: 'Workspace Hash' };
    case 'generateImage': {
      const prompt = String(args.prompt || '').trim();
      return { iconKind: 'imageGen', actionVerb: 'Generate Image', targetDisplay: prompt ? quoteTruncate(prompt, 28) : baseFileName, rawTarget: prompt || rawFilePath };
    }
    case 'spawnSubAgent': {
      const task = String(args.taskDescription || args.task || '').trim();
      return { iconKind: 'subAgent', actionVerb: 'Sub-Agent', targetDisplay: truncate(task, 35), rawTarget: task };
    }
    case 'deployToExovonCloud': {
      const proj = String(args.projectId || '').trim() || 'Exovon Cloud';
      return { iconKind: 'cloudDeploy', actionVerb: 'Deploy', targetDisplay: proj, rawTarget: proj };
    }
    case 'listAvailableTools': {
      const cat = String(args.category || 'all').trim() || 'all';
      return { iconKind: 'toolbox', actionVerb: 'List Tools', targetDisplay: cat, rawTarget: cat };
    }
    case 'compactContext':
      return { iconKind: 'compact', actionVerb: 'Compacted context', targetDisplay: '', rawTarget: '' };
    case 'useSkill': {
      const skillName = String(args.name || args.skill || args.skillName || args.id || '').replace(/^\//, '').trim();
      return {
        iconKind: 'plan',
        actionVerb: 'Skill',
        targetDisplay: skillName ? `/${truncate(skillName, 34)}` : 'SKILL.md',
        rawTarget: skillName || 'SKILL.md',
      };
    }
    default:
      return null;
  }
}

export function resolveToolStepMeta(input: ToolStepMetaInput): ResolvedToolStepMeta {
  const args = parseToolPayload(input.content);
  const filePath = String(
    input.filePath || args.relativePath || args.file_path || args.filePath ||
    args.filepath || args.TargetFile || args.target_file || args.targetFile ||
    args.TargetPath || args.target_path || args.targetPath ||
    args.AbsolutePath || args.absolutePath || args.SearchPath ||
    args.DirectoryPath || args.outputPath || args.file || args.path ||
    args.filename || args.fileName || args.file_name || args.directory || args.dir || ''
  );
  const baseFileName = getBaseName(filePath);
  const lineInfo = extractLineInfo(args, input.output, input.lineInfo);
  const cmdText = String(args.CommandLine || args.command || '');
  const canonical = canonicalizeToolName(input.toolName);
  const isCommand = canonical === 'runCommand' || Boolean(cmdText);

  const base: ResolvedToolStepMeta = {
    canonicalToolName: '',
    iconKind: 'toolbox',
    actionVerb: input.actionVerb || 'Tool',
    targetDisplay: '',
    rawTarget: '',
    lineInfo: '',
    filePath,
    parsedPayload: args,
    isCommand,
    commandText: cmdText || (typeof input.content === 'string' ? input.content : ''),
  };

  if (input.type === 'think') {
    return { ...base, iconKind: 'think', actionVerb: input.actionVerb || 'Think', filePath: '', isCommand: false, commandText: '' };
  }

  if (input.type === 'log') {
    const labelText = `${input.title || ''} ${input.content || ''}`;
    let iconKind: ToolIconKind = VALID_ICON_KINDS.has(input.iconKind || '') ? (input.iconKind as ToolIconKind) : 'log';
    if (iconKind === 'log') {
      if (input.id?.startsWith('auto-compact-') || labelText.includes('KV Compacted')) iconKind = 'compact';
      else if (labelText.includes('Plan approved') || labelText.includes('Plan submitted')) iconKind = 'plan';
    }
    return { ...base, iconKind, actionVerb: input.actionVerb || 'Log', targetDisplay: input.targetDisplay || '', filePath: '', isCommand: false, commandText: '' };
  }

  const matched = buildToolOverrides(canonical, args, filePath, baseFileName, lineInfo, cmdText, input.output);
  if (matched) {
    return {
      ...base,
      canonicalToolName: canonical,
      ...matched,
      ...(canonical === 'compactContext' && input.targetDisplay ? { targetDisplay: input.targetDisplay, rawTarget: input.targetDisplay } : {}),
    };
  }

  const rawName = input.toolName || '';
  const url = String(args.url || args.targetUrl || args.link || '');
  const genericQuery = String(args.query || args.concept || args.prompt || args.selector || args.symbolName || args.topic || args.task || '');
  const fallbackTarget = input.targetDisplay ||
    (url ? formatCompactUrl(url) : '') ||
    baseFileName ||
    (cmdText ? truncate(cmdText, 35) : '') ||
    (genericQuery ? quoteTruncate(genericQuery) : '');

  return {
    ...base,
    canonicalToolName: canonical,
    iconKind: rawName ? inferIconKindFromName(rawName) : (VALID_ICON_KINDS.has(input.iconKind || '') ? (input.iconKind as ToolIconKind) : 'toolbox'),
    actionVerb: rawName ? formatFallbackToolVerb(rawName) : (input.actionVerb || 'Tool'),
    targetDisplay: fallbackTarget,
    rawTarget: url || filePath || cmdText || genericQuery || fallbackTarget,
    lineInfo,
  };
}
