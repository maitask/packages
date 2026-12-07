/**
 * @maitask/s3-storage
 * S3-compatible object storage operations via presigned URLs
 *
 * @version 0.1.1
 * @license MIT
 */

const PACKAGE_NAME = '@maitask/s3-storage';
const PACKAGE_VERSION = '0.1.1';
const OPERATIONS = new Set(['list', 'upload', 'download', 'delete']);
const MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024;
const MAX_READ_RETRIES = 2;
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

const RE_S3_CONTENTS = /<Contents>[\s\S]*?<\/Contents>/g;
const RE_S3_KEY = /<Key>([\s\S]*?)<\/Key>/;
const RE_S3_SIZE = /<Size>([\s\S]*?)<\/Size>/;
const RE_S3_LAST_MODIFIED = /<LastModified>([\s\S]*?)<\/LastModified>/;
const RE_S3_ETAG = /<ETag>([\s\S]*?)<\/ETag>/;
const RE_S3_PREFIX = /<Prefix>([\s\S]*?)<\/Prefix>/;
const RE_S3_IS_TRUNCATED = /<IsTruncated>([\s\S]*?)<\/IsTruncated>/;
const RE_S3_NEXT_TOKEN = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/;

async function execute(input, options = {}, context = {}) {
  try {
    const safeOptions = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
    const payload = asObject(input);
    const operation = normalizeOperation(payload.operation);
    const timeoutMs = readTimeout(safeOptions.timeoutMs);

    const result = await runWithPresignedUrl(operation, payload, safeOptions, timeoutMs);

    return {
      success: true,
      data: result,
      metadata: {
        package: PACKAGE_NAME,
        operation,
        timestamp: new Date().toISOString(),
        version: PACKAGE_VERSION
      }
    };
  } catch (error) {
    return buildError(error, 'S3_STORAGE_ERROR', 'S3StorageError');
  }
}

if (typeof module !== 'undefined') {
  module.exports = { execute };
}
execute;

function normalizeOperation(value) {
  const operation = String(value || '').trim().toLowerCase();
  if (!OPERATIONS.has(operation)) {
    throw new Error(`Unsupported operation '${value}'. Use list/upload/download/delete.`);
  }
  return operation;
}

function validatePresignedUrl(rawUrl, options = {}) {
  const parsed = new URL(readRequiredString(rawUrl, 'presignedUrl'));
  if (parsed.username || parsed.password) {
    throw new Error('presignedUrl must not embed credentials');
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && options?.allowInsecureHttp === true)) {
    throw new Error('presignedUrl must use https');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  const allowPrivate = options?.allowPrivateHosts === true || options?.allowPrivateHost === true;
  if (!allowPrivate && isBlockedHost(host)) {
    throw new Error('presignedUrl host is not permitted');
  }
  return parsed.toString();
}

function isBlockedHost(hostname) {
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
    if ((hextets[0] & 0xffc0) === 0xfe80) return true; // fe80::/10
    if ((hextets[0] & 0xfe00) === 0xfc00) return true; // fc00::/7
    if (hextets.slice(0, 5).every(part => part === 0) && hextets[5] === 0xffff) return true; // ::ffff:0:0/96
    return false;
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ipv4) return false;
  const [, a, b, c, d] = ipv4.map(Number);
  if ([a, b, c, d].some(octet => octet < 0 || octet > 255)) return true;
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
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

