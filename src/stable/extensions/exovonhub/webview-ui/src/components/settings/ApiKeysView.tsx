import React, { useState, useEffect, useMemo, useCallback } from 'react';

interface ApiKeyItem {
  id: string;
  label: string;
  prefix: string;
  created_at: number;
  last_used_at?: number | null;
}

interface ApiKeysViewProps {
  vscodeApi?: any;
  daemonRunning?: boolean;
  localModels?: any[];
}

type SnippetLang = 'python' | 'typescript' | 'curl';

export const ApiKeysView: React.FC<ApiKeysViewProps> = ({ vscodeApi, daemonRunning = true, localModels = [] }) => {
  const [keys, setKeys] = useState<ApiKeyItem[]>([]);
  const [authRequired, setAuthRequired] = useState(false);
  const [loading, setLoading] = useState(false);
  const [copiedText, setCopiedText] = useState<string | null>(null);

  // Drop-in snippet controls
  const [selectedModel, setSelectedModel] = useState<string>('default');
  const [activeLang, setActiveLang] = useState<SnippetLang>('python');

  // Key creation modal
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [newKeyLabel, setNewKeyLabel] = useState('');
  const [createdKeySecret, setCreatedKeySecret] = useState<string | null>(null);

  const GATEWAY_URL = 'http://127.0.0.1:47990/v1';

  // Fetch keys via direct fetch or vscode postMessage
  const fetchKeys = useCallback(async () => {
    setLoading(true);
    // Request via extension host
    if (vscodeApi) {
      vscodeApi.postMessage({ command: 'getApiKeys' });
    }
    // Also attempt direct HTTP fetch
    try {
      const res = await fetch('http://127.0.0.1:47990/v1/auth/keys');
      if (res.ok) {
        const body = await res.json();
        setKeys(body.data || []);
        setAuthRequired(Boolean(body.auth_required));
      }
    } catch {
      // Direct fetch might be blocked by CSP; extension host fallback handles it
    } finally {
      setLoading(false);
    }
  }, [vscodeApi]);

  // Listen to messages from extension host
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const msg = event.data;
      if (!msg) return;

      if (msg.type === 'apiKeysLoaded') {
        if (Array.isArray(msg.keys)) setKeys(msg.keys);
        if (typeof msg.authRequired === 'boolean') setAuthRequired(msg.authRequired);
        setLoading(false);
      } else if (msg.type === 'apiKeyCreated') {
        if (msg.key) setCreatedKeySecret(msg.key);
        setNewKeyLabel('');
        fetchKeys();
      } else if (msg.type === 'apiKeyRevoked') {
        fetchKeys();
      } else if (msg.type === 'authRequiredToggled') {
        if (typeof msg.authRequired === 'boolean') setAuthRequired(msg.authRequired);
      }
    };

    window.addEventListener('message', handleMessage);
    fetchKeys();
    return () => window.removeEventListener('message', handleMessage);
  }, [fetchKeys]);

  const handleCreateKey = async () => {
    const label = newKeyLabel.trim() || 'API Key';
    setLoading(true);

    // 1. PostMessage to extension host
    if (vscodeApi) {
      vscodeApi.postMessage({ command: 'createApiKey', label });
    }

    // 2. Direct fetch fallback
    try {
      const res = await fetch('http://127.0.0.1:47990/v1/auth/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label }),
      });
      if (res.ok) {
        const data = await res.json();
        setCreatedKeySecret(data.key);
        setNewKeyLabel('');
        fetchKeys();
      }
    } catch {
      // Ignored if handled via postMessage
    } finally {
      setLoading(false);
    }
  };

  const handleRevokeKey = async (id: string) => {
    if (vscodeApi) {
      vscodeApi.postMessage({ command: 'revokeApiKey', id });
    }
    try {
      const res = await fetch(`http://127.0.0.1:47990/v1/auth/keys/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (res.ok) fetchKeys();
    } catch {}
  };

  const handleToggleAuth = async (nextState: boolean) => {
    if (vscodeApi) {
      vscodeApi.postMessage({ command: 'toggleAuthRequired', authRequired: nextState });
    }
    try {
      const res = await fetch('http://127.0.0.1:47990/v1/auth/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ auth_required: nextState }),
      });
      if (res.ok) setAuthRequired(nextState);
    } catch {}
  };

  const copyToClipboard = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedText(id);
    setTimeout(() => setCopiedText(null), 2000);
  };

  // Never fabricate a fake key concatenation from a truncated prefix
  const activeApiKey = createdKeySecret || '<YOUR_API_KEY>';
  const envExportPlaceholder = createdKeySecret || '$OPENAI_API_KEY';

  // Build model options
  const modelOptions = useMemo(() => {
    const list = localModels
      .filter((m) => m && (m.name || m.id))
      .map((m) => {
        const rawName = String(m.name || m.id || '').split(/[\\/]/).pop() || m.id;
        return { label: rawName, value: rawName };
      });
    return [{ label: 'Default / Currently Loaded Model', value: 'default' }, ...list];
  }, [localModels]);

  // Code snippets without any inner markup tags
  const generatedCode = useMemo(() => {
    const endpoint = `${GATEWAY_URL}/chat/completions`;

    if (activeLang === 'python') {
      return `from openai import OpenAI

client = OpenAI(
    base_url="${GATEWAY_URL}",
    api_key="${activeApiKey}",
)

response = client.chat.completions.create(
    model="${selectedModel}",
    messages=[
        {"role": "user", "content": "Hello!"}
    ],
)

print(response.choices[0].message.content)`;
    }

    if (activeLang === 'typescript') {
      return `const response = await fetch("${endpoint}", {
  method: "POST",
  headers: {
    "Authorization": "Bearer ${activeApiKey}",
    "Content-Type": "application/json"
  },
  body: JSON.stringify({
    model: "${selectedModel}",
    messages: [
      { role: "user", content: "Hello!" }
    ]
  })
});

const data = await response.json();
console.log(data.choices[0].message.content);`;
    }

    return `curl ${endpoint} \\
  -H "Authorization: Bearer ${activeApiKey}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${selectedModel}",
    "messages": [
      {"role": "user", "content": "Hello!"}
    ]
  }'`;
  }, [activeLang, selectedModel, activeApiKey]);

  return (
    <div className="w-full max-w-4xl space-y-9 text-zinc-200 animate-in fade-in duration-200">
      {!daemonRunning && (
        <div className="px-3.5 py-2.5 bg-amber-500/10 rounded-md flex items-center gap-2.5 text-amber-300 text-xs">
          <svg className="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
          <span>Inference daemon is currently offline. Start the engine to process API requests.</span>
        </div>
      )}

      {/* 1. Get your API key */}
      <section className="space-y-3.5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-white/[0.07]">
          <div>
            <h3 className="text-sm font-medium text-zinc-100 flex items-center gap-2">
              <span className="text-[11px] font-mono text-zinc-500">01</span>
              Get your API key
            </h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              Create a bearer key and export it in your environment:
            </p>
          </div>
          <button
            type="button"
            onClick={() => { setCreateModalOpen(true); setCreatedKeySecret(null); }}
            className="px-3.5 py-1.5 bg-emerald-500/90 hover:bg-emerald-400 text-zinc-950 rounded-md text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5 shrink-0"
          >
            <span>+</span> Create API Key
          </button>
        </div>

        <div className="bg-white/[0.04] rounded-md px-3.5 py-3 flex items-center justify-between font-mono text-xs text-zinc-200 border border-white/[0.06]">
          <div className="truncate pr-4 select-all">
            <span className="text-zinc-500 select-none">$ </span>
            <span className="text-emerald-400/90">export </span>
            <span>OPENAI_BASE_URL=&quot;{GATEWAY_URL}&quot; &amp;&amp; </span>
            <span className="text-emerald-400/90">export </span>
            <span>OPENAI_API_KEY=&quot;{envExportPlaceholder}&quot;</span>
          </div>
          <button
            onClick={() => copyToClipboard(`export OPENAI_BASE_URL="${GATEWAY_URL}"\nexport OPENAI_API_KEY="${envExportPlaceholder}"`, 'env_copy')}
            className="shrink-0 px-2.5 py-1 text-[11px] text-zinc-400 hover:text-white hover:bg-white/[0.08] rounded transition-colors cursor-pointer"
          >
            {copiedText === 'env_copy' ? 'Copied' : 'Copy'}
          </button>
        </div>
      </section>

      {/* 2. Drop-in Code Snippets */}
      <section className="space-y-3.5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-white/[0.07]">
          <div>
            <h3 className="text-sm font-medium text-zinc-100 flex items-center gap-2">
              <span className="text-[11px] font-mono text-zinc-500">02</span>
              Chat completion
            </h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              OpenAI-compatible requests targeting <span className="font-mono text-zinc-200">{selectedModel}</span>
            </p>
          </div>

          <select
            value={selectedModel}
            onChange={(e) => setSelectedModel(e.target.value)}
            className="bg-white/[0.05] text-zinc-200 border border-white/[0.09] rounded-md px-3 py-1.5 text-xs focus:outline-none focus:border-white/25 cursor-pointer max-w-[260px] truncate"
          >
            {modelOptions.map((opt) => (
              <option key={opt.value} value={opt.value} className="bg-[#232327]">
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {/* Soft elevated code panel */}
        <div className="bg-white/[0.03] rounded-md border border-white/[0.06] overflow-hidden">
          <div className="px-3.5 py-2 border-b border-white/[0.06] flex items-center justify-between">
            <div className="flex items-center gap-1">
              {(['python', 'typescript', 'curl'] as const).map((lang) => (
                <button
                  key={lang}
                  onClick={() => setActiveLang(lang)}
                  className={`text-xs px-2.5 py-1 rounded transition-colors cursor-pointer ${
                    activeLang === lang
                      ? 'bg-white/[0.12] text-white font-medium'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {lang === 'python' ? 'Python' : lang === 'typescript' ? 'TypeScript' : 'cURL'}
                </button>
              ))}
            </div>
            <button
              onClick={() => copyToClipboard(generatedCode, 'code_copy')}
              className="px-2.5 py-1 text-[11px] text-zinc-400 hover:text-white hover:bg-white/[0.08] rounded transition-colors cursor-pointer"
            >
              {copiedText === 'code_copy' ? 'Copied' : 'Copy'}
            </button>
          </div>

          <pre className="p-4 text-xs font-mono text-zinc-200 overflow-x-auto leading-relaxed whitespace-pre select-all">
            {generatedCode}
          </pre>
        </div>
      </section>

      {/* Endpoint Info */}
      <section className="space-y-1 pb-4 border-b border-white/[0.07]">
        <div className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">Endpoint</div>
        <p className="text-xs text-zinc-400 leading-relaxed">
          OpenAI-compatible local gateway on <span className="font-mono text-zinc-200">{GATEWAY_URL}</span>. Supports SSE streaming, tool calling, and dynamic model swapping.
        </p>
      </section>

      {/* Active API Keys Table & Security */}
      <section className="space-y-3">
        <div className="pb-3 border-b border-white/[0.07] flex items-center justify-between gap-3">
          <div>
            <h4 className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">
              Active API Keys ({keys.length})
            </h4>
            <p className="text-xs text-zinc-500 mt-0.5">Manage bearer tokens and authorization policy.</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => handleToggleAuth(!authRequired)}
              className={`text-xs font-medium px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
                authRequired
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'bg-white/[0.05] text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Auth: {authRequired ? 'Enforced' : 'Optional'}
            </button>
            <button onClick={fetchKeys} className="text-xs text-zinc-400 hover:text-white cursor-pointer px-2 py-1">
              Refresh
            </button>
          </div>
        </div>

        {keys.length === 0 ? (
          <p className="py-5 text-xs text-zinc-500">
            No API keys created yet. Click &quot;Create API Key&quot; above to generate a bearer token.
          </p>
        ) : (
          <div className="divide-y divide-white/[0.06]">
            {keys.map((k) => (
              <div key={k.id} className="py-3 flex items-center justify-between hover:bg-white/[0.02] px-1 rounded transition-colors">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2.5">
                    <span className="text-xs font-medium text-zinc-100">{k.label}</span>
                    <span className="text-[11px] font-mono text-zinc-400">{k.prefix}</span>
                  </div>
                  <div className="text-[11px] text-zinc-500 flex items-center gap-3">
                    <span>Created {new Date(k.created_at * 1000).toLocaleDateString()}</span>
                    <span>Last used {k.last_used_at ? new Date(k.last_used_at * 1000).toLocaleTimeString() : 'never'}</span>
                  </div>
                </div>
                <button
                  onClick={() => handleRevokeKey(k.id)}
                  className="px-2.5 py-1 text-xs text-rose-400/90 hover:text-rose-300 hover:bg-rose-500/10 rounded-md transition-colors cursor-pointer"
                >
                  Revoke
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Modal: Create Key */}
      {createModalOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-4 z-[999] animate-in fade-in">
          <div className="bg-[#232327] border border-white/[0.10] rounded-xl p-5 w-full max-w-md space-y-4 shadow-2xl">
            <h3 className="text-sm font-semibold text-white">Create API Key</h3>
            {!createdKeySecret ? (
              <div className="space-y-4">
                <p className="text-xs text-zinc-400">
                  Enter a label to identify this key:
                </p>
                <input
                  type="text"
                  placeholder="e.g. Local CLI Client"
                  value={newKeyLabel}
                  onChange={(e) => setNewKeyLabel(e.target.value)}
                  className="w-full bg-white/[0.05] border border-white/[0.10] rounded-md px-3 py-2 text-xs text-white focus:outline-none focus:border-white/30"
                  autoFocus
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleCreateKey();
                  }}
                />
                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    onClick={() => setCreateModalOpen(false)}
                    className="px-3 py-1.5 rounded-md text-xs text-zinc-400 hover:text-white transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleCreateKey}
                    disabled={loading}
                    className="px-3.5 py-1.5 bg-emerald-500/90 hover:bg-emerald-400 disabled:opacity-50 text-zinc-950 rounded-md text-xs font-semibold transition-colors cursor-pointer"
                  >
                    {loading ? 'Creating...' : 'Create'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="p-3 bg-emerald-500/10 rounded-md text-xs text-emerald-300 leading-relaxed">
                  <strong>Key generated.</strong> Copy it now — it will not be shown again.
                </div>
                <div className="bg-white/[0.05] p-3 rounded-md border border-white/[0.08] font-mono text-xs text-emerald-300 break-all select-all flex items-center justify-between gap-2">
                  <span>{createdKeySecret}</span>
                  <button
                    onClick={() => copyToClipboard(createdKeySecret, 'modal_key')}
                    className="shrink-0 px-2.5 py-1 bg-white/[0.10] hover:bg-white/[0.16] text-white rounded text-xs"
                  >
                    {copiedText === 'modal_key' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div className="flex justify-end pt-1">
                  <button
                    onClick={() => {
                      setCreateModalOpen(false);
                      setCreatedKeySecret(null);
                    }}
                    className="px-3.5 py-1.5 bg-white/[0.10] hover:bg-white/[0.16] text-white rounded-md text-xs font-medium transition-colors cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
