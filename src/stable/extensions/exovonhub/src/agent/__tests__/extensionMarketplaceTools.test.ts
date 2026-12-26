import { describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  extensions: [
    {
      id: 'rust-lang.rust-analyzer',
      isActive: true,
      packageJSON: { displayName: 'rust-analyzer', version: '0.4.1', isBuiltin: false },
    },
    {
      id: 'vscode.typescript-language-features',
      isActive: true,
      packageJSON: { displayName: 'TypeScript', version: '1.0.0', isBuiltin: true },
    },
  ],
  executeCommand: vi.fn(async () => undefined),
}));

vi.mock('vscode', () => ({
  extensions: {
    get all() {
      return mockState.extensions;
    },
    getExtension(id: string) {
      return mockState.extensions.find((e) => e.id.toLowerCase() === id.toLowerCase());
    },
  },
  commands: {
    executeCommand: mockState.executeCommand,
  },
}));

import {
  installExtensionById,
  isValidExtensionId,
  listInstalledExtensions,
  searchOpenVsxExtensions,
} from '../tools/extensionMarketplaceTools';

describe('extensionMarketplaceTools', () => {
  it('validates publisher.name extension IDs strictly', () => {
    expect(isValidExtensionId('rust-lang.rust-analyzer')).toBe(true);
    expect(isValidExtensionId('esbenp.prettier-vscode')).toBe(true);
    expect(isValidExtensionId('bad-id-no-dot')).toBe(false);
    expect(isValidExtensionId('foo.bar; rm -rf /')).toBe(false);
  });

  it('lists only non-builtin installed extensions', () => {
    const list = listInstalledExtensions();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe('rust-lang.rust-analyzer');
  });

  it('searches Open VSX and flags already-installed extensions', async () => {
    const mockFetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        extensions: [
          {
            namespace: 'rust-lang',
            name: 'rust-analyzer',
            displayName: 'rust-analyzer',
            description: 'Rust language support',
            version: '0.4.1',
            downloadCount: 500000,
            verified: true,
          },
          {
            namespace: 'esbenp',
            name: 'prettier-vscode',
            displayName: 'Prettier',
            description: 'Code formatter',
            version: '11.0.0',
            downloadCount: 900000,
            verified: true,
          },
        ],
      }),
    })) as unknown as typeof fetch;

    const res = await searchOpenVsxExtensions('rust', 5, mockFetch);
    expect(res.error).toBeUndefined();
    expect(res.results).toHaveLength(2);
    expect(res.results[0].installed).toBe(true);
    expect(res.results[1].installed).toBe(false);
    expect(res.results[1].url).toBe('https://open-vsx.org/extension/esbenp/prettier-vscode');
  });

  it('installs valid extensions via VS Code command and skips already-installed ones', async () => {
    const already = await installExtensionById('rust-lang.rust-analyzer');
    expect(already.success).toBe(true);
    expect(already.alreadyInstalled).toBe(true);
    expect(mockState.executeCommand).not.toHaveBeenCalled();

    const invalid = await installExtensionById('not-valid');
    expect(invalid.success).toBe(false);

    const fresh = await installExtensionById('esbenp.prettier-vscode');
    expect(fresh.success).toBe(true);
    expect(mockState.executeCommand).toHaveBeenCalledWith(
      'workbench.extensions.installExtension',
      'esbenp.prettier-vscode',
    );
  });
});