async function runWithPresignedUrl(operation, payload, options, timeoutMs) {
  const url = validatePresignedUrl(payload.presignedUrl, options);
  const rawRetries = Number(options.retries);
  const retries = Number.isFinite(rawRetries) && rawRetries >= 0
    ? Math.min(Math.trunc(rawRetries), 5)
    : MAX_READ_RETRIES;

  if (operation === 'list') {
    const response = await fetchWithTimeout(url, {
      method: 'GET',
      headers: asHeaders(payload.headers),
      timeoutMs,
      retries
    });
    await ensureOk(response);
    const xml = await readBoundedText(response, MAX_DOWNLOAD_BYTES);
    return {
      mode: 'presigned-url',
      ...parseS3ListXml(xml),
      status: response.status
    };
  }

  if (operation === 'upload') {
    if (payload.body == null) {
      throw new Error('body is required for upload');
    }

    const response = await fetchWithTimeout(url, {
      method: 'PUT',
      headers: asHeaders(payload.headers),
      body: serializeBody(payload.body),
      timeoutMs,
      retries: 0
    });

    await ensureOk(response);

    return {
      mode: 'presigned-url',
      uploaded: true,
      status: response.status
    };
  }

  if (operation === 'download') {
    const responseType = normalizeResponseType(options.responseType ?? payload.responseType);
    const response = await fetchWithTimeout(url, {
      method: 'GET',
      headers: asHeaders(payload.headers),
      timeoutMs,
      retries
    });
    await ensureOk(response);

    if (responseType === 'base64') {
      const bytes = await readBoundedBytes(response, MAX_DOWNLOAD_BYTES);
      const bodyBase64 = bytesToBase64(bytes);
      return {
        mode: 'presigned-url',
        encoding: 'base64',
        content: bodyBase64,
        bodyBase64,
        size: bytes.byteLength,
        contentType: response.headers?.get?.('content-type') || null,
        status: response.status
      };
    }

    const content = await readBoundedText(response, MAX_DOWNLOAD_BYTES);
    return {
      mode: 'presigned-url',
      encoding: 'text',
      content,
      size: content.length,
      contentType: response.headers?.get?.('content-type') || null,
      status: response.status
    };
  }

  const response = await fetchWithTimeout(url, {
    method: 'DELETE',
    headers: asHeaders(payload.headers),
    timeoutMs,
    retries: 0
  });
  await ensureOk(response);

  return {
    mode: 'presigned-url',
    deleted: true,
    status: response.status
  };
}

function normalizeResponseType(value) {
  if (value === undefined || value === null || value === '') return 'text';
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'text' || normalized === 'base64') {
    return normalized;
  }
  throw new Error(`Unsupported responseType '${value}'. Use 'text' or 'base64'.`);
}

function decodeXmlEntities(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function matchXmlTag(xml, regex) {
  const match = regex.exec(xml);
  return match ? decodeXmlEntities(match[1]) : null;
}

function parseS3ListXml(xml) {
  const source = String(xml || '');
  const contents = [];
  RE_S3_CONTENTS.lastIndex = 0;
  let blockMatch;
  while ((blockMatch = RE_S3_CONTENTS.exec(source)) !== null) {
    const block = blockMatch[0];
    const key = matchXmlTag(block, RE_S3_KEY);
    if (key !== null) {
      const size = Number(matchXmlTag(block, RE_S3_SIZE) || 0);
      const lastModified = matchXmlTag(block, RE_S3_LAST_MODIFIED);
      const etag = matchXmlTag(block, RE_S3_ETAG);
      contents.push({
        key,
        size: Number.isFinite(size) ? size : 0,
        lastModified,
        etag: etag ? etag.replace(/^"|"$/g, '') : null
      });
    }
  }
  const prefix = matchXmlTag(source, RE_S3_PREFIX) || '';
  const isTruncated = matchXmlTag(source, RE_S3_IS_TRUNCATED) === 'true';
  const nextContinuationToken = matchXmlTag(source, RE_S3_NEXT_TOKEN) || null;
  return {
    prefix,
    keyCount: contents.length,
    isTruncated,
    nextContinuationToken,
    objects: contents
  };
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

async function fetchWithTimeout(url, { method, headers, body, timeoutMs, retries = 0 }) {
  const runtimeFetch = usesMaitaskRuntimeFetch();
  const maxRetries = method === 'GET' ? retries : 0;
  const deadlineAt = Date.now() + timeoutMs;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      throw new Error(`Request timed out after ${timeoutMs}ms`);
    }
    const controller = runtimeFetch ? null : new AbortController();
    const timer = runtimeFetch ? null : setTimeout(() => controller.abort(), remainingMs);

    try {
      const fetchInit = {
        method,
        headers,
        body,
        redirect: 'manual',
        timeoutMs: remainingMs
      };
      if (runtimeFetch) {
        fetchInit.maxResponseBytes = MAX_DOWNLOAD_BYTES;
      } else {
        fetchInit.signal = controller.signal;
      }
      const response = await fetch(url, fetchInit);
      if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
        if (response?.body && typeof response.body.cancel === 'function') {
          try { await response.body.cancel(); } catch {}
        }
        const redirectErr = new Error('Presigned URL redirects are not permitted');
        redirectErr.nonRetryable = true;
        throw redirectErr;
      }
      if (!response.ok && attempt < maxRetries && RETRYABLE_STATUSES.has(response.status)) {
        if (response?.body && typeof response.body.cancel === 'function') {
          try { await response.body.cancel(); } catch {}
        }
        const waitMs = Math.max(10, Math.round(Math.min(1500, 75 * Math.pow(2, attempt)) * (0.75 + Math.random() * 0.5)));
        if (deadlineAt - Date.now() > waitMs) {
          await new Promise(resolve => setTimeout(resolve, waitMs));
          continue;
        }
      }
      return response;
    } catch (error) {
      if (error?.nonRetryable) {
        throw error;
      }
      if (error?.name === 'AbortError') {
        throw new Error(`Request timed out after ${timeoutMs}ms`);
      }
      if (attempt < maxRetries) {
        const waitMs = Math.max(10, Math.round(Math.min(1500, 75 * Math.pow(2, attempt)) * (0.75 + Math.random() * 0.5)));
        if (deadlineAt - Date.now() > waitMs) {
          await new Promise(resolve => setTimeout(resolve, waitMs));
          continue;
        }
      }
      throw error;
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  }
  throw new Error('S3 request failed');
}

