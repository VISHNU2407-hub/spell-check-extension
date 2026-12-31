import { aiCorrect, detectProvider } from '../correction/ai-correction.js';
import { getApiKey, getSettings, incrementStats, setSettings } from '../utils/storage.js';
import {
  DEFAULT_BACKEND_URL,
  DEFAULT_GROQ_MODEL,
  DEFAULT_MODEL,
  GROQ_MODELS,
  NVIDIA_MODELS,
  type AiProvider,
} from '../types/index.js';

// Simple in-memory cache for AI results (service worker lifetime).
const cache = new Map<string, string>();

// Last known proxy state (refreshed on startup + opportunistically).
let proxyUp: boolean | null = null;
let proxyHasKey = false;
let proxyProvider: 'nvidia' | 'groq' | null = null;
let lastProxyCheck = 0;

function pickModelForProvider(model: string, provider: 'nvidia' | 'groq'): string {
  if (provider === 'nvidia') {
    return GROQ_MODELS.includes(model) ? DEFAULT_MODEL : model || DEFAULT_MODEL;
  }
  return NVIDIA_MODELS.includes(model) ? DEFAULT_GROQ_MODEL : model || DEFAULT_GROQ_MODEL;
}

function normalizeBackendUrl(raw: string | undefined): string {
  const fallback = DEFAULT_BACKEND_URL;
  if (!raw || typeof raw !== 'string') return fallback;
  return raw.trim().replace(/\/+$/, '') || fallback;
}

async function fetchWithTimeout(url: string, init: RequestInit, ms: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Check whether the local proxy backend is reachable and keyed. */
export async function checkProxyHealth(
  backendUrl: string
): Promise<{ up: boolean; hasKey: boolean; provider?: 'nvidia' | 'groq' | null; model?: string }> {
  try {
    const res = await fetchWithTimeout(`${normalizeBackendUrl(backendUrl)}/api/health`, {}, 4000);
    if (!res.ok) return { up: false, hasKey: false };
    const data = (await res.json()) as {
      ok?: boolean;
      hasKey?: boolean;
      provider?: 'nvidia' | 'groq' | null;
      model?: string;
    };
    return {
      up: data?.ok === true,
      hasKey: data?.hasKey === true,
      provider: data?.provider ?? null,
      model: data?.model,
    };
  } catch {
    return { up: false, hasKey: false };
  }
}

/** Correct via the local proxy (API key stays server-side). */
async function proxyCorrect(
  backendUrl: string,
  text: string,
  model: string,
  provider: AiProvider = 'auto'
): Promise<{ ok: boolean; corrected?: string; error?: string; provider?: string }> {
  try {
    const res = await fetchWithTimeout(
      `${normalizeBackendUrl(backendUrl)}/api/correct`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, model, provider }),
      },
      20000
    );
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      corrected?: string;
      error?: string;
      provider?: string;
    } | null;
    if (res.ok && data?.ok && typeof data.corrected === 'string') {
      return { ok: true, corrected: data.corrected, provider: data.provider };
    }
    return { ok: false, error: data?.error ?? `Proxy error ${res.status}` };
  } catch {
    return { ok: false, error: 'Proxy unreachable' };
  }
}

/**
 * Automatic configuration: if the local proxy is up (key configured
 * server-side from .env), enable AI without any manual key entry —
 * unless the user explicitly switched AI off.
 */
async function autoConfigureAI(): Promise<void> {
  try {
    const settings = await getSettings();
    const health = await checkProxyHealth(settings.backendUrl);
    proxyUp = health.up;
    proxyHasKey = health.hasKey;
    proxyProvider = health.provider ?? null;
    lastProxyCheck = Date.now();
    console.log(
      `[AutoCorrect AI] startup: proxyUp=${health.up} proxyHasKey=${health.hasKey} provider=${health.provider ?? 'none'} aiEnabled=${settings.aiEnabled}`
    );
    if (health.up && health.hasKey && !settings.aiUserDisabled && !settings.aiEnabled) {
      await setSettings({ aiEnabled: true });
      console.log('[AutoCorrect AI] proxy detected — AI correction auto-enabled');
    }
    if (!health.up) {
      console.log('[AutoCorrect AI] proxy unreachable — local correction only. Start it: npm run backend');
    }
  } catch {
    proxyUp = false;
  }
}

