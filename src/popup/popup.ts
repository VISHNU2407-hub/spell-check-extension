import { getSettings, setSettings, getApiKey, setApiKey, getStats } from '../utils/storage.js';
import {
  DEFAULT_GROQ_MODEL,
  DEFAULT_MODEL,
  GROQ_MODELS,
  NVIDIA_MODELS,
  SUPPORTED_MODELS,
  type AiProvider,
} from '../types/index.js';
import { detectProvider } from '../correction/ai-correction.js';

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el;
}

interface AiStatus {
  ok: boolean;
  aiEnabled: boolean;
  via: 'proxy' | 'direct' | 'none';
  provider?: 'nvidia' | 'groq' | null;
  proxyUp: boolean;
  proxyHasKey: boolean;
  backendUrl: string;
}

function modelsForProvider(provider: AiProvider, key: string): string[] {
  if (provider === 'nvidia') return NVIDIA_MODELS;
  if (provider === 'groq') return GROQ_MODELS;
  if (key.trim().startsWith('gsk_')) return GROQ_MODELS;
  if (key.trim().startsWith('nvapi-')) return NVIDIA_MODELS;
  return SUPPORTED_MODELS;
}

function providerLabel(p: string | null | undefined): string {
  if (p === 'nvidia') return 'NVIDIA';
  if (p === 'groq') return 'Groq';
  return 'AI';
}

async function getAiStatus(): Promise<AiStatus | null> {
  try {
    const res = (await chrome.runtime.sendMessage({ type: 'GET_AI_STATUS' })) as AiStatus;
    return res?.ok ? res : null;
  } catch {
    return null;
  }
}

async function refresh(): Promise<void> {
  const [settings, key, stats, aiStatus] = await Promise.all([
    getSettings(),
    getApiKey(),
    getStats(),
    getAiStatus(),
  ]);
  ( $('extensionEnabled') as HTMLInputElement ).checked = settings.extensionEnabled;
  ( $('autoCorrectEnabled') as HTMLInputElement ).checked = settings.autoCorrectEnabled;
  ( $('aiEnabled') as HTMLInputElement ).checked = settings.aiEnabled;
  ( $('showAiButton') as HTMLInputElement ).checked = settings.showAiButton !== false;
  ( $('correctionMode') as HTMLSelectElement ).value = settings.correctionMode;
  ( $('sensitivity') as HTMLSelectElement ).value = settings.sensitivity;
  ( $('provider') as HTMLSelectElement ).value = settings.provider ?? 'auto';
  ( $('apiKey') as HTMLInputElement ).value = key;
  $('todayCount').textContent = String(stats.correctedToday);
  $('totalCount').textContent = String(stats.totalCorrections);
  $('privacyNote').classList.toggle('hidden', settings.aiEnabled);

  const modelSel = $('model') as HTMLSelectElement;
  modelSel.innerHTML = '';
  const list = modelsForProvider(settings.provider ?? 'auto', key);
  const models = Array.from(new Set([...list, settings.model]));
  for (const m of models) {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = m;
    if (m === settings.model) opt.selected = true;
    modelSel.appendChild(opt);
  }
  const activeProv = aiStatus?.provider ?? (key ? detectProvider(key, settings.provider) : null);
  updateBadge(!!key && settings.aiEnabled, activeProv);
  void updateProxyLine(aiStatus, settings.aiEnabled);
}

async function updateProxyLine(aiStatus: AiStatus | null, aiEnabled: boolean): Promise<void> {
  const el = $('proxyStatus');
  if (!aiStatus) {
    el.textContent = '';
    el.className = 'status';
    return;
  }
  const label = providerLabel(aiStatus.provider);
  if (aiStatus.via === 'proxy') {
    el.textContent = `Local proxy connected (${label}, ${aiStatus.backendUrl}) — ready.`;
    el.className = 'status ok';
  } else if (aiStatus.via === 'direct') {
    el.textContent = `Using your API key (direct ${label} mode).`;
    el.className = 'status ok';
  } else if (aiEnabled) {
    el.textContent = `Paste your API key below or start the proxy (npm run backend).`;
    el.className = 'status err';
  } else {
    el.textContent = `Proxy offline. Paste your key below or run: npm run backend`;
    el.className = 'status';
  }
  // Badge reflects any working route.
  updateBadge(aiEnabled && aiStatus.via !== 'none', aiStatus.provider);
}

