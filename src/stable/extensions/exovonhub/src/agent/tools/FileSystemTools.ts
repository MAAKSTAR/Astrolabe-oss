import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';
import { ASTChunker } from './ASTChunker';
import { DiagnosticsService } from './DiagnosticsService';
import {
  isPathInsideRoot,
  normalizeSearchIncludePattern,
  normalizeWorkspaceAgentPath,
  resolveSafeWorkspacePath,
} from './workspacePath';
import {
  type GrepMatch,
  fallbackNodeGrepSearch,
  runRipgrepSearch,
} from './grepSearchHelper';
import {
  type MultiReadFilesInput,
  type MultiReadOptions,
  type MultiReplaceChunkInput,
  type MultiReplaceFilesInput,
  executeMultiReadFiles,
  executeMultiReplaceFiles,
} from './MultiFileTools';
import { buildEditFailureSnippet } from './editFailureContext';

export interface FileSystemToolsInterface {
  listDir(relativePath: string): Promise<string>;
  viewFile(relativePath: string, startLine?: number, endLine?: number): Promise<string>;
  multiReadFiles(
    input: MultiReadFilesInput,
    options?: MultiReadOptions & { onFileRead?: (relativePath: string, startLine: number, endLine: number) => void | Promise<void> },
  ): Promise<string>;
  replaceFileContent(relativePath: string, targetContent: string, replacementContent: string): Promise<string>;
  multiReplaceFileContent(relativePath: string, startLine: number, endLine: number, replacementContent: string): Promise<string>;
  multiReplaceFileContent(relativePath: string, chunks: MultiReplaceChunkInput[]): Promise<string>;
  multiReplaceFileContentChunks(relativePath: string, chunks: MultiReplaceChunkInput[]): Promise<string>;
  multiReplaceFiles(
    edits: MultiReplaceFilesInput,
    options?: { onFileEdited?: (relativePath: string, startLine: number, endLine: number) => void | Promise<void> },
  ): Promise<string>;
  createFile(relativePath: string, content: string): Promise<string>;
  deleteFile(relativePath: string): Promise<string>;
  grepSearch(query: string, includePattern?: string): Promise<string>;
}

export class FileSystemTools implements FileSystemToolsInterface {
  private workspaceRoot: string;
  private targetRoot: string;
  private shadowPath: string = '';
  private shadowInitialized: boolean = false;
  
  // Phase 2: Cryptographic Indexing (Merkle Tree)
  private fileHashes: Map<string, string> = new Map();
  private dirHashes: Map<string, string> = new Map();
  private fsWatcher: vscode.FileSystemWatcher | null = null;
  private isIndexing: boolean = false;
  private diagnosticsService?: DiagnosticsService;

  // Checkpointing & Change Tracking
  private modifiedFiles: Set<string> = new Set();
  private createdFiles: Set<string> = new Set();
  private deletedFiles: Set<string> = new Set();

  constructor() {
    this.workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
    this.targetRoot = this.workspaceRoot;
    
    // Initialize Merkle Indexing in background
    if (this.workspaceRoot) {
      this.initializeMerkleTree().catch(e => console.error('Failed to init Merkle Tree:', e));
    }
  }

  public getTouchedFiles(): { modified: string[]; created: string[]; deleted: string[] } {
    return {
      modified: Array.from(this.modifiedFiles),
      created: Array.from(this.createdFiles),
      deleted: Array.from(this.deletedFiles)
    };
  }

  public resetTouchedFiles(): void {
    this.modifiedFiles.clear();
    this.createdFiles.clear();
    this.deletedFiles.clear();
  }

  public getWorkspaceRoot(): string {
    return this.workspaceRoot;
  }

  public initDiagnostics(shadowRoot: string) {
    if (!this.diagnosticsService && this.workspaceRoot) {
      this.diagnosticsService = new DiagnosticsService(this.workspaceRoot, shadowRoot);
    }
  }

  public getTargetRoot(): string {
    return this.targetRoot;
  }

  private normalizeAgentPath(p: string): string {
    return normalizeWorkspaceAgentPath(p, this.workspaceRoot);
  }

  public dispose() {
    if (this.fsWatcher) {
      this.fsWatcher.dispose();
      this.fsWatcher = null;
    }
    this.fileHashes.clear();
    this.dirHashes.clear();
  }

  /**
   * Copy-on-Write Shadow Workspace.
   * Instead of cloning the entire workspace upfront (20,000+ I/O ops),
   * we only create the shadow directory. Files are lazily copied into
   * the shadow on first write via ensureShadowFile().
   * Reads go directly to the real workspace unless the file has already
   * been copied into the shadow.
   */
  public async enableShadowWorkspace(): Promise<string> {
    try {
      if (!this.workspaceRoot) {
        return 'Error: No open workspace root found. Please open a folder before running agent commands.';
      }
      this.shadowPath = path.resolve(this.workspaceRoot, '.exovon-shadow');
      
      // Do NOT clean previous shadow remnants here to prevent deleting unapproved drafts
      // between chat turns.
      if (!fs.existsSync(this.shadowPath)) {
        fs.mkdirSync(this.shadowPath, { recursive: true });
      }

      this.targetRoot = this.shadowPath;
      this.shadowInitialized = true;
      this.initDiagnostics(this.shadowPath);
      return `Copy-on-Write Shadow Sandbox provisioned at: ${this.shadowPath} (zero files copied upfront)`;
    } catch (e: any) {
      return `Error provisioning Shadow Sandbox: ${e.message}`;
    }
  }

