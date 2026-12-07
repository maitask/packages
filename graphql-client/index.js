/**
 * @maitask/graphql-client
 * GraphQL query/mutation execution over HTTPS
 *
 * @version 0.1.1
 * @license MIT
 */

const PACKAGE_VERSION = '0.1.1';
const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const MAX_REQUEST_BODY_BYTES = 10 * 1024 * 1024;
const MAX_ERROR_BYTES = 16 * 1024;
const MAX_ERROR_MESSAGE_LENGTH = 16 * 1024;
const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection']);
const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'cookie',
  'set-cookie',
  'x-auth-token'
]);

async function execute(input, options = {}, context = {}) {
  const activeSecrets = [];
  try {
    const safeOptions = asObjectOrEmpty(options);
    const safeContext = asObjectOrEmpty(context);
    const payload = asObject(input);
    const url = readRequiredUrl(
      payload.url,
      safeOptions.allowInsecureHttp === true,
      safeOptions.allowPrivateHosts === true
    );
    const query = readRequiredString(payload.query, 'query');
    const timeoutMs = readTimeout(safeOptions.timeoutMs);
    const maxResponseBytes = readMaxResponseBytes(safeOptions.maxResponseBytes);

    const secrets = Object.create(null);
    copySafeOwnEntries(secrets, asObjectOrEmpty(safeOptions.secrets));
    copySafeOwnEntries(secrets, asObjectOrEmpty(safeContext.secrets));
    for (const key of Object.keys(secrets)) {
      const value = secrets[key];
      if (typeof value === 'string' && value) {
        activeSecrets.push(value);
      }
    }
    const parsedMetaUrl = new URL(url);
    const safeMetaUrl = `${parsedMetaUrl.origin}${parsedMetaUrl.pathname}`;

    const requestBody = {
      query,
      variables: asObjectOrDefault(payload.variables, {})
    };
    if (typeof payload.operationName === 'string' && payload.operationName.trim()) {
      requestBody.operationName = payload.operationName.trim();
    }

    const headers = buildRequestHeaders(payload.headers, safeOptions.headers, safeOptions.tokenSecret, secrets, activeSecrets);

    const result = await fetchJson(url, {
      method: 'POST',
      headers,
      body: requestBody,
      timeoutMs,
      maxResponseBytes
    });

    const errors = Array.isArray(result.errors) ? result.errors : [];
    const hasData = result.data != null;

    if (errors.length > 0) {
      return {
        success: false,
        data: {
          data: hasData ? result.data : null,
          errors,
          extensions: result.extensions || null
        },
        error: {
          message: 'GraphQL responded with one or more errors',
          code: 'GRAPHQL_RESPONSE_ERROR',
          type: 'GraphQLResponseError'
        },
        metadata: {
          package: '@maitask/graphql-client',
          url: safeMetaUrl,
          timestamp: new Date().toISOString(),
          version: PACKAGE_VERSION
        }
      };
    }

    return {
      success: true,
      data: {
        data: hasData ? result.data : null,
        errors: [],
        extensions: result.extensions || null
      },
      metadata: {
        package: '@maitask/graphql-client',
        url: safeMetaUrl,
        timestamp: new Date().toISOString(),
        version: PACKAGE_VERSION
      }
    };
  } catch (error) {
    return buildError(error, 'GRAPHQL_CLIENT_ERROR', 'GraphQLClientError', activeSecrets);
  }
}

if (typeof module !== 'undefined') {
  module.exports = { execute };
}
execute;

function buildRequestHeaders(inputHeaders, optionHeaders, rawTokenSecret, secrets, activeSecrets) {
  const canonical = new Map();
  canonical.set('content-type', ['Content-Type', 'application/json']);

  const applyLayer = (source) => {
    const parsed = asHeaders(source);
    for (const key of Object.keys(parsed)) {
      const lower = key.toLowerCase();
      if (FORBIDDEN_HEADERS.has(lower)) {
        throw new Error(`Header '${key}' is not permitted`);
      }
      canonical.set(lower, [key, parsed[key]]);
    }
  };

  applyLayer(inputHeaders);
  applyLayer(optionHeaders);

  const tokenSecret = readOptionalString(rawTokenSecret);
  if (tokenSecret) {
    if (!isSafeKey(tokenSecret) || !Object.hasOwn(secrets, tokenSecret)) {
      throw new Error(`${tokenSecret} is required`);
    }
    const tokenValue = readRequiredString(secrets[tokenSecret], tokenSecret);
    canonical.set('authorization', ['Authorization', `Bearer ${tokenValue}`]);
  }

  // Always enforce JSON content-type for GraphQL JSON POST body
  canonical.set('content-type', ['Content-Type', 'application/json']);

  const headers = Object.create(null);
  for (const [lower, [name, val]] of canonical.entries()) {
    headers[name] = val;
    if (SENSITIVE_HEADER_NAMES.has(lower) && val) {
      activeSecrets.push(val);
      for (const part of val.split(/\s+/)) {
        if (part.length >= 6) activeSecrets.push(part);
      }
    }
  }
  return headers;
}

