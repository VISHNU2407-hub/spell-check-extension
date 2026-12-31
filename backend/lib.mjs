/**
 * Shared helpers for the AutoCorrect AI local proxy backend.
 * Plain Node (no dependencies). Never logs secrets.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PORT = 8787;
export const MAX_TEXT_LENGTH = 2000;

/** Parse `KEY=VALUE` lines (supports quotes + comments). Pure — unit tested. */
export function parseEnvText(text) {
  const out = {};
  for (const rawLine of String(text).split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    let key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) out[key] = val;
  }
  return out;
}

/**
 * Load `.env` from the project root into process.env (without overriding
 * real environment variables). Never prints values.
 */
export function loadEnvFile() {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const candidates = [join(root, '.env'), join(root, 'backend', '.env')];
  for (const file of candidates) {
    try {
      if (!existsSync(file)) continue;
      const parsed = parseEnvText(readFileSync(file, 'utf8'));
      for (const [k, v] of Object.entries(parsed)) {
        if (process.env[k] === undefined) process.env[k] = v;
      }
      console.log(`[proxy] loaded env file: ${file}`);
      return file;
    } catch (err) {
      console.error(`[proxy] could not read ${file}: ${err?.message ?? err}`);
    }
  }
  return null;
}

/** Validate a POST /api/correct body. Pure — unit tested. */
export function validateCorrectBody(body) {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Invalid JSON body' };
  const { text, model } = body;
  if (typeof text !== 'string' || !text.trim()) {
    return { ok: false, error: 'Field "text" must be a non-empty string' };
  }
  if (text.length > MAX_TEXT_LENGTH) {
    return { ok: false, error: `Field "text" exceeds ${MAX_TEXT_LENGTH} characters` };
  }
  if (
    model !== undefined &&
    (typeof model !== 'string' ||
      model.includes('..') ||
      !/^[a-z0-9._/-]{1,80}$/i.test(model))
  ) {
    return { ok: false, error: 'Field "model" is invalid' };
  }
  return { ok: true };
}

/** Build the OpenAI-compatible chat completions request payload. The API key is only attached server-side. */
export function buildGroqPayload(text, model, systemPrompt, provider = 'groq') {
  const payload = {
    model,
    temperature: 0,
    max_tokens: 512,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: text },
    ],
  };
  if (provider === 'nvidia' && /nemotron|qwen/i.test(model)) {
    payload.chat_template_kwargs = { enable_thinking: false };
  }
  return payload;
}

/**
 * Safety-net parser for LLM output: strips <think> blocks, reasoning
 * prefixes, wrapping markdown code fences, and common label prefixes like
 * "Corrected text:", trimming only outer whitespace while preserving internal
 * newlines.
 */
export function sanitizeModelOutput(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw.replace(/<think>[\s\S]*?<\/think>/gi, '');
  // Drop any unclosed leading <think> block if a model truncated mid-thought.
  text = text.replace(/^\s*<think>[\s\S]*$/i, '');
  // Strip wrapping markdown code fence only if the entire response is fenced once.
  const fence = text.trim().match(/^```(?:\w+)?\s*\r?\n([\s\S]*?)\r?\n```$/);
  if (fence && !fence[1].includes('```')) text = fence[1];
  // Remove leading label or reasoning prefixes.
  text = text
    .trim()
    .replace(/^(?:corrected(?:\s+text)?|fixed(?:\s+text)?|output|result|final\s+answer|reasoning|thinking)\s*:\s*/i, '')
    .trim();
  return text;
}

export const PROVIDER_ENDPOINTS = {
  nvidia: 'https://integrate.api.nvidia.com/v1/chat/completions',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
};

export const PROVIDER_DEFAULT_MODELS = {
  nvidia: 'nvidia/nemotron-3-ultra-550b-a55b',
  groq: 'openai/gpt-oss-20b',
};

/**
 * Resolve which upstream AI provider to use from env vars and an optional
 * requested provider ('nvidia' | 'groq' | 'auto').
 */
export function resolveProvider(env, requested = 'auto') {
  const nvidiaKey = (env.NVIDIA_API_KEY ?? '').trim();
  const groqKey = (env.GROQ_API_KEY ?? '').trim();
  const hasNvidia = nvidiaKey.length > 0;
  const hasGroq = groqKey.length > 0;

  let chosen = null;
  if (requested === 'nvidia' && hasNvidia) chosen = 'nvidia';
  else if (requested === 'groq' && hasGroq) chosen = 'groq';
  else if (hasNvidia) chosen = 'nvidia';
  else if (hasGroq) chosen = 'groq';

  if (!chosen) {
    return { provider: null, endpoint: null, apiKey: '', defaultModel: PROVIDER_DEFAULT_MODELS.nvidia, hasNvidia, hasGroq };
  }
  const apiKey = chosen === 'nvidia' ? nvidiaKey : groqKey;
  const envModel = chosen === 'nvidia' ? env.NVIDIA_MODEL : env.GROQ_MODEL;
  const defaultModel = (envModel ?? PROVIDER_DEFAULT_MODELS[chosen]).trim() || PROVIDER_DEFAULT_MODELS[chosen];
  return {
    provider: chosen,
    endpoint: PROVIDER_ENDPOINTS[chosen],
    apiKey,
    defaultModel,
    hasNvidia,
    hasGroq,
  };
}
