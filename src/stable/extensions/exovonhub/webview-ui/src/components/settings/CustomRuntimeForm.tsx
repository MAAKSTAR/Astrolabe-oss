import { useState, type FormEvent } from 'react';
import type { InstallRuntimeCommandPayload } from './runtimeTypes';

type CustomMode = 'archive_url' | 'local_binary' | 'external_url';

export interface CustomRuntimeFormProps {
  daemonRunning: boolean;
  onSubmit: (payload: InstallRuntimeCommandPayload) => void;
  onCancel: () => void;
}

function slugifyRuntimeId(name: string, prefix: string): string {
  const clean = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  return clean ? `custom_${clean}` : `${prefix}_${Date.now().toString(36)}`;
}

export function CustomRuntimeForm({
  daemonRunning,
  onSubmit,
  onCancel,
}: CustomRuntimeFormProps) {
  const [mode, setMode] = useState<CustomMode>('archive_url');
  const [customName, setCustomName] = useState('');
  const [backend, setBackend] = useState('auto');
  const [downloadUrl, setDownloadUrl] = useState('');
  const [releaseTag, setReleaseTag] = useState('');
  const [localPath, setLocalPath] = useState('');
  const [endpointUrl, setEndpointUrl] = useState('');

  const canSubmit =
    daemonRunning &&
    ((mode === 'archive_url' && Boolean(downloadUrl.trim())) ||
      (mode === 'local_binary' && Boolean(localPath.trim())) ||
      (mode === 'external_url' && Boolean(endpointUrl.trim())));

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;

    const nameTrimmed = customName.trim();
    const runtimeId = slugifyRuntimeId(nameTrimmed || mode, 'custom');

    onSubmit({
      runtimeId,
      ...(nameTrimmed ? { customName: nameTrimmed } : {}),
      ...(mode !== 'external_url' && backend !== 'auto' ? { backend } : {}),
      ...(mode === 'archive_url'
        ? {
            downloadUrl: downloadUrl.trim(),
            ...(releaseTag.trim() ? { releaseTag: releaseTag.trim() } : {}),
          }
        : {}),
      ...(mode === 'local_binary' ? { localPath: localPath.trim() } : {}),
      ...(mode === 'external_url' ? { endpointUrl: endpointUrl.trim() } : {}),
    });
    onCancel();
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white/[0.03] border border-white/[0.08] rounded-md p-4 space-y-3.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-zinc-100">Add Custom Runtime</span>
        <div className="flex items-center gap-1">
          {[
            { id: 'archive_url' as const, label: 'Archive / GitHub URL' },
            { id: 'local_binary' as const, label: 'Local Binary' },
            { id: 'external_url' as const, label: 'OpenAI Endpoint' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setMode(tab.id)}
              className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                mode === tab.id
                  ? 'bg-white/[0.14] text-white'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.05]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="text-[11px] text-zinc-400 block mb-1">Display Name</label>
          <input
            type="text"
            value={customName}
            onChange={(e) => setCustomName(e.target.value)}
            placeholder={
              mode === 'external_url'
                ? 'LM Studio / Remote vLLM'
                : 'Custom llama.cpp Fork'
            }
            className="w-full bg-white/[0.04] border border-white/[0.09] rounded-md px-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-zinc-500"
          />
        </div>

        {mode !== 'external_url' ? (
          <div>
            <label className="text-[11px] text-zinc-400 block mb-1">Target Backend</label>
            <select
              value={backend}
              onChange={(e) => setBackend(e.target.value)}
              className="w-full bg-white/[0.04] border border-white/[0.09] rounded-md px-3 py-1.5 text-xs font-mono text-zinc-100 focus:outline-none focus:border-zinc-500 cursor-pointer"
            >
              <option value="auto">Auto-detect</option>
              <option value="cuda">NVIDIA CUDA</option>
              <option value="vulkan">Vulkan</option>
              <option value="rocm">AMD ROCm</option>
              <option value="sycl">Intel SYCL</option>
              <option value="metal">Apple Metal</option>
              <option value="cpu">CPU Only</option>
            </select>
          </div>
        ) : (
          <div>
            <label className="text-[11px] text-zinc-400 block mb-1">
              OpenAI-Compatible Base URL
            </label>
            <input
              type="url"
              required
              value={endpointUrl}
              onChange={(e) => setEndpointUrl(e.target.value)}
              placeholder="http://127.0.0.1:1234/v1"
              className="w-full bg-white/[0.04] border border-white/[0.09] rounded-md px-3 py-1.5 text-xs font-mono text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-zinc-500"
            />
          </div>
        )}
      </div>

      {mode === 'archive_url' && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2">
            <label className="text-[11px] text-zinc-400 block mb-1">
              Archive / Release Asset URL (.tar.gz / .zip)
            </label>
            <input
              type="url"
              required
              value={downloadUrl}
              onChange={(e) => setDownloadUrl(e.target.value)}
              placeholder="https://github.com/owner/repo/releases/download/..."
              className="w-full bg-white/[0.04] border border-white/[0.09] rounded-md px-3 py-1.5 text-xs font-mono text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-zinc-500"
            />
          </div>
          <div>
            <label className="text-[11px] text-zinc-400 block mb-1">
              Release Tag (optional)
            </label>
            <input
              type="text"
              value={releaseTag}
              onChange={(e) => setReleaseTag(e.target.value)}
              placeholder="b5000"
              className="w-full bg-white/[0.04] border border-white/[0.09] rounded-md px-3 py-1.5 text-xs font-mono text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-zinc-500"
            />
          </div>
        </div>
      )}

      {mode === 'local_binary' && (
        <div>
          <label className="text-[11px] text-zinc-400 block mb-1">
            Absolute Path to Server Binary (e.g. llama-server)
          </label>
          <input
            type="text"
            required
            value={localPath}
            onChange={(e) => setLocalPath(e.target.value)}
            placeholder="/usr/local/bin/llama-server"
            className="w-full bg-white/[0.04] border border-white/[0.09] rounded-md px-3 py-1.5 text-xs font-mono text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-zinc-500"
          />
        </div>
      )}

      <div className="flex items-center justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={onCancel}
          className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-200 bg-zinc-800/80 border border-white/5 transition-colors cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={!canSubmit}
          className="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-zinc-950 bg-white hover:bg-zinc-200 disabled:opacity-50 transition-colors cursor-pointer"
        >
          {mode === 'external_url'
            ? 'Register Endpoint'
            : mode === 'local_binary'
              ? 'Register Binary'
              : 'Install Custom Runtime'}
        </button>
      </div>
    </form>
  );
}
