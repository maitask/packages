/**
 * @maitask/image-generator
 * Image generation via OpenAI or Stability AI APIs
 *
 * @version 0.1.1
 * @license MIT
 */

const PACKAGE_VERSION = '0.1.1';
const OPENAI_URL = 'https://api.openai.com/v1/images/generations';
const STABILITY_URL = 'https://api.stability.ai/v1/generation/stable-diffusion-xl-1024-v1-0/text-to-image';

const DEFAULT_MAX_IMAGE_RESPONSE_BYTES = 15 * 1024 * 1024;
const HARD_MAX_IMAGE_RESPONSE_BYTES = 25 * 1024 * 1024;
const MAX_IMAGE_ERROR_BYTES = 16 * 1024;
const MAX_ERROR_MESSAGE_LENGTH = 2000;

async function execute(input, options = {}, context = {}) {
  let activeApiKey = '';
  try {
    const safeOptions = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
    const safeContext = context && typeof context === 'object' && !Array.isArray(context) ? context : {};
    const payload = asObject(input);
    const prompt = readRequiredString(payload.prompt, 'prompt');
    const provider = normalizeProvider(safeOptions.provider || payload.provider || 'openai');
    const secrets = safeContext.secrets && typeof safeContext.secrets === 'object' ? safeContext.secrets : {};
    const contextKey = provider === 'stability' ? secrets.STABILITY_API_KEY : secrets.OPENAI_API_KEY;
    const apiKey = readRequiredString(safeOptions.apiKey || contextKey, 'apiKey');
    activeApiKey = apiKey;
    const timeoutMs = readTimeout(safeOptions.timeoutMs);
    const maxResponseBytes = readMaxResponseBytes(safeOptions.maxResponseBytes);
    const endpoint = resolveEndpoint(provider, safeOptions);

    const generated =
      provider === 'stability'
        ? await generateWithStability({ endpoint, prompt, apiKey, payload, timeoutMs, maxResponseBytes })
        : await generateWithOpenAI({ endpoint, prompt, apiKey, payload, timeoutMs, maxResponseBytes });

    return {
      success: true,
      data: {
        provider,
        prompt,
        ...generated
      },
      metadata: {
        package: '@maitask/image-generator',
        timestamp: new Date().toISOString(),
        version: PACKAGE_VERSION
      }
    };
  } catch (error) {
    return buildError(error, 'IMAGE_GENERATOR_ERROR', 'ImageGeneratorError', activeApiKey);
  }
}

if (typeof module !== 'undefined') {
  module.exports = { execute };
}
execute;

function resolveEndpoint(provider, safeOptions) {
  const defaultUrl = provider === 'stability' ? STABILITY_URL : OPENAI_URL;
  const rawBaseUrl = safeOptions.baseUrl;
  if (rawBaseUrl === undefined || rawBaseUrl === null || String(rawBaseUrl).trim() === '') {
    return defaultUrl;
  }
  const allowInsecureHttp = safeOptions.allowInsecureHttp === true;
  const allowPrivateHosts = safeOptions.allowPrivateHosts === true;
  let parsed;
  try {
    parsed = new URL(String(rawBaseUrl).trim());
  } catch {
    throw new Error('options.baseUrl must be a valid HTTP or HTTPS URL');
  }
  if (parsed.username || parsed.password) {
    throw new Error('options.baseUrl must not include embedded credentials');
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && allowInsecureHttp)) {
    throw new Error('options.baseUrl must use https unless options.allowInsecureHttp is enabled');
  }
  if (!allowPrivateHosts && isPrivateOrLocalHost(parsed.hostname)) {
    throw new Error('options.baseUrl must not point to a private or internal host');
  }
  return parsed.toString();
}

async function generateWithOpenAI({ endpoint, prompt, apiKey, payload, timeoutMs, maxResponseBytes }) {
  const model = readOptionalString(payload.model, 'dall-e-3');
  const size = readOptionalString(payload.size, '1024x1024');
  const nInput = toPositiveInteger(payload.n, 1);
  const n = model === 'dall-e-3' ? 1 : Math.min(nInput, 10);

  const body = { model, prompt, n, size };

  const data = await fetchJson(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body,
    timeoutMs,
    maxResponseBytes
  });

  const list = Array.isArray(data.data) ? data.data : [];
  return {
    model,
    size,
    count: list.length,
    images: list.map(item => ({
      url: item?.url || null,
      b64: item?.b64_json || null,
      revisedPrompt: item?.revised_prompt || null
    }))
  };
}