async function fetchJson(url, { method, headers, body, timeoutMs, maxResponseBytes }) {
  const serializedBody = JSON.stringify(body);
  if (utf8ByteLength(serializedBody) > MAX_REQUEST_BODY_BYTES) {
    throw new Error(`GraphQL request body exceeds ${MAX_REQUEST_BODY_BYTES} byte limit`);
  }

  const runtimeFetch = usesMaitaskRuntimeFetch();
  const controller = runtimeFetch ? null : new AbortController();
  const timer = runtimeFetch ? null : setTimeout(() => controller.abort(), timeoutMs);

  try {
    const fetchInit = {
      method,
      headers,
      body: serializedBody,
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
      throw new Error('GraphQL client does not follow HTTP redirects');
    }

    if (!response.ok) {
      const errorText = await readBoundedText(response, MAX_ERROR_BYTES, false);
      const errorJson = tryParseJson(errorText);
      throw new Error(
        errorJson?.errors?.[0]?.message ||
          errorJson?.message ||
          errorText ||
          `Request failed with status ${response.status}`
      );
    }

    const text = await readBoundedText(response, maxResponseBytes, true);
    const json = tryParseJson(text);

    if (json == null || typeof json !== 'object' || Array.isArray(json)) {
      throw new Error('GraphQL response is not valid JSON');
    }

    return json;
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

async function cancelBodyQuietly(response) {
  if (response?.body && typeof response.body.cancel === 'function') {
    try { await response.body.cancel(); } catch {}
  }
}

function asObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('input must be an object');
  }
  return value;
}

function asObjectOrDefault(value, fallback) {
  if (!value) return fallback;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('variables must be an object');
  }
  return value;
}

function asHeaders(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  const headers = Object.create(null);
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(value, key) || !isSafeKey(key)) continue;
    const item = value[key];
    if (item == null) continue;
    const strVal = String(item);
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key) || /[\r\n\0]/.test(strVal)) {
      throw new Error(`Invalid header '${key}'`);
    }
    headers[key] = strVal;
  }
  return headers;
}

function isSafeKey(key) {
  return key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

function copySafeOwnEntries(target, source) {
  for (const key of Object.keys(source)) {
    if (Object.hasOwn(source, key) && isSafeKey(key)) {
      target[key] = source[key];
    }
  }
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

function tryParseJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function readRequiredString(value, key) {
  const text = value == null ? '' : String(value).trim();
  if (!text) throw new Error(`${key} is required`);
  return text;
}

function readOptionalString(value) {
  return value == null ? '' : String(value).trim();
}

function asObjectOrEmpty(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  return value;
}

function readRequiredUrl(value, allowInsecureHttp, allowPrivateHosts) {
  let url;
  try {
    url = new URL(readRequiredString(value, 'url'));
  } catch {
    throw new Error('url must be a valid HTTP or HTTPS URL');
  }
  if (url.username || url.password) {
    throw new Error('url must not include embedded credentials');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && allowInsecureHttp)) {
    throw new Error('url must use https unless allowInsecureHttp is enabled');
  }
  if (!allowPrivateHosts && isPrivateOrLocalHost(url.hostname)) {
    throw new Error('url must not point to a private or internal host');
  }
  return url.toString();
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
  const normalized = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (
    !normalized ||
    normalized === 'localhost' ||
    normalized === 'local' ||
    normalized === 'internal' ||
    normalized === 'localdomain' ||
    normalized.endsWith('.localhost') ||
    normalized.endsWith('.local') ||
    normalized.endsWith('.internal') ||
    normalized.endsWith('.localdomain')
  ) {
    return true;
  }
  if (normalized.includes(':')) {
    const clean = normalized.split('%')[0];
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
  const ipv4 = normalized.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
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
  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }
  const right = parsePart(halves[1]);
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array(missing).fill(0), ...right];
}

function readTimeout(value) {
  const timeout = Number(value);
  if (!Number.isFinite(timeout) || timeout <= 0) return 30000;
  return Math.min(Math.max(Math.trunc(timeout), 1), 120000);
}

function readMaxResponseBytes(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_MAX_RESPONSE_BYTES;
  return Math.min(Math.max(Math.trunc(parsed), 1024), DEFAULT_MAX_RESPONSE_BYTES);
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

async function readBoundedText(response, maxBytes, throwOnLimit) {
  if (throwOnLimit) {
    const contentLength = Number(response.headers?.get?.('content-length') || 0);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await cancelBodyQuietly(response);
      throw new Error(`GraphQL response exceeds ${maxBytes} byte limit`);
    }
  }
  if (response?.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = typeof TextDecoder === 'function' ? new TextDecoder() : null;
    let out = '';
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        const chunk = toUint8Array(value);
        if (totalBytes + chunk.byteLength > maxBytes) {
          if (throwOnLimit) {
            throw new Error(`GraphQL response exceeds ${maxBytes} byte limit`);
          }
          const remaining = maxBytes - totalBytes;
          if (remaining > 0) {
            const slice = chunk.subarray(0, remaining);
            out += decoder ? decoder.decode(slice, { stream: true }) : bytesToLatin1(slice);
          }
          break;
        }
        out += decoder ? decoder.decode(chunk, { stream: true }) : bytesToLatin1(chunk);
        totalBytes += chunk.byteLength;
      }
    } finally {
      try {
        await reader.cancel();
      } catch {}
    }
    if (decoder) out += decoder.decode();
    return out;
  }
  const text = await response.text();
  if (typeof text === 'string' && utf8ByteLength(text) > maxBytes) {
    if (throwOnLimit) {
      throw new Error(`GraphQL response exceeds ${maxBytes} byte limit`);
    }
    return text.slice(0, maxBytes);
  }
  return text || '';
}

function buildError(error, code, type, activeSecrets = []) {
  let safeMessage = String(error?.message || 'Unknown error');
  const uniqueSecrets = [...new Set((activeSecrets || []).filter(s => typeof s === 'string' && s))]
    .sort((a, b) => b.length - a.length);
  for (const secret of uniqueSecrets) {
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
      package: '@maitask/graphql-client',
      timestamp: new Date().toISOString(),
      version: PACKAGE_VERSION
    }
  };
}