  /**
   * Reverts all pending changes by completely destroying the shadow sandbox.
   */
  public async clearShadowWorkspace(): Promise<string> {
    try {
      if (this.shadowPath && fs.existsSync(this.shadowPath)) {
        await fs.promises.rm(this.shadowPath, { recursive: true, force: true });
      }
      this.shadowInitialized = false;
      this.targetRoot = this.workspaceRoot; // Reset resolution to real workspace
      return `Sandbox changes reverted successfully.`;
    } catch (e: any) {
      return `Failed to revert sandbox: ${e.message}`;
    }
  }

  // ============================================================================
  // PHASE 2: CRYPTOGRAPHIC MERKLE TREE INDEXING
  // ============================================================================

  /**
   * Initializes the Merkle Tree by scanning the workspace and setting up a file watcher.
   * Runs asynchronously to avoid blocking the Extension Host.
   */
  private async initializeMerkleTree(): Promise<void> {
    if (this.isIndexing) { return; }
    this.isIndexing = true;

    try {
      await this.buildTree(this.workspaceRoot);
      this.setupFileWatcher();
    } catch (e) {
      console.error('Merkle Tree Build Error:', e);
    } finally {
      this.isIndexing = false;
    }
  }

  /**
   * Recursively builds the Merkle tree. Excludes massive/irrelevant directories.
   */
  private async buildTree(rootDirPath: string): Promise<string> {
    const ignoreList = ['.git', 'node_modules', '.exovon-shadow', 'dist', 'build', '.next'];
    
    // Iterative post-order traversal to build dir hashes bottom-up without stack overflow
    const dirsToProcess: string[] = [];
    const stack = [rootDirPath];
    const dirChildren = new Map<string, { files: string[], dirs: string[] }>();
    
    while (stack.length > 0) {
      const currentDir = stack.pop()!;
      const basename = path.basename(currentDir);
      if (ignoreList.includes(basename)) { continue; }
      
      dirsToProcess.push(currentDir);
      const files: string[] = [];
      const dirs: string[] = [];
      
      try {
        const entries = await fs.promises.readdir(currentDir, { withFileTypes: true });
        for (const entry of entries) {
           const fullPath = path.join(currentDir, entry.name);
           if (entry.isDirectory()) {
             dirs.push(fullPath);
             stack.push(fullPath);
           } else if (entry.isFile()) {
             files.push(fullPath);
           }
        }
      } catch (e) {
         // Gracefully ignore unreadable dirs
      }
      
      dirChildren.set(currentDir, { files: files.sort(), dirs: dirs.sort() });
    }
    
    for (let i = dirsToProcess.length - 1; i >= 0; i--) {
       const dir = dirsToProcess[i];
       const children = dirChildren.get(dir);
       if (!children) { continue; }
       
       let combinedHashes = '';
       
       for (const childDir of children.dirs) {
          const dh = this.dirHashes.get(childDir);
          if (dh) { combinedHashes += dh; }
       }
       
       for (const file of children.files) {
          const fh = await this.computeFileHash(file);
          if (fh) {
             this.fileHashes.set(file, fh);
             combinedHashes += fh;
          }
       }
       
       const dirHash = crypto.createHash('sha256').update(combinedHashes).digest('hex');
       this.dirHashes.set(dir, dirHash);
    }
    
    return this.dirHashes.get(rootDirPath) || '';
  }

  private async computeFileHash(filePath: string): Promise<string | null> {
    try {
      const content = await fs.promises.readFile(filePath);
      return crypto.createHash('sha256').update(content).digest('hex');
    } catch (e) {
      return null;
    }
  }

  /**
   * Sets up an incremental VS Code file watcher to update hashes without full rescans.
   */
  private setupFileWatcher() {
    if (this.fsWatcher) {
      this.fsWatcher.dispose();
    }

    this.fsWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(this.workspaceRoot, '**/*'));

    const updateFile = async (uri: vscode.Uri) => {
      if (this.shouldIgnore(uri.fsPath)) { return; }
      const hash = await this.computeFileHash(uri.fsPath);
      if (hash) {
        this.fileHashes.set(uri.fsPath, hash);
        await this.propagateHashUpdate(path.dirname(uri.fsPath));
      }
    };

