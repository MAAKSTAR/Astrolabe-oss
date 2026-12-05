import { describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({
  window: {
    showInformationMessage: vi.fn(),
    showErrorMessage: vi.fn(),
    withProgress: vi.fn(),
  },
  commands: {
    executeCommand: vi.fn(),
  },
  ProgressLocation: { Notification: 15 },
}));

import {
  compareSemver,
  formatBytes,
  parseTagFromRedirectUrl,
  selectPlatformReleaseAsset,
} from '../AppUpdateService';

describe('AppUpdateService helpers', () => {
  it('compares semver versions accurately without triggering downgrades', () => {
    expect(compareSemver('v2.0.1', 'v2.0.0')).toBe(1);
    expect(compareSemver('v2.0.0', 'v2.0.0')).toBe(0);
    expect(compareSemver('v2.0.0', 'v2.0.1')).toBe(-1);
    expect(compareSemver('2.10.0', '2.2.9')).toBe(1);
  });

  it('extracts release tag from GitHub redirect URL', () => {
    expect(
      parseTagFromRedirectUrl('https://github.com/MAAKSTAR/Astrolabe-oss/releases/tag/v2.0.1'),
    ).toBe('v2.0.1');
    expect(parseTagFromRedirectUrl('https://github.com/MAAKSTAR/Astrolabe-oss/releases')).toBe('');
  });

  it('selects matching platform archive asset and ignores missing/wrong platform assets', () => {
    const assets = [
      { name: 'astrolabe-linux-x64.tar.gz', browser_download_url: 'https://example.com/linux.tar.gz', size: 180_000_000 },
      { name: 'astrolabe-windows-x64.zip', browser_download_url: 'https://example.com/win.zip', size: 190_000_000 },
    ];
    expect(selectPlatformReleaseAsset(assets, 'linux')).toEqual({
      name: 'astrolabe-linux-x64.tar.gz',
      url: 'https://example.com/linux.tar.gz',
      size: 180_000_000,
    });
    expect(selectPlatformReleaseAsset(assets, 'win32')).toEqual({
      name: 'astrolabe-windows-x64.zip',
      url: 'https://example.com/win.zip',
      size: 190_000_000,
    });
    expect(selectPlatformReleaseAsset([assets[0]], 'win32')).toBeUndefined();
  });

  it('formats byte sizes cleanly', () => {
    expect(formatBytes(512_000)).toBe('500.0 KB');
    expect(formatBytes(15 * 1024 * 1024)).toBe('15.0 MB');
  });
});