async function readBoundedBytes(response, maxBytes) {
  const contentLength = Number(response.headers?.get?.('content-length') || 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    if (response?.body && typeof response.body.cancel === 'function') {
      try { await response.body.cancel(); } catch {}
    }
    throw new Error(`Response exceeds ${maxBytes} byte limit`);
  }
  if (response?.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        if (totalBytes + chunk.byteLength > maxBytes) {
          throw new Error(`Response exceeds ${maxBytes} byte limit`);
        }
        chunks.push(chunk);
        totalBytes += chunk.byteLength;
      }
    } finally {
      try { await reader.cancel(); } catch {}
    }
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  }
  if (typeof response.arrayBuffer === 'function') {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw new Error(`Response exceeds ${maxBytes} byte limit`);
    }
    return bytes;
  }
  const text = await response.text();
  const encoded = new TextEncoder().encode(text || '');
  if (encoded.byteLength > maxBytes) {
    throw new Error(`Response exceeds ${maxBytes} byte limit`);
  }
  return encoded;
}

function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

async function readBoundedText(response, maxBytes) {
  const contentLength = Number(response.headers?.get?.('content-length') || 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    if (response?.body && typeof response.body.cancel === 'function') {
      try { await response.body.cancel(); } catch {}
    }
    throw new Error(`Response exceeds ${maxBytes} byte limit`);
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
        if (totalBytes + value.byteLength > maxBytes) {
          throw new Error(`Response exceeds ${maxBytes} byte limit`);
        }
        out += decoder ? decoder.decode(value, { stream: true }) : String.fromCharCode(...value);
        totalBytes += value.byteLength;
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
  if (typeof text === 'string' && text.length > maxBytes) {
    throw new Error(`Response exceeds ${maxBytes} byte limit`);
  }
  return text || '';
}

async function ensureOk(response) {
  if (response.ok) return;
  const text = await readBoundedText(response, 65536).catch(() => '');
  const json = tryParseJson(text);
  throw new Error(json?.message || json?.error?.message || text || `Request failed with status ${response.status}`);
}

function serializeBody(value) {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  return JSON.stringify(value);
}

function asHeaders(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  const headers = Object.create(null);
  for (const [key, item] of Object.entries(value)) {
    if (item == null) continue;
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key) || /[\r\n\0]/.test(String(item))) {
      throw new Error(`Invalid header '${key}'`);
    }
    headers[key] = String(item);
  }
  return headers;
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
  const text = value == null ? '' : String(value).trim();
  if (!text) throw new Error(`${key} is required`);
  return text;
}

function readTimeout(value) {
  const timeout = Number(value);
  if (!Number.isFinite(timeout) || timeout <= 0) return 30000;
  return Math.min(timeout, 120000);
}

function buildError(error, code, type) {
  const safeMessage = String(error?.message || 'Unknown error').replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, '[redacted-url]');
  return {
    success: false,
    error: {
      message: safeMessage,
      code,
      type
    },
    metadata: {
      package: PACKAGE_NAME,
      timestamp: new Date().toISOString(),
      version: PACKAGE_VERSION
    }
  };
}
