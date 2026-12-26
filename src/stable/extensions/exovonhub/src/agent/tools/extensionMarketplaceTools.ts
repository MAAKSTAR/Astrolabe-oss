import * as vscode from 'vscode';

export interface MarketplaceExtensionResult {
  id: string;
  displayName: string;
  description: string;
  version: string;
  downloadCount: number;
  verified: boolean;
  installed: boolean;
  url: string;
}

export interface InstalledExtensionInfo {
  id: string;
  displayName: string;
  version: string;
  active: boolean;
}

export const EXTENSION_MARKETPLACE_ALIASES: Record<string, string> = {
  searchextensions: 'searchExtensions',
  search_extensions: 'searchExtensions',
  find_extensions: 'searchExtensions',
  find_extension: 'searchExtensions',
  search_openvsx: 'searchExtensions',
  searchopenvsx: 'searchExtensions',
  listinstalledextensions: 'listInstalledExtensions',
  list_installed_extensions: 'listInstalledExtensions',
  list_extensions: 'listInstalledExtensions',
  listextensions: 'listInstalledExtensions',
  installextension: 'installExtension',
  install_extension: 'installExtension',
  install_vscode_extension: 'installExtension',
};

export const EXTENSION_MARKETPLACE_REGISTRY_ENTRIES = [
  {
    name: 'searchExtensions',
    category: 'system',
    description: 'Search the Open VSX marketplace (used by VSCodium/Astrolabe) for extensions by keyword.',
  },
  {
    name: 'listInstalledExtensions',
    category: 'system',
    description: 'List currently installed non-builtin extensions in Astrolabe IDE.',
  },
  {
    name: 'installExtension',
    category: 'system',
    description: 'Install a VSCodium/Open VSX extension by exact publisher.name ID (requires user approval).',
  },
];

export const EXTENSION_MARKETPLACE_DECLARATIONS = [
  {
    name: 'searchExtensions',
    description: 'Search the Open VSX marketplace (VSCodium/Astrolabe extension registry) by keyword. Returns exact publisher.name IDs, download counts, descriptions, and whether each extension is already installed.',
    parameters: {
      type: 'OBJECT' as any,
      properties: {
        query: { type: 'STRING' as any, description: 'Search keyword (e.g. "rust analyzer", "prettier", "tailwind", "python")' },
        limit: { type: 'INTEGER' as any, description: 'Max results to return (default 8, max 20)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'listInstalledExtensions',
    description: 'List non-builtin extensions currently installed in Astrolabe IDE.',
    parameters: {
      type: 'OBJECT' as any,
      properties: {},
      required: [],
    },
  },
  {
    name: 'installExtension',
    description: 'Install an extension from Open VSX into Astrolabe IDE by exact publisher.name ID. Requires user approval before installation.',
    parameters: {
      type: 'OBJECT' as any,
      properties: {
        extensionId: { type: 'STRING' as any, description: 'Exact extension ID in publisher.name format (e.g. "rust-lang.rust-analyzer")' },
      },
      required: ['extensionId'],
    },
  },
];

const EXTENSION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*\.[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const DEFAULT_OPEN_VSX_API = 'https://open-vsx.org/api/-/search';

export function isValidExtensionId(raw: string): boolean {
  const trimmed = (raw || '').trim();
  return EXTENSION_ID_RE.test(trimmed);
}

export function getInstalledExtensionIds(): Set<string> {
  const ids = new Set<string>();
  try {
    for (const ext of vscode.extensions.all) {
      ids.add(ext.id.toLowerCase());
    }
  } catch {
    // Gracefully return empty set in headless unit tests without full extension registry
  }
  return ids;
}

export function listInstalledExtensions(): InstalledExtensionInfo[] {
  try {
    return vscode.extensions.all
      .filter((ext) => !ext.packageJSON?.isBuiltin)
      .map((ext) => ({
        id: ext.id,
        displayName: String(ext.packageJSON?.displayName || ext.packageJSON?.name || ext.id),
        version: String(ext.packageJSON?.version || ''),
        active: Boolean(ext.isActive),
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  } catch {
    return [];
  }
}

export async function searchOpenVsxExtensions(
  query: string,
  limit: number = 8,
  fetchFn: typeof fetch = fetch,
): Promise<{ results: MarketplaceExtensionResult[]; error?: string }> {
  const q = (query || '').trim();
  if (!q) {
    return { results: [], error: 'Missing required search query.' };
  }
  const size = Math.max(1, Math.min(20, Math.round(Number(limit) || 8)));
  const url = `${DEFAULT_OPEN_VSX_API}?query=${encodeURIComponent(q)}&size=${size}&sortBy=relevance`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetchFn(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      return { results: [], error: `Open VSX API returned HTTP ${res.status}.` };
    }
    const payload = (await res.json()) as { extensions?: Array<Record<string, any>> };
    const installedIds = getInstalledExtensionIds();
    const list = Array.isArray(payload?.extensions) ? payload.extensions : [];

    const results: MarketplaceExtensionResult[] = list
      .map((item) => {
        const ns = String(item.namespace || '').trim();
        const name = String(item.name || '').trim();
        const id = ns && name ? `${ns}.${name}` : '';
        if (!id) return null;
        return {
          id,
          displayName: String(item.displayName || name),
          description: String(item.description || '').slice(0, 220),
          version: String(item.version || ''),
          downloadCount: Number(item.downloadCount || 0),
          verified: Boolean(item.verified),
          installed: installedIds.has(id.toLowerCase()),
          url: `https://open-vsx.org/extension/${ns}/${name}`,
        };
      })
      .filter((x): x is MarketplaceExtensionResult => x !== null);

    return { results };
  } catch (err: any) {
    const msg = err?.name === 'AbortError' ? 'Open VSX search timed out.' : String(err?.message || err);
    return { results: [], error: msg };
  } finally {
    clearTimeout(timer);
  }
}

export async function installExtensionById(
  rawId: string,
): Promise<{ success: boolean; extensionId: string; message: string; alreadyInstalled?: boolean }> {
  const extensionId = (rawId || '').trim();
  if (!isValidExtensionId(extensionId)) {
    return {
      success: false,
      extensionId,
      message: `Invalid extension ID "${extensionId}". Expected exact "publisher.name" format (e.g. "rust-lang.rust-analyzer").`,
    };
  }

  const installedIds = getInstalledExtensionIds();
  if (installedIds.has(extensionId.toLowerCase())) {
    return {
      success: true,
      extensionId,
      alreadyInstalled: true,
      message: `Extension "${extensionId}" is already installed.`,
    };
  }

  try {
    await vscode.commands.executeCommand('workbench.extensions.installExtension', extensionId);
    const verified = Boolean(vscode.extensions.getExtension(extensionId));
    return {
      success: true,
      extensionId,
      message: verified
        ? `Successfully installed "${extensionId}".`
        : `Install command finished for "${extensionId}". Reload the window if it does not activate immediately.`,
    };
  } catch (err: any) {
    return {
      success: false,
      extensionId,
      message: `Failed to install "${extensionId}": ${String(err?.message || err)}`,
    };
  }
}