async function generateWithStability({ endpoint, prompt, apiKey, payload, timeoutMs, maxResponseBytes }) {
  const width = clampDimension(toPositiveInteger(payload.width, 1024));
  const height = clampDimension(toPositiveInteger(payload.height, 1024));
  const samples = Math.min(toPositiveInteger(payload.n, 1), 4);

  const body = {
    text_prompts: [{ text: prompt }],
    width,
    height,
    samples
  };

  const data = await fetchJson(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body,
    timeoutMs,
    maxResponseBytes
  });

  const list = Array.isArray(data.artifacts) ? data.artifacts : [];
  return {
    width,
    height,
    count: list.length,
    images: list.map(item => ({
      b64: item?.base64 || null,
      finishReason: item?.finishReason || null,
      seed: item?.seed ?? null
    }))
  };
}

function clampDimension(value) {
  return Math.min(Math.max(value, 64), 4096);
}

function normalizeProvider(value) {
  const provider = String(value || '').trim().toLowerCase();
  if (provider === 'openai' || provider === 'stability') {
    return provider;
  }
  throw new Error(`Unsupported provider '${value}'. Use 'openai' or 'stability'.`);
}

function usesMaitaskRuntimeFetch() {
  return Boolean(
    typeof Deno !== 'undefined' &&
      Deno &&
      Deno.core &&
      Deno.core.ops &&
      typeof Deno.core.ops.op_http_request === 'function'
  );
}

function toUint8Array(value) {
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return new Uint8Array(value);
}

function bytesToLatin1(bytes) {
  const chunkSize = 0x8000;
  const parts = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(offset, offset + chunkSize)));
  }
  return parts.join('');
}

function utf8ByteLength(text) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.byteLength(text, 'utf8');
  }
  if (typeof TextEncoder === 'function') {
    return new TextEncoder().encode(text).byteLength;
  }
  return text.length * 3;
}

async function cancelBodyQuietly(response) {
  if (response?.body && typeof response.body.cancel === 'function') {
    try { await response.body.cancel(); } catch {}
  }
}

async function readBoundedText(response, maxBytes, throwOnLimit) {
  if (throwOnLimit) {
    const contentLength = Number(response.headers?.get?.('content-length') || 0);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await cancelBodyQuietly(response);
      throw new Error(`Image generation response exceeds ${maxBytes} byte limit`);
    }
  }
  if (response?.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = typeof TextDecoder === 'function' ? new TextDecoder() : null;
    let out = '';
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        const chunk = toUint8Array(value);
        if (total + chunk.byteLength > maxBytes) {
          if (throwOnLimit) {
            throw new Error(`Image generation response exceeds ${maxBytes} byte limit`);
          }
          const remaining = maxBytes - total;
          if (remaining > 0) {
            const slice = chunk.subarray(0, remaining);
            out += decoder ? decoder.decode(slice, { stream: true }) : bytesToLatin1(slice);
          }
          break;
        }
        out += decoder ? decoder.decode(chunk, { stream: true }) : bytesToLatin1(chunk);
        total += chunk.byteLength;
      }
    } finally {
      try { await reader.cancel(); } catch {}
    }
    if (decoder) out += decoder.decode();
    return out;
  }
  const text = await response.text();
  if (typeof text === 'string' && utf8ByteLength(text) > maxBytes) {
    if (throwOnLimit) {
      throw new Error(`Image generation response exceeds ${maxBytes} byte limit`);
    }
    return text.slice(0, maxBytes);
  }
  return text || '';
}