chrome.runtime.onInstalled.addListener(() => {
  console.log('[AutoCorrect AI] installed');
  void autoConfigureAI();
});

chrome.runtime.onStartup.addListener(() => {
  void autoConfigureAI();
});

chrome.alarms.onAlarm.addListener(() => {
  /* reserved for future daily stat rollover */
});

chrome.commands.onCommand.addListener((command) => {
  if (command !== 'correct-active-field') return;
  void (async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id !== undefined) {
      await chrome.tabs.sendMessage(tab.id, { type: 'TRIGGER_CORRECT' }).catch(() => undefined);
    }
  })();
});

type Msg =
  | { type: 'AI_CORRECT'; text: string; requestId?: string; manual?: boolean }
  | { type: 'TEST_CONNECTION' }
  | { type: 'GET_AI_STATUS' }
  | { type: 'REPORT_CORRECTIONS'; count: number };

function cachePut(key: string, value: string): void {
  if (cache.size > 200) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  cache.set(key, value);
}

chrome.runtime.onMessage.addListener((msg: Msg, _sender, sendResponse) => {
  if (msg.type === 'REPORT_CORRECTIONS') {
    const n = Math.max(0, Math.min(100, Math.floor(msg.count || 0)));
    if (n > 0) {
      void incrementStats(n);
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'GET_AI_STATUS') {
    void (async () => {
      const [settings, key] = await Promise.all([getSettings(), getApiKey()]);
      if (key) {
        sendResponse({
          ok: true,
          aiEnabled: settings.aiEnabled,
          via: 'direct',
          provider: detectProvider(key, settings.provider),
          proxyUp: false,
          proxyHasKey: false,
          backendUrl: normalizeBackendUrl(settings.backendUrl),
        });
        return;
      }
      if (Date.now() - lastProxyCheck > 30_000) {
        const health = await checkProxyHealth(settings.backendUrl);
        proxyUp = health.up;
        proxyHasKey = health.hasKey;
        proxyProvider = health.provider ?? null;
        lastProxyCheck = Date.now();
      }
      const activeProvider =
        proxyUp && proxyHasKey
          ? proxyProvider ?? (settings.provider === 'auto' ? 'nvidia' : settings.provider)
          : null;
      sendResponse({
        ok: true,
        aiEnabled: settings.aiEnabled,
        via: proxyUp && proxyHasKey ? 'proxy' : 'none',
        provider: activeProvider,
        proxyUp: proxyUp === true,
        proxyHasKey,
        backendUrl: normalizeBackendUrl(settings.backendUrl),
      });
    })();
    return true;
  }

  if (msg.type === 'TEST_CONNECTION') {
    void (async () => {
      const [key, settings] = await Promise.all([getApiKey(), getSettings()]);
      // Direct BYOK mode first — no backend terminal required.
      if (key) {
        const directProvider = detectProvider(key, settings.provider);
        const directModel = pickModelForProvider(settings.model, directProvider);
        const result = await aiCorrect('Ths is a tset.', {
          apiKey: key,
          provider: directProvider,
          model: directModel,
          timeoutMs: 20000,
        });
        if (result.ok) {
          sendResponse({ ok: true, sample: result.corrected, via: 'direct', provider: directProvider });
        } else {
          sendResponse({ ok: false, error: result.error, via: 'direct', provider: directProvider });
        }
        return;
      }
      const backendUrl = normalizeBackendUrl(settings.backendUrl);
      // Optional route when no key is saved in the extension: local proxy.
      const health = await checkProxyHealth(backendUrl);
      proxyUp = health.up;
      proxyHasKey = health.hasKey;
      proxyProvider = health.provider ?? null;
      lastProxyCheck = Date.now();
      if (health.up && health.hasKey) {
        const targetProvider = health.provider ?? (settings.provider === 'groq' ? 'groq' : 'nvidia');
        const model = pickModelForProvider(settings.model, targetProvider);
        const result = await proxyCorrect(backendUrl, 'Ths is a tset.', model, settings.provider);
        if (result.ok) {
          if (!settings.aiUserDisabled && !settings.aiEnabled) {
            await setSettings({ aiEnabled: true });
          }
          sendResponse({
            ok: true,
            sample: result.corrected,
            via: 'proxy',
            provider: result.provider ?? targetProvider,
          });
          return;
        }
        sendResponse({ ok: false, error: `Proxy: ${result.error}`, via: 'proxy', provider: targetProvider });
        return;
      }
      sendResponse({
        ok: false,
        error: health.up
          ? 'Proxy has no NVIDIA_API_KEY or GROQ_API_KEY — set one in .env and restart the backend'
          : 'No API key saved — paste your NVIDIA or Groq API key above.',
        via: 'none',
      });
    })();
    return true; // async response
  }

  if (msg.type === 'AI_CORRECT') {
    void (async () => {
      const [key, settings] = await Promise.all([getApiKey(), getSettings()]);
      // Explicit ✨-button clicks carry manual:true — the click itself is
      // user consent, so the aiEnabled gate is bypassed (routing unchanged).
      const manual = (msg as { manual?: boolean }).manual === true;
      if (!settings.aiEnabled && !manual) {
        sendResponse({ ok: false, error: 'AI disabled' });
        return;
      }
      const text: string = typeof msg.text === 'string' ? msg.text : '';
      // Privacy: only send eligible text — cap length, skip huge blobs.
      if (!text.trim() || text.length > 2000) {
        sendResponse({ ok: true, corrected: text });
        return;
      }
      const backendUrl = normalizeBackendUrl(settings.backendUrl);
      const cacheKey = `${settings.provider}::${settings.model}::${text}`;
      const hit = cache.get(cacheKey);
      if (hit !== undefined) {
        sendResponse({ ok: true, corrected: hit });
        return;
      }
      // Route 1 (BYOK direct): user's saved API key — works with NO backend.
      if (key) {
        const directProvider = detectProvider(key, settings.provider);
        const directModel = pickModelForProvider(settings.model, directProvider);
        const result = await aiCorrect(text, {
          apiKey: key,
          provider: directProvider,
          model: directModel,
        });
        if (result.ok && typeof result.corrected === 'string') {
          cachePut(cacheKey, result.corrected);
          console.log(`[AutoCorrect AI] AI_CORRECT via direct (${directProvider}): textLen=${text.length}`);
          sendResponse({ ok: true, corrected: result.corrected });
        } else {
          console.log(`[AutoCorrect AI] AI_CORRECT direct failed: ${result.error ?? 'unknown'}`);
          sendResponse({ ok: false, error: result.error ?? 'AI failed' });
        }
        return;
      }
      // Route 2 (optional local proxy): used only when no key is pasted in popup.
      if (proxyUp !== false) {
        const proxyTarget = proxyProvider ?? (settings.provider === 'groq' ? 'groq' : 'nvidia');
        const proxyModel = pickModelForProvider(settings.model, proxyTarget);
        const result = await proxyCorrect(backendUrl, text, proxyModel, settings.provider);
        if (result.ok && typeof result.corrected === 'string') {
          proxyUp = true;
          if (result.provider === 'nvidia' || result.provider === 'groq') {
            proxyProvider = result.provider;
          }
          cachePut(cacheKey, result.corrected);
          console.log(
            `[AutoCorrect AI] AI_CORRECT via proxy (${proxyProvider ?? proxyTarget}): textLen=${text.length} outLen=${result.corrected.length}`
          );
          sendResponse({ ok: true, corrected: result.corrected });
          return;
        }
        console.log(`[AutoCorrect AI] AI_CORRECT proxy failed: ${result.error ?? 'unknown'}`);
        proxyUp = result.error === 'Proxy unreachable' ? false : proxyUp;
        sendResponse({ ok: false, error: result.error ?? 'AI failed' });
        return;
      }
      console.log('[AutoCorrect AI] AI_CORRECT: no AI route available');
      sendResponse({ ok: false, error: 'Paste your API key in the extension popup.' });
    })();
    return true;
  }

  return false;
});