function updateBadge(connected: boolean, provider?: string | null): void {
  const badge = $('connBadge');
  badge.textContent = connected ? `${providerLabel(provider)} Ready` : 'Offline';
  badge.classList.toggle('connected', connected);
  badge.classList.toggle('disconnected', !connected);
}

function setStatus(msg: string, kind: 'ok' | 'err' | ''): void {
  const el = $('connStatus');
  el.textContent = msg;
  el.className = `status ${kind}`;
}

document.addEventListener('DOMContentLoaded', () => {
  void refresh();

  $('extensionEnabled').addEventListener('change', (e) => {
    void setSettings({ extensionEnabled: (e.target as HTMLInputElement).checked });
  });
  $('autoCorrectEnabled').addEventListener('change', (e) => {
    void setSettings({ autoCorrectEnabled: (e.target as HTMLInputElement).checked });
  });
  $('aiEnabled').addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked;
    // Manual OFF opts out of proxy auto-enable; manual ON clears the opt-out.
    void setSettings({ aiEnabled: on, aiUserDisabled: !on }).then(() => void refresh());
    if (on) {
      setStatus('AI enabled — eligible text will be sent to your configured provider.', 'ok');
    }
  });
  $('provider').addEventListener('change', (e) => {
    const provider = (e.target as HTMLSelectElement).value as AiProvider;
    const patch: { provider: AiProvider; model?: string } = { provider };
    if (provider === 'nvidia') patch.model = DEFAULT_MODEL;
    else if (provider === 'groq') patch.model = DEFAULT_GROQ_MODEL;
    void setSettings(patch).then(() => void refresh());
  });
  $('sensitivity').addEventListener('change', (e) => {
    void setSettings({ sensitivity: (e.target as HTMLSelectElement).value as 'conservative' | 'balanced' | 'aggressive' });
  });
  $('showAiButton').addEventListener('change', (e) => {
    void setSettings({ showAiButton: (e.target as HTMLInputElement).checked });
  });
  $('correctionMode').addEventListener('change', (e) => {
    void setSettings({
      correctionMode: (e.target as HTMLSelectElement).value as 'automatic' | 'click' | 'both',
    });
  });
  $('model').addEventListener('change', (e) => {
    void setSettings({ model: (e.target as HTMLSelectElement).value });
  });
  $('saveKey').addEventListener('click', async () => {
    const key = ($('apiKey') as HTMLInputElement).value.trim();
    await setApiKey(key);
    setStatus(key ? 'API key saved locally.' : 'API key cleared.', 'ok');
    void refresh();
  });
  $('toggleKey').addEventListener('click', () => {
    const input = $('apiKey') as HTMLInputElement;
    input.type = input.type === 'password' ? 'text' : 'password';
  });
  $('testConn').addEventListener('click', async () => {
    setStatus('Testing…', '');
    try {
      const res = (await chrome.runtime.sendMessage({ type: 'TEST_CONNECTION' })) as {
        ok: boolean;
        error?: string;
        sample?: string;
        via?: string;
        provider?: string;
      };
      if (res?.ok) {
        setStatus(
          `Connected ✓ (${providerLabel(res.provider)} via ${res.via ?? 'unknown'}) — "${(res.sample ?? '').slice(0, 40)}"`,
          'ok'
        );
        updateBadge(true, res.provider);
      } else {
        setStatus(`Failed: ${res?.error ?? 'unknown error'}`, 'err');
        updateBadge(false);
      }
    } catch {
      setStatus('Failed: background worker unreachable', 'err');
      updateBadge(false);
    }
  });
  $('openOptions').addEventListener('click', () => {
    void chrome.runtime.openOptionsPage();
  });
});