    const deleteFile = async (uri: vscode.Uri) => {
      if (this.shouldIgnore(uri.fsPath)) { return; }
      this.fileHashes.delete(uri.fsPath);
      await this.propagateHashUpdate(path.dirname(uri.fsPath));
    };

    this.fsWatcher.onDidChange(updateFile);
    this.fsWatcher.onDidCreate(updateFile);
    this.fsWatcher.onDidDelete(deleteFile);
  }

  private shouldIgnore(filePath: string): boolean {
    const ignoreList = ['/.git/', '/node_modules/', '/.exovon-shadow/', '/dist/', '/build/', '/.next/'];
    return ignoreList.some(ignore => filePath.includes(ignore));
  }

  /**
   * Recalculates the directory hash and propagates it up to the root.
   */
  private async propagateHashUpdate(dirPath: string): Promise<void> {
    let currentDir = dirPath;
    while (currentDir.startsWith(this.workspaceRoot) && currentDir.length >= this.workspaceRoot.length) {
      let combinedHashes = '';
      try {
        const entries = await fs.promises.readdir(currentDir, { withFileTypes: true });
        const files: string[] = [];
        const dirs: string[] = [];
        const ignoreList = ['.git', 'node_modules', '.exovon-shadow', 'dist', 'build', '.next'];
        
        for (const entry of entries) {
          if (ignoreList.includes(entry.name)) { continue; }
          const fullPath = path.join(currentDir, entry.name);
          if (entry.isDirectory()) { dirs.push(fullPath); }
          else if (entry.isFile()) { files.push(fullPath); }
        }
        
        dirs.sort();
        files.sort();
        
        for (const childDir of dirs) {
          const dh = this.dirHashes.get(childDir);
          if (dh) { combinedHashes += dh; }
        }
        
        for (const file of files) {
          const fh = this.fileHashes.get(file);
          if (fh) { combinedHashes += fh; }
        }
        
        const dirHash = crypto.createHash('sha256').update(combinedHashes).digest('hex');
        this.dirHashes.set(currentDir, dirHash);
      } catch (e) {
        // If directory becomes unreadable or deleted, remove its hash
        this.dirHashes.delete(currentDir);
      }

      const parentDir = path.dirname(currentDir);
      if (parentDir === currentDir) { break; } // reached root
      currentDir = parentDir;
    }
  }

  /**
   * Exposed Tool for Agent: Get the O(1) Merkle root hash of the workspace.
   */
  public async getWorkspaceHash(): Promise<string> {
    if (this.isIndexing) {
      return 'Status: Indexing in progress. Hash unavailable until complete.';
    }
    const rootHash = this.dirHashes.get(this.workspaceRoot);
    return rootHash ? `Workspace Root Merkle Hash: ${rootHash}` : 'Error: Workspace hash not found.';
  }

  // ============================================================================
  // END PHASE 2
  // ============================================================================

  /**
   * Lazily copies a file from real workspace into the shadow on first write.
   * This is the core of the Copy-on-Write optimization.
   */
  private async ensureShadowFile(relativePath: string): Promise<void> {
    if (!this.shadowInitialized) { return; }

    const shadowFilePath = path.resolve(this.shadowPath, relativePath);
    const realFilePath = path.resolve(this.workspaceRoot, relativePath);

    // Already in shadow — no copy needed
    if (fs.existsSync(shadowFilePath)) { return; }

    // Ensure parent directories exist in shadow
    const shadowDir = path.dirname(shadowFilePath);
    if (!fs.existsSync(shadowDir)) {
      fs.mkdirSync(shadowDir, { recursive: true });
    }

    // Copy from real workspace if the source exists
    if (fs.existsSync(realFilePath)) {
      await fs.promises.copyFile(realFilePath, shadowFilePath);
    }
  }

  /**
   * Resolves a relative path, using Copy-on-Write logic:
   * - For reads: prefer shadow if it exists, otherwise fall through to real workspace
   * - For writes: always resolve to shadow (ensureShadowFile must be called first)
   */
  private resolveReadPath(relativePath: string): string {
    if (this.shadowInitialized) {
      const shadowFile = resolveSafeWorkspacePath(this.shadowPath, relativePath, this.workspaceRoot);
      if (fs.existsSync(shadowFile)) {
        return shadowFile;
      }
    }
    // Fall through to real workspace for reads
    if (!this.workspaceRoot) {
      throw new Error(`Error: No open workspace folder found. There is currently no open project folder in Astrolabe. Please tell the user to open a workspace folder using "Open Folder" (or File > Open Folder). Coding and file-modifying tools are disabled until a folder is open.`);
    }
    return resolveSafeWorkspacePath(this.workspaceRoot, relativePath, this.workspaceRoot);
  }

  private resolveWritePath(relativePath: string): string {
    if (this.shadowInitialized) {
      return resolveSafeWorkspacePath(this.shadowPath, relativePath, this.workspaceRoot);
    }
    if (!this.workspaceRoot) {
      throw new Error(`Error: No open workspace folder found. There is currently no open project folder in Astrolabe. Please tell the user to open a workspace folder using "Open Folder" (or File > Open Folder). Coding and file-modifying tools are disabled until a folder is open.`);
    }
    return resolveSafeWorkspacePath(this.workspaceRoot, relativePath, this.workspaceRoot);
  }

  /**
   * List directory contents strictly within the active workspace (or shadow).
   */
  public async listDir(relativePath: string): Promise<string> {
    if (!this.workspaceRoot) {
      return 'Error: No open workspace folder found. There is currently no open project folder in Astrolabe. Please tell the user to open a workspace folder using "Open Folder" (or File > Open Folder). Coding and file-modifying tools are disabled until a folder is open.';
    }
    relativePath = this.normalizeAgentPath(relativePath);
    try {
      const realPath = resolveSafeWorkspacePath(this.workspaceRoot, relativePath, this.workspaceRoot);
      const mergedFiles = new Map<string, { name: string; isDir: boolean; type: string }>();

      // Read from Real Workspace
      if (fs.existsSync(realPath)) {
        const uri = vscode.Uri.file(realPath);
        const files = await vscode.workspace.fs.readDirectory(uri);
        files.forEach(([name, type]) => {
          const isDir = type === vscode.FileType.Directory;
          mergedFiles.set(name, { name, isDir, type: isDir ? 'directory' : 'file' });
        });
      }

      // Merge with Shadow Workspace
      if (this.shadowInitialized) {
        const shadowPath = resolveSafeWorkspacePath(this.shadowPath, relativePath, this.workspaceRoot);
        if (fs.existsSync(shadowPath)) {
          const uri = vscode.Uri.file(shadowPath);
          const shadowFiles = await vscode.workspace.fs.readDirectory(uri);
          shadowFiles.forEach(([name, type]) => {
            const isDir = type === vscode.FileType.Directory;
            // Overwrites or adds seamlessly
            mergedFiles.set(name, { name, isDir, type: isDir ? 'directory' : 'file' });
          });
        }
      }

      const fileList = Array.from(mergedFiles.values());
      return JSON.stringify(fileList, null, 2);
    } catch (error: any) {
      if (error.message.includes('ENOENT') || error.message.includes('EntryNotFound')) {
        return `Directory not found: "${relativePath}". Workspace root is "${this.workspaceRoot}".`;
      }
      return `Error listing directory: ${error.message}`;
    }
  }

  /**
   * View the contents of a file (supports line ranges).
   * Reads from shadow if file exists there, otherwise reads from real workspace.
   */
  public async viewFile(relativePath: string, startLine?: number, endLine?: number): Promise<string> {
    relativePath = this.normalizeAgentPath(relativePath);
    if (!relativePath || relativePath === '.') {
      return 'Error viewing file: Missing file path. Pass a file path inside the active workspace (or use listDir to inspect a directory).';
    }
    try {
      const fullPath = this.resolveReadPath(relativePath);
      if (fs.existsSync(fullPath) && fs.statSync(fullPath).isDirectory()) {
        return `Error viewing file: "${relativePath}" is a directory. Use listDir instead.`;
      }
      const uri = vscode.Uri.file(fullPath);
      const contentBuffer = await vscode.workspace.fs.readFile(uri);
      const content = new TextDecoder('utf-8').decode(contentBuffer);
      const lines = content.split('\n');
      const totalLines = lines.length;

      const start = startLine ? Math.max(1, startLine) : 1;
      const end = endLine ? Math.min(totalLines, endLine) : totalLines;

      const header = `File: "${relativePath}" (${totalLines} lines total)${startLine || endLine ? ` Showing lines ${start} to ${end}:` : ''}\n`;
      const padWidth = Math.max(3, String(end).length);

      const numberedLines = lines.slice(start - 1, end).map((line, idx) => {
        const lineNum = String(start + idx).padStart(padWidth, ' ');
        return `${lineNum} | ${line}`;
      }).join('\n');

      return header + numberedLines;
    } catch (error: any) {
      if (error.message.includes('ENOENT') || error.message.includes('EntryNotFound')) {
        return `File not found: "${relativePath}". Please verify the path and try again.`;
      }
      return `Error viewing file: ${error.message}`;
    }
  }

  /**
   * Read multiple workspace files (with optional per-file line ranges) in one batch.
   */
  public async multiReadFiles(
    input: MultiReadFilesInput,
    options?: MultiReadOptions & { onFileRead?: (relativePath: string, startLine: number, endLine: number) => void | Promise<void> },
  ): Promise<string> {
    return executeMultiReadFiles(
      {
        workspaceRoot: this.workspaceRoot,
        resolveReadPath: (rel) => this.resolveReadPath(rel),
        readFile: async (fullPath) => {
          const contentBuffer = await vscode.workspace.fs.readFile(vscode.Uri.file(fullPath));
          return new TextDecoder('utf-8').decode(contentBuffer);
        },
        onFileRead: options?.onFileRead,
        maxLinesPerFile: options?.maxLinesPerFile,
        maxBytesPerFile: options?.maxBytesPerFile,
      },
      input,
      options,
    );
  }

  /**
   * Apply batched multi-file and multi-chunk edits atomically per target file.
   */
  public async multiReplaceFiles(
    edits: MultiReplaceFilesInput,
    options?: { onFileEdited?: (relativePath: string, startLine: number, endLine: number) => void | Promise<void> },
  ): Promise<string> {
    return executeMultiReplaceFiles(
      {
        workspaceRoot: this.workspaceRoot,
        resolveReadPath: (rel) => this.resolveReadPath(rel),
        resolveWritePath: (rel) => this.resolveWritePath(rel),
        ensureShadowFile: (rel) => this.ensureShadowFile(rel),
        readFile: async (fullPath) => {
          const contentBuffer = await vscode.workspace.fs.readFile(vscode.Uri.file(fullPath));
          return new TextDecoder('utf-8').decode(contentBuffer);
        },
        writeFile: async (fullPath, updatedContent) => {
          await vscode.workspace.fs.writeFile(vscode.Uri.file(fullPath), new TextEncoder().encode(updatedContent));
        },
        modifiedFiles: this.modifiedFiles,
        diagnosticsService: this.diagnosticsService,
        onFileEdited: options?.onFileEdited,
      },
      edits,
    );
  }

  /**
   * Apply multiple non-adjacent replacement chunks within a single file.
   */
  public async multiReplaceFileContentChunks(
    relativePath: string,
    chunks: MultiReplaceChunkInput[],
    options?: { onFileEdited?: (relativePath: string, startLine: number, endLine: number) => void | Promise<void> },
  ): Promise<string> {
    return this.multiReplaceFiles({ relativePath, chunks }, options);
  }

  /**
   * Apply a robust line-range replacement (or multi-chunk array) to a file.
   * Uses Copy-on-Write: lazily copies the file into shadow before writing.
   */
  public multiReplaceFileContent(relativePath: string, startLine: number, endLine: number, replacementContent: string): Promise<string>;
  public multiReplaceFileContent(relativePath: string, chunks: MultiReplaceChunkInput[]): Promise<string>;
  public async multiReplaceFileContent(
    relativePath: string,
    startLineOrChunks: number | MultiReplaceChunkInput[],
    endLine: number = 1,
    replacementContent: string = '',
  ): Promise<string> {
    if (Array.isArray(startLineOrChunks)) {
      return this.multiReplaceFileContentChunks(relativePath, startLineOrChunks);
    }
    if (typeof startLineOrChunks === 'object' && startLineOrChunks !== null) {
      return this.multiReplaceFiles({ relativePath, ...(startLineOrChunks as Record<string, unknown>) });
    }
    const startLine = startLineOrChunks;
    relativePath = this.normalizeAgentPath(relativePath);
    if (!relativePath || relativePath === '.') {
      return 'Error modifying file: Missing file path. Provide a file path inside the active workspace (e.g. "src/index.ts").';
    }
    try {
      // CoW: ensure file exists in shadow before modifying
      await this.ensureShadowFile(relativePath);

      const fullPath = this.resolveWritePath(relativePath);
      const uri = vscode.Uri.file(fullPath);
      const contentBuffer = await vscode.workspace.fs.readFile(uri);
      const content = new TextDecoder('utf-8').decode(contentBuffer);
      const lines = content.split('\n');

      const start = Math.max(1, startLine) - 1;
      const end = Math.min(lines.length, endLine);

      if (start > end || start >= lines.length) {
        const ctx = buildEditFailureSnippet(lines, {
          relativePath,
          startLine: Math.max(1, Math.min(lines.length, startLine || lines.length)),
          endLine: lines.length,
        });
        return `Error: Invalid line range specified (${startLine} - ${endLine}). File only has ${lines.length} lines.${ctx}`;
      }

      lines.splice(start, end - start, replacementContent);
      
      const updatedContent = lines.join('\n');
      await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(updatedContent));
      this.modifiedFiles.add(relativePath);

      let diagInfo = '';
      if (this.diagnosticsService && (relativePath.endsWith('.ts') || relativePath.endsWith('.tsx') || relativePath.endsWith('.js') || relativePath.endsWith('.jsx'))) {
        diagInfo = this.diagnosticsService.getDiagnosticsForFile(relativePath);
      }
      return `Successfully modified lines ${startLine}-${endLine} of file: "${relativePath}" (Showing lines ${startLine} to ${Math.max(startLine, startLine + replacementContent.split('\n').length - 1)})` + diagInfo;
    } catch (error: any) {
      return `Error modifying file: ${error.message}`;
    }
  }

  /**
   * Apply a single string replacement to a file (legacy fallback).
   * Uses Copy-on-Write.
   */
  public async replaceFileContent(relativePath: string, targetContent: string, replacementContent: string): Promise<string> {
    relativePath = this.normalizeAgentPath(relativePath);
    try {
      // CoW: ensure file exists in shadow before modifying
      await this.ensureShadowFile(relativePath);

      const fullPath = this.resolveWritePath(relativePath);
      const uri = vscode.Uri.file(fullPath);
      const contentBuffer = await vscode.workspace.fs.readFile(uri);
      const content = new TextDecoder('utf-8').decode(contentBuffer);

      if (!content.includes(targetContent)) {
        const ctx = buildEditFailureSnippet(content.split('\n'), {
          relativePath,
          searchText: targetContent,
        });
        return `Error: Target content was not found in the file. Exact match required including whitespace/newlines.${ctx}`;
      }

      const occurrences = content.split(targetContent).length - 1;
      if (occurrences > 1) {
        const lines = content.split('\n');
        const duplicateStarts1: number[] = [];
        let scanIdx = 0;
        while (duplicateStarts1.length < 6) {
          const hit = content.indexOf(targetContent, scanIdx);
          if (hit === -1) break;
          duplicateStarts1.push(content.slice(0, hit).split('\n').length);
          scanIdx = hit + Math.max(1, targetContent.length);
        }
        const ctx = buildEditFailureSnippet(lines, {
          relativePath,
          searchText: targetContent,
          duplicateStarts1,
        });
        return `Error: Target content is not unique. Found ${occurrences} occurrences in the file. Please specify a unique block or line range.${ctx}`;
      }

      const updatedContent = content.replace(targetContent, replacementContent);
      await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(updatedContent));
      this.modifiedFiles.add(relativePath);

      return `Successfully modified file: "${relativePath}"`;
    } catch (error: any) {
      return `Error modifying file: ${error.message}`;
    }
  }

  /**
   * Phase 3: Speculative Edits (Fast Apply)
   * Replaces a specific block of code using a deterministic fuzzy-matching algorithm.
   * Tolerates minor whitespace and indentation drift to prevent patch failures.
   */
  public async applyPatch(relativePath: string, searchBlock: string, replaceBlock: string): Promise<string> {
    relativePath = this.normalizeAgentPath(relativePath);
    if (!relativePath || relativePath === '.') {
      return 'Error applying patch: Missing file path. Provide a file path inside the active workspace (e.g. "src/index.ts").';
    }
    if (!searchBlock || typeof searchBlock !== 'string') {
      return 'Error: searchBlock must be a non-empty string. Provide the exact text to replace.';
    }
    if (typeof replaceBlock !== 'string') {
      replaceBlock = String(replaceBlock ?? '');
    }
    try {
      await this.ensureShadowFile(relativePath);

      const fullPath = this.resolveWritePath(relativePath);
      const uri = vscode.Uri.file(fullPath);
      const contentBuffer = await vscode.workspace.fs.readFile(uri);
      const content = new TextDecoder('utf-8').decode(contentBuffer);

      const fileLines = content.split('\n');
      const searchLines = searchBlock.split('\n');

      if (searchLines.length === 0 || (searchLines.length === 1 && searchLines[0].trim() === '')) {
         return 'Error: Search block is empty.';
      }

      // Fuzzy matching: ignore leading/trailing whitespace and normalize CR/LF
      const normalize = (line: string) => line.trim().replace(/\r/g, '');
      const normalizedSearch = searchLines.map(normalize);

      let matchStartIndex = -1;
      let matchEndIndex = -1;
      let matchCount = 0;
      const matchedStarts1: number[] = [];

      for (let i = 0; i <= fileLines.length - normalizedSearch.length; i++) {
        let isMatch = true;
        let searchOffset = 0;

        while (searchOffset < normalizedSearch.length) {
          const sLine = normalizedSearch[searchOffset];
          const fLine = normalize(fileLines[i + searchOffset]);

          if (sLine !== fLine) {
            isMatch = false;
            break;
          }

          searchOffset++;
        }

        if (isMatch) {
          matchCount++;
          matchedStarts1.push(i + 1);
          matchStartIndex = i;
          matchEndIndex = i + normalizedSearch.length - 1; // inclusive
        }
      }

      if (matchCount === 0) {
        // Fallback: Try strict exact substring match if fuzzy failed (sometimes LLM outputs exact spacing but missing empty lines)
        const exactMatchIndex = content.indexOf(searchBlock);
        if (exactMatchIndex !== -1) {
           const before = content.slice(0, exactMatchIndex);
           const after = content.slice(exactMatchIndex + searchBlock.length);
           const updated = before + replaceBlock + after;
           await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(updated));
           
           let diagInfo = '';
           if (this.diagnosticsService && (relativePath.endsWith('.ts') || relativePath.endsWith('.tsx') || relativePath.endsWith('.js') || relativePath.endsWith('.jsx'))) {
             diagInfo = this.diagnosticsService.getDiagnosticsForFile(relativePath);
           }
           return `Successfully applied patch (exact fallback) to: "${relativePath}"` + diagInfo;
        }
        const ctx = buildEditFailureSnippet(fileLines, {
          relativePath,
          searchText: searchBlock,
        });
        return `Error: Could not locate the SEARCH block in the file. Ensure you provide enough unique context lines.${ctx}`;
      }

      if (matchCount > 1) {
        const ctx = buildEditFailureSnippet(fileLines, {
          relativePath,
          searchText: searchBlock,
          duplicateStarts1: matchedStarts1,
        });
        return `Error: The SEARCH block is not unique. Found ${matchCount} matches. Please include more surrounding context in your SEARCH block.${ctx}`;
      }

      // We have exactly 1 fuzzy match. Replace the lines.
      const beforeLines = fileLines.slice(0, matchStartIndex);
      const afterLines = fileLines.slice(matchEndIndex + 1);
      
      const updatedLines = [...beforeLines, replaceBlock, ...afterLines];
      const updatedContent = updatedLines.join('\n');
      
      await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(updatedContent));
      this.modifiedFiles.add(relativePath);

      let diagInfo = '';
      if (this.diagnosticsService && (relativePath.endsWith('.ts') || relativePath.endsWith('.tsx') || relativePath.endsWith('.js') || relativePath.endsWith('.jsx'))) {
        diagInfo = this.diagnosticsService.getDiagnosticsForFile(relativePath);
      }
      const patchStartLine = matchStartIndex + 1;
      const patchEndLine = Math.max(patchStartLine, patchStartLine + replaceBlock.split('\n').length - 1);
      return `Successfully applied patch to: "${relativePath}" (Showing lines ${patchStartLine} to ${patchEndLine})` + diagInfo;
    } catch (error: any) {
      return `Error applying patch: ${error.message}`;
    }
  }

  /**
   * Phase 4: AST Semantic Search
   * Replaces traditional keyword grep for TS/JS files by returning full semantic blocks (classes, methods).
   */
  public async semanticSearch(query: string, includePattern: string = '**/*'): Promise<string> {
    try {
      if (!this.workspaceRoot) {
        return 'Error: No open workspace folder found. There is currently no open project folder in Astrolabe. Please tell the user to open a workspace folder using "Open Folder" (or File > Open Folder). Coding and file-modifying tools are disabled until a folder is open.';
      }
      const results: Array<{ file: string; type: string; name: string; matchLines: string }> = [];
      const excludePattern = '{**/node_modules/**,**/dist/**,**/.git/**,**/out/**,**/.exovon-shadow/**}';
      const resolvedPattern = normalizeSearchIncludePattern(includePattern, this.workspaceRoot);

      const files = await vscode.workspace.findFiles(resolvedPattern, excludePattern, 1000);
      
      for (const file of files) {
        const ext = path.extname(file.fsPath).toLowerCase();
        
        // Fast pre-filter: does the file even contain the query?
        const contentBuffer = await vscode.workspace.fs.readFile(file);
        const content = new TextDecoder('utf-8').decode(contentBuffer);
        
        if (!content.toLowerCase().includes(query.toLowerCase())) {
          continue;
        }

        const relativeFile = path.relative(this.workspaceRoot, file.fsPath);

        if (['.ts', '.tsx', '.js', '.jsx'].includes(ext)) {
          // Use AST Chunking
          try {
            const chunks = ASTChunker.extractChunks(file.fsPath, content);
            for (const chunk of chunks) {
              if (chunk.name.toLowerCase().includes(query.toLowerCase()) || chunk.content.toLowerCase().includes(query.toLowerCase())) {
                const truncatedContent = chunk.content.length > 600 
                  ? chunk.content.substring(0, 550) + '\n... [content truncated]' 
                  : chunk.content;
                results.push({
                  file: relativeFile,
                  type: chunk.type,
                  name: chunk.name,
                  matchLines: truncatedContent
                });
                if (results.length >= 6) { break; }
              }
            }
          } catch (e) {
            // Ignore AST errors and fallback
          }
        }
        
        if (results.length >= 6) { break; }
      }
      
      if (results.length > 0) {
        return JSON.stringify(results.slice(0, 6), null, 2);
      }
      
      // Fallback to standard grepSearch if no AST matches or non-JS files
      return await this.grepSearch(query, includePattern);
      
    } catch (error: any) {
      return `Error during semantic search: ${error.message}`;
    }
  }

  /**
   * Optimized search using child_process ripgrep (bundled with VS Code).
   * Falls back to manual file-read if rg is not available.
   */
  public async grepSearch(query: string, includePattern: string = '**/*'): Promise<string> {
    try {
      if (!this.workspaceRoot) {
        return 'Error: No open workspace folder found. There is currently no open project folder in Astrolabe. Please tell the user to open a workspace folder using "Open Folder" (or File > Open Folder). Coding and file-modifying tools are disabled until a folder is open.';
      }
      if (!query || !String(query).trim()) {
        return 'Error: Search query cannot be empty.';
      }

      let results: GrepMatch[] = [];

      // Try bundled native ripgrep first (respecting includePattern & exit status 1 = zero matches)
      try {
        results = runRipgrepSearch({
          query,
          workspaceRoot: this.workspaceRoot,
          includePattern,
          appRoot: vscode.env.appRoot,
          maxResults: 50,
        });
      } catch (_rgError) {
        // Ripgrep unavailable or failed — fallback to fast Node recursive workspace scan
        results = fallbackNodeGrepSearch({
          query,
          workspaceRoot: this.workspaceRoot,
          includePattern,
          maxResults: 50,
        });
      }

      if (results.length === 0) {
        return `No matches found for query: "${query}" (includePattern="${includePattern}")`;
      }

      return JSON.stringify(results.slice(0, 50), null, 2);
    } catch (error: any) {
      return `Error during search: ${error.message}`;
    }
  }

  /**
   * Create a new file in the workspace. Uses Copy-on-Write.
   */
  public async createFile(relativePath: string, content: string): Promise<string> {
    relativePath = this.normalizeAgentPath(relativePath);
    if (!relativePath || relativePath === '.') {
      return 'Error creating file: Missing file path. Provide a file path inside the active workspace (e.g. "index.html" or "src/app.ts").';
    }
    try {
      const fullPath = this.resolveWritePath(relativePath);
      if (fs.existsSync(fullPath) && fs.statSync(fullPath).isDirectory()) {
        return `Error creating file: "${relativePath}" is an existing directory. Specify a file path inside it (e.g. "${relativePath}/index.html").`;
      }
      const dir = path.dirname(fullPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const uri = vscode.Uri.file(fullPath);
      await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(content));
      this.createdFiles.add(relativePath);
      const totalCreatedLines = Math.max(1, String(content || '').split('\n').length);
      return `Successfully created new file: "${relativePath}" (Showing lines 1 to ${totalCreatedLines})`;
    } catch (error: any) {
      return `Error creating file: ${error.message}`;
    }
  }

  /**
   * Delete a file in the workspace
   */
  public async deleteFile(relativePath: string): Promise<string> {
    relativePath = this.normalizeAgentPath(relativePath);
    if (!relativePath || relativePath === '.') {
      return 'Error deleting file: Missing file path. Provide a file path inside the active workspace.';
    }
    try {
      const fullPath = this.resolveWritePath(relativePath);
      const uri = vscode.Uri.file(fullPath);
      await vscode.workspace.fs.delete(uri, { recursive: false, useTrash: true });
      this.deletedFiles.add(relativePath);
      return `Successfully deleted file: "${relativePath}"`;
    } catch (error: any) {
      return `Error deleting file: ${error.message}`;
    }
  }

  public async commitShadowFile(relativePath: string): Promise<string> {
    relativePath = this.normalizeAgentPath(relativePath);
    try {
      const shadowFilePath = path.resolve(this.shadowPath, relativePath);
      const realFilePath = path.resolve(this.workspaceRoot, relativePath);

      if (!isPathInsideRoot(this.workspaceRoot, realFilePath)) {
        return `Error: Resolved path "${realFilePath}" is outside workspace root.`;
      }
      
      if (!fs.existsSync(shadowFilePath)) {
        return `Error: Shadow file "${relativePath}" does not exist.`;
      }
      
      const realDir = path.dirname(realFilePath);
      if (!fs.existsSync(realDir)) {
        fs.mkdirSync(realDir, { recursive: true });
      }
      const shadowUri = vscode.Uri.file(shadowFilePath);
      const realUri = vscode.Uri.file(realFilePath);
      await vscode.workspace.fs.copy(shadowUri, realUri, { overwrite: true });
      return `Successfully committed "${relativePath}" to active workspace.`;
    } catch (e: any) {
      return `Error committing file: ${e.message}`;
    }
  }

  public async revertShadowFile(relativePath: string): Promise<string> {
    relativePath = this.normalizeAgentPath(relativePath);
    try {
      const shadowFilePath = path.resolve(this.shadowPath, relativePath);
      const realFilePath = path.resolve(this.workspaceRoot, relativePath);
      
      if (fs.existsSync(realFilePath)) {
        await fs.promises.copyFile(realFilePath, shadowFilePath);
        return `Reverted sandbox version of "${relativePath}" to match original workspace.`;
      } else {
        if (fs.existsSync(shadowFilePath)) {
          await fs.promises.unlink(shadowFilePath);
        }
        return `Removed sandbox draft of "${relativePath}".`;
      }
    } catch (e: any) {
      return `Error reverting file: ${e.message}`;
    }
  }

  /**
   * Cleanup shadow workspace on extension deactivation.
   */
  public async cleanupShadow(): Promise<void> {
    if (this.shadowPath && fs.existsSync(this.shadowPath)) {
      try {
        await fs.promises.rm(this.shadowPath, { recursive: true, force: true });
      } catch (e) {
        // Best effort cleanup
      }
    }
  }
}