async function fetchJson(url, { method, headers, body, timeoutMs, maxResponseBytes }) {
  const runtimeFetch = usesMaitaskRuntimeFetch();
  const controller = runtimeFetch ? null : new AbortController();
  const timer = runtimeFetch ? null : setTimeout(() => controller.abort(), timeoutMs);

  try {
    const fetchInit = {
      method,
      headers,
      body: JSON.stringify(body),
      redirect: 'manual',
      timeoutMs
    };
    if (runtimeFetch) {
      fetchInit.maxResponseBytes = maxResponseBytes;
    } else {
      fetchInit.signal = controller.signal;
    }
    const response = await fetch(url, fetchInit);
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      await cancelBodyQuietly(response);
      throw new Error('Image generation endpoint must not redirect');
    }

    if (!response.ok) {
      const errText = await readBoundedText(response, MAX_IMAGE_ERROR_BYTES, false);
      const errData = tryParseJson(errText);
      throw new Error(
        errData?.error?.message ||
          errData?.message ||
          errText ||
          `Upstream request failed with status ${response.status}`
      );
    }

    const text = await readBoundedText(response, maxResponseBytes, true);
    const data = tryParseJson(text);

    if (data == null || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('Upstream response is not valid JSON');
    }

    return data;
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error(`Request timed out after ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

function isPrivateOrLocalIpv4(a, b) {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

function isPrivateOrLocalHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (
    !host ||
    host === 'localhost' ||
    host === 'local' ||
    host === 'internal' ||
    host === 'localdomain' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localdomain')
  ) {
    return true;
  }
  if (host.includes(':')) {
    const clean = host.split('%')[0];
    const hextets = parseIpv6Hextets(clean);
    if (!hextets) return true;
    const allZero = hextets.every(part => part === 0);
    const isLoopback = hextets.slice(0, 7).every(part => part === 0) && hextets[7] === 1;
    if (allZero || isLoopback) return true;
    if ((hextets[0] & 0xffc0) === 0xfe80) return true;
    if ((hextets[0] & 0xfe00) === 0xfc00) return true;
    if (hextets.slice(0, 5).every(part => part === 0) && hextets[5] === 0xffff) {
      return isPrivateOrLocalIpv4((hextets[6] >>> 8) & 0xff, hextets[6] & 0xff);
    }
    if (hextets.slice(0, 6).every(part => part === 0)) {
      return isPrivateOrLocalIpv4((hextets[6] >>> 8) & 0xff, hextets[6] & 0xff);
    }
    if (hextets[0] === 0x0064 && hextets[1] === 0xff9b && hextets.slice(2, 6).every(part => part === 0)) {
      return isPrivateOrLocalIpv4((hextets[6] >>> 8) & 0xff, hextets[6] & 0xff);
    }
    return false;
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ipv4) return false;
  const [, a, b, c, d] = ipv4.map(Number);
  if ([a, b, c, d].some(octet => octet < 0 || octet > 255)) return true;
  return isPrivateOrLocalIpv4(a, b);
}

function parseIpv6Hextets(address) {
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const parsePart = part => {
    if (!part) return [];
    const tokens = part.split(':');
    const out = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (!token) return null;
      if (token.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const v4 = token.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
        if (!v4) return null;
        const octets = v4.slice(1).map(Number);
        if (octets.some(o => o < 0 || o > 255)) return null;
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(token)) return null;
        out.push(parseInt(token, 16));
      }
    }
    return out;
  };
  const left = parsePart(halves[0]);
  if (!left) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const right = parsePart(halves[1]);
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array(missing).fill(0), ...right];
}

function toPositiveInteger(value, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return fallback;
  }
  return Math.floor(num);
}

function tryParseJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function asObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('input must be an object');
  }
  return value;
}

function readRequiredString(value, key) {
  const text = readOptionalString(value);
  if (!text) throw new Error(`${key} is required`);
  return text;
}

function readOptionalString(value, fallback = '') {
  if (value == null) return fallback;
  return String(value).trim() || fallback;
}

function readTimeout(value) {
  const timeout = Number(value);
  if (!Number.isFinite(timeout) || timeout <= 0) return 30000;
  return Math.min(Math.max(Math.trunc(timeout), 1000), 120000);
}

function readMaxResponseBytes(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_MAX_IMAGE_RESPONSE_BYTES;
  return Math.min(Math.max(Math.trunc(parsed), 1024), HARD_MAX_IMAGE_RESPONSE_BYTES);
}

function buildError(error, code, type, secret = '') {
  let safeMessage = String(error?.message || 'Unknown error');
  if (secret) {
    safeMessage = safeMessage.split(secret).join('[redacted]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) {
      safeMessage = safeMessage.split(encoded).join('[redacted]');
    }
  }
  safeMessage = safeMessage.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, '[redacted-url]');
  safeMessage = safeMessage.slice(0, MAX_ERROR_MESSAGE_LENGTH);
  return {
    success: false,
    error: {
      message: safeMessage,
      code,
      type
    },
    metadata: {
      package: '@maitask/image-generator',
      timestamp: new Date().toISOString(),
      version: PACKAGE_VERSION
    }
  };
}
