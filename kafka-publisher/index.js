/**
 * @maitask/kafka-publisher
 * Publish messages to Kafka using REST proxy endpoints
 *
 * @version 0.1.1
 * @license MIT
 */

const PACKAGE_NAME = '@maitask/kafka-publisher';
const PACKAGE_VERSION = '0.1.1';
const KAFKA_CONTENT_TYPE = 'application/vnd.kafka.json.v2+json';
const MAX_PROVIDER_NORMALIZATION_PASSES = 4;
const MAX_PROVIDER_MESSAGE_LENGTH = 1000;
const MAX_JSON_DEPTH = 64;
const MAX_REQUEST_BODY_BYTES = 10 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_ERROR_RESPONSE_BYTES = 256 * 1024;
const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection']);
const CONTROLLED_KAFKA_ERRORS = new WeakSet();

async function execute(input, options = {}, context = {}) {
  try {
    const payload = snapshotContainer(input, 'input');
    const settings = snapshotContainer(options, 'options');
    const allowPrivateHosts = readOptionalBoolean(settings, 'allowPrivateHosts', false);
    const proxyUrl = readProxyUrl(readPreferredValue(payload, settings, 'proxyUrl'), allowPrivateHosts);
    const topic = readRequiredString(payload.topic, 'topic');
    const timeout = readPreferredValue(payload, settings, 'timeoutMs');
    const timeoutMs = readTimeout(timeout.value, timeout.present);
    const messageData = Object.hasOwn(payload, 'messages')
      ? snapshotJson(payload.messages, 'messages')
      : undefined;
    const keyData = Object.hasOwn(payload, 'key')
      ? snapshotJson(payload.key, 'key')
      : undefined;
    const headerData = Object.hasOwn(payload, 'headers')
      ? snapshotJson(payload.headers, 'headers')
      : undefined;

    const messages = Array.isArray(messageData) ? messageData : [messageData];
    const filtered = messages.filter(item => item != null);
    if (filtered.length === 0) {
      throw kafkaError('messages must contain at least one entry');
    }

    const records = filtered.map(item => ({
      key: keyData == null ? null : String(keyData),
      value: typeof item === 'string' ? item : JSON.stringify(item)
    }));

    const requestHeaders = asHeaders(headerData);
    const sensitiveValues = collectSensitiveValues(proxyUrl, requestHeaders);
    const response = await fetchJson(joinUrl(proxyUrl, `/topics/${encodeURIComponent(topic)}`), {
      method: 'POST',
      headers: {
        ...requestHeaders,
        'Content-Type': KAFKA_CONTENT_TYPE
      },
      body: { records },
      timeoutMs,
      sensitiveValues
    });
    const offsets = normalizeOffsets(response);

    return {
      success: true,
      data: {
        topic,
        count: records.length,
        offsets
      },
      metadata: {
        package: PACKAGE_NAME,
        proxyUrl: maskProxyUrl(proxyUrl),
        timestamp: new Date().toISOString(),
        version: PACKAGE_VERSION
      }
    };
  } catch (error) {
    return buildError(error, 'KAFKA_PUBLISHER_ERROR', 'KafkaPublisherError');
  }
}

if (typeof module !== 'undefined') {
  module.exports = { execute };
}
execute;

async function fetchJson(url, { method, headers, body, timeoutMs, sensitiveValues }) {
  const serializedBody = JSON.stringify(body);
  if (utf8ByteLength(serializedBody) > MAX_REQUEST_BODY_BYTES) {
    throw kafkaError('Kafka request payload exceeded maximum size limit');
  }

  const runtimeOp = hasRuntimeHttpOp();
  const controller = runtimeOp ? null : new AbortController();
  let timedOut = false;
  const timer = runtimeOp
    ? null
    : setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);

  try {
    const response = await postKafkaJson(url, {
      method,
      headers,
      serializedBody,
      timeoutMs,
      signal: controller ? controller.signal : undefined
    });

    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      await cancelBodyQuietly(response);
      throw kafkaError('Kafka REST Proxy redirect is not allowed');
    }

    const limit = response.ok ? MAX_RESPONSE_BYTES : MAX_ERROR_RESPONSE_BYTES;
    const text = await readBoundedKafkaText(response, limit, response.ok);
    const data = tryParseJson(text);

    if (!response.ok) {
      throw kafkaError(
        sanitizeProviderText(readHttpErrorMessage(data, response.status), sensitiveValues)
      );
    }

    return data == null ? {} : data;
  } catch (error) {
    if (timedOut) {
      throw kafkaError(`Request timed out after ${timeoutMs}ms`);
    }
    if (isKafkaError(error)) throw error;
    throw kafkaError('Kafka request failed');
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

async function readBoundedKafkaText(response, maxBytes, throwOnLimit = true) {
  if (throwOnLimit) {
    const contentLength = Number(response.headers?.get?.('content-length') || 0);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await cancelBodyQuietly(response);
      throw kafkaError('Kafka REST Proxy response exceeded maximum size limit');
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
            throw kafkaError('Kafka REST Proxy response exceeded maximum size limit');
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
      throw kafkaError('Kafka REST Proxy response exceeded maximum size limit');
    }
    return text.slice(0, maxBytes);
  }
  return text || '';
}

async function postKafkaJson(url, { method, headers, serializedBody, timeoutMs, signal }) {
  if (hasRuntimeHttpOp()) {
    let raw;
    try {
      raw = await globalThis.Deno.core.ops.op_http_request(String(url), {
        method,
        headers,
        body: serializedBody,
        redirect: 'manual',
        timeoutMs,
        maxResponseBytes: MAX_RESPONSE_BYTES
      });
    } catch (error) {
      if (isRuntimeTimeoutError(error)) {
        throw kafkaError(`Request timed out after ${timeoutMs}ms`);
      }
      throw kafkaError('Kafka request failed');
    }
    const status = Number(raw?.status) || 0;
    if (status >= 300 && status < 400) {
      throw kafkaError('Kafka REST Proxy redirect is not allowed');
    }
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => decodeRuntimeBodyUtf8(raw)
    };
  }
  return fetch(url, {
    method,
    headers,
    body: serializedBody,
    signal,
    redirect: 'manual'
  });
}

function hasRuntimeHttpOp() {
  return typeof globalThis.Deno?.core?.ops?.op_http_request === 'function';
}

async function cancelBodyQuietly(response) {
  if (response?.body && typeof response.body.cancel === 'function') {
    try { await response.body.cancel(); } catch {}
  }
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

function base64CharValue(code) {
  if (code >= 65 && code <= 90) return code - 65;
  if (code >= 97 && code <= 122) return code - 71;
  if (code >= 48 && code <= 57) return code + 4;
  if (code === 43) return 62;
  if (code === 47) return 63;
  return -1;
}

function isCanonicalBase64(value) {
  if (typeof value !== 'string') return false;
  const len = value.length;
  if (len === 0) return true;
  if ((len & 3) !== 0) return false;
  let pad = 0;
  if (value.charCodeAt(len - 1) === 61) {
    pad = 1;
    if (value.charCodeAt(len - 2) === 61) pad = 2;
  }
  const dataEnd = len - pad;
  for (let i = 0; i < dataEnd; i += 1) {
    if (base64CharValue(value.charCodeAt(i)) < 0) return false;
  }
  if (pad === 1) {
    if ((base64CharValue(value.charCodeAt(len - 2)) & 0x03) !== 0) return false;
  } else if (pad === 2) {
    if ((base64CharValue(value.charCodeAt(len - 3)) & 0x0f) !== 0) return false;
  }
  return true;
}

function decodeRuntimeBodyUtf8(raw) {
  if (typeof raw?.body === 'string') return raw.body;
  if (typeof raw?.bodyBase64 !== 'string' || !raw.bodyBase64) return '';
  if (!isCanonicalBase64(raw.bodyBase64)) {
    throw kafkaError('Kafka REST proxy returned invalid response encoding');
  }
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(raw.bodyBase64, 'base64').toString('utf8');
  }
  const binary = atob(raw.bodyBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function isRuntimeTimeoutError(error) {
  return typeof error?.message === 'string' && /timed out|timeout/i.test(error.message);
}

function joinUrl(base, suffix) {
  return `${base.replace(/\/+$/, '')}${suffix}`;
}

function asHeaders(value) {
  if (value === undefined) {
    return {};
  }
  if (!isPlainObject(value)) {
    throw kafkaError('headers must be a plain object');
  }
  const headers = Object.create(null);
  const seenLower = new Set();
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') throw kafkaError('headers must not contain symbol properties');
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key)) {
      throw kafkaError(`header name ${key} is invalid`);
    }
    const lower = key.toLowerCase();
    if (lower === 'content-type') {
      throw kafkaError('Content-Type is reserved by the Kafka REST proxy protocol');
    }
    if (FORBIDDEN_HEADERS.has(lower)) {
      throw kafkaError(`header name ${key} is not permitted`);
    }
    if (seenLower.has(lower)) {
      throw kafkaError(`header name ${key} is duplicated`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!isDataDescriptor(descriptor)) {
      throw kafkaError(`headers.${key} must be an own data property`);
    }
    const item = descriptor.value;
    if (item == null) continue;
    const strValue = String(item);
    if (/[\r\n\0]/.test(strValue)) {
      throw kafkaError(`headers.${key} must not contain control characters`);
    }
    seenLower.add(lower);
    headers[key] = strValue;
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

function snapshotContainer(value, field) {
  if (!isPlainObject(value)) {
    throw kafkaError(`${field} must be a plain object`);
  }

  const snapshot = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') {
      throw kafkaError(`${field} must not contain symbol properties`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!isDataDescriptor(descriptor)) {
      throw kafkaError(`${field}.${key} must be an own data property`);
    }
    Object.defineProperty(snapshot, key, {
      value: descriptor.value,
      enumerable: descriptor.enumerable,
      configurable: true,
      writable: true
    });
  }
  return snapshot;
}

function snapshotJson(value, field, active = new WeakSet(), depth = 0) {
  if (depth > MAX_JSON_DEPTH) {
    throw kafkaError(`${field} exceeds maximum nesting depth of ${MAX_JSON_DEPTH}`);
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw kafkaError(`${field} must contain finite JSON numbers`);
    return value;
  }
  if (typeof value !== 'object') {
    throw kafkaError(`${field} must contain only JSON values`);
  }
  if (active.has(value)) throw kafkaError(`${field} must not contain cycles`);

  active.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) {
        throw kafkaError(`${field} arrays must use the standard Array prototype`);
      }
      return snapshotJsonArray(value, field, active, depth + 1);
    }
    if (!isPlainObject(value)) {
      throw kafkaError(`${field} must contain only plain JSON objects`);
    }
    return snapshotJsonObject(value, field, active, depth + 1);
  } finally {
    active.delete(value);
  }
}

function snapshotJsonArray(value, field, active, depth) {
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length');
  if (!isDataDescriptor(lengthDescriptor) || !Number.isSafeInteger(lengthDescriptor.value)) {
    throw kafkaError(`${field} arrays must expose a valid own length data property`);
  }
  const length = lengthDescriptor.value;
  const allowedKeys = new Set(['length']);
  for (let index = 0; index < length; index += 1) {
    allowedKeys.add(String(index));
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowedKeys.has(key)) {
      throw kafkaError(`${field} must not contain array symbols or extra properties`);
    }
  }

  const snapshot = new Array(length);
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!isDataDescriptor(descriptor)) {
      throw kafkaError(`${field}[${index}] must be an own data property`);
    }
    snapshot[index] = snapshotJson(descriptor.value, `${field}[${index}]`, active, depth);
  }
  return snapshot;
}

function snapshotJsonObject(value, field, active, depth) {
  const snapshot = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') {
      throw kafkaError(`${field} must not contain symbol properties`);
    }
    if (key === 'toJSON') {
      throw kafkaError(`${field}.toJSON is not supported`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!isDataDescriptor(descriptor)) {
      throw kafkaError(`${field}.${key} must be an own data property`);
    }
    Object.defineProperty(snapshot, key, {
      value: snapshotJson(descriptor.value, `${field}.${key}`, active, depth),
      enumerable: descriptor.enumerable,
      configurable: true,
      writable: true
    });
  }
  return snapshot;
}

function readOptionalBoolean(container, key, fallback) {
  if (!Object.hasOwn(container, key) || container[key] === undefined) {
    return fallback;
  }
  if (typeof container[key] !== 'boolean') {
    throw kafkaError(`${key} must be a boolean`);
  }
  return container[key];
}

function readPreferredValue(input, options, key) {
  if (Object.hasOwn(input, key)) {
    return { present: true, value: input[key] };
  }
  if (options != null && Object.hasOwn(options, key)) {
    return { present: true, value: options[key] };
  }
  return { present: false, value: undefined };
}

function readProxyUrl(selection, allowPrivateHosts = false) {
  if (!selection.present || typeof selection.value !== 'string' || !selection.value.trim()) {
    throw kafkaError('proxyUrl is required and must be a non-empty absolute HTTP or HTTPS URL');
  }
  let parsed;
  try {
    parsed = new URL(selection.value.trim());
  } catch {
    throw kafkaError('proxyUrl must be an absolute HTTP or HTTPS URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw kafkaError('proxyUrl must use HTTP or HTTPS');
  }
  if (parsed.username || parsed.password) {
    throw kafkaError('proxyUrl must not include credentials');
  }
  if (parsed.search || parsed.hash) {
    throw kafkaError('proxyUrl must not include a query or fragment');
  }
  if (!allowPrivateHosts && isBlockedKafkaHost(parsed.hostname)) {
    throw kafkaError('proxyUrl host is not permitted');
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${normalizedPath}`;
}

function isBlockedKafkaHost(hostname) {
  const raw = String(hostname || '').trim().toLowerCase();
  if (raw === 'localhost' || raw === '127.0.0.1' || raw === '[::1]' || raw === '::1') {
    return false;
  }
  return isPrivateOrLocalHost(raw);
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

function readRequiredString(value, key) {
  if (typeof value !== 'string' || !value.trim()) {
    throw kafkaError(`${key} is required and must be a non-empty string`);
  }
  return value.trim();
}

function readTimeout(value, present) {
  if (!present) return 30000;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw kafkaError('timeoutMs must be a finite positive number');
  }
  return Math.min(value, 120000);
}

function normalizeOffsets(response) {
  if (!isPlainObject(response)) throw malformedResponseError();
  assertOwnDataProperties(response);

  const offsetsDescriptor = Object.getOwnPropertyDescriptor(response, 'offsets');
  if (!isDataDescriptor(offsetsDescriptor) || !Array.isArray(offsetsDescriptor.value)) {
    throw malformedResponseError();
  }

  return readOffsetEntries(offsetsDescriptor.value).map(normalizeOffset);
}

function readOffsetEntries(offsets) {
  if (Object.getPrototypeOf(offsets) !== Array.prototype) throw malformedResponseError();

  const descriptors = new Map();
  let length;
  for (const key of Reflect.ownKeys(offsets)) {
    if (typeof key !== 'string') throw malformedResponseError();
    const descriptor = Object.getOwnPropertyDescriptor(offsets, key);
    if (!isDataDescriptor(descriptor)) throw malformedResponseError();
    if (key === 'length') {
      length = descriptor.value;
    } else {
      descriptors.set(key, descriptor);
    }
  }
  if (!Number.isSafeInteger(length) || length < 0) throw malformedResponseError();
  for (const key of descriptors.keys()) {
    if (!isArrayIndex(key, length)) throw malformedResponseError();
  }

  const entries = new Array(length);
  for (let index = 0; index < length; index += 1) {
    const descriptor = descriptors.get(String(index));
    if (!descriptor) throw malformedResponseError();
    entries[index] = descriptor.value;
  }
  return entries;
}

function isArrayIndex(key, length) {
  const index = Number(key);
  return Number.isInteger(index) && index >= 0 && index < length && String(index) === key;
}

function normalizeOffset(entry) {
  if (!isPlainObject(entry)) throw malformedResponseError();
  assertOwnDataProperties(entry);

  const partition = readDataProperty(entry, 'partition');
  if (!partition.present || !isNonNegativeSafeInteger(partition.value)) {
    throw malformedResponseError();
  }

  const offset = readDataProperty(entry, 'offset');
  if (offset.present && !isNonNegativeSafeInteger(offset.value)) {
    throw malformedResponseError();
  }

  const errorCode = readDataProperty(entry, 'error_code');
  const error = readDataProperty(entry, 'error');
  if (errorCode.present !== error.present) throw malformedResponseError();
  if (errorCode.present && (!Number.isInteger(errorCode.value) || typeof error.value !== 'string')) {
    throw malformedResponseError();
  }
  if (!offset.present && !errorCode.present) throw malformedResponseError();

  const normalized = { partition: partition.value };
  if (offset.present) normalized.offset = offset.value;
  if (errorCode.present) {
    normalized.errorCode = errorCode.value;
    normalized.error = error.value;
  }
  return normalized;
}

function assertOwnDataProperties(object) {
  for (const key of Reflect.ownKeys(object)) {
    if (typeof key !== 'string') throw malformedResponseError();
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    if (!isDataDescriptor(descriptor)) throw malformedResponseError();
  }
}

function readDataProperty(object, key) {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  if (descriptor === undefined) return { present: false, value: undefined };
  if (!isDataDescriptor(descriptor)) throw malformedResponseError();
  return { present: true, value: descriptor.value };
}

function isDataDescriptor(descriptor) {
  return descriptor !== undefined && Object.hasOwn(descriptor, 'value');
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isNonNegativeSafeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function malformedResponseError() {
  return kafkaError('Kafka REST proxy returned a malformed response');
}

function readHttpErrorMessage(data, status) {
  const fallback = `Request failed with status ${status}`;
  if (!isPlainObject(data) || !hasOnlyOwnDataProperties(data)) return fallback;

  const message = Object.getOwnPropertyDescriptor(data, 'message');
  if (message !== undefined) {
    return isDataDescriptor(message) && typeof message.value === 'string'
      ? message.value
      : fallback;
  }

  const error = Object.getOwnPropertyDescriptor(data, 'error');
  if (!isDataDescriptor(error) || !isPlainObject(error.value)) return fallback;
  if (!hasOnlyOwnDataProperties(error.value)) return fallback;
  const nestedMessage = Object.getOwnPropertyDescriptor(error.value, 'message');
  return isDataDescriptor(nestedMessage) && typeof nestedMessage.value === 'string'
    ? nestedMessage.value
    : fallback;
}

function hasOnlyOwnDataProperties(value) {
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') return false;
    if (!isDataDescriptor(Object.getOwnPropertyDescriptor(value, key))) return false;
  }
  return true;
}

function maskProxyUrl(proxyUrl) {
  try {
    return new URL(proxyUrl).origin;
  } catch {
    return null;
  }
}

function collectSensitiveValues(proxyUrl, headers) {
  const values = new Set();
  try {
    const parsed = new URL(proxyUrl);
    values.add(normalizeProviderEncoding(proxyUrl));
    if (parsed.pathname !== '/') {
      values.add(normalizeProviderEncoding(parsed.pathname));
    }
    for (const part of parsed.pathname.split('/').filter(Boolean)) {
      values.add(normalizeProviderEncoding(part));
    }
  } catch {
    // proxyUrl has already been validated; keep this helper fail-closed.
  }
  for (const value of Object.values(headers)) {
    if (typeof value !== 'string' || !value) continue;
    values.add(normalizeProviderEncoding(value));
    for (const part of value.split(/\s+/)) {
      if (part.length >= 4) values.add(normalizeProviderEncoding(part));
    }
  }
  return [...values].filter(Boolean).sort((a, b) => b.length - a.length);
}

function sanitizeProviderText(value, sensitiveValues) {
  if (typeof value !== 'string') return 'Kafka request failed';
  let sanitized = normalizeProviderEncoding(value);
  for (const secret of sensitiveValues) {
    sanitized = sanitized.replace(new RegExp(escapeRegExp(secret), 'gi'), '[redacted]');
  }
  sanitized = sanitized.replace(
    /[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi,
    '[redacted-url]'
  );
  return sanitized.replace(/\s+/g, ' ').trim().slice(0, MAX_PROVIDER_MESSAGE_LENGTH) || 'Kafka request failed';
}

function normalizeProviderEncoding(value) {
  let normalized = value;
  for (let pass = 0; pass < MAX_PROVIDER_NORMALIZATION_PASSES; pass += 1) {
    const next = decodePercentRuns(normalized.replace(/\\\//g, '/'));
    if (next === normalized) break;
    normalized = next;
  }
  return normalized;
}

function decodePercentRuns(value) {
  return value.replace(/(?:%[0-9a-f]{2})+/gi, run => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run.replace(/%([0-9a-f]{2})/gi, (encodedByte, hex) => {
        const byte = Number.parseInt(hex, 16);
        return byte <= 0x7f ? String.fromCharCode(byte) : encodedByte;
      });
    }
  });
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function kafkaError(message) {
  const error = new Error(message);
  CONTROLLED_KAFKA_ERRORS.add(error);
  return error;
}

function isKafkaError(error) {
  return (
    error !== null &&
    (typeof error === 'object' || typeof error === 'function') &&
    CONTROLLED_KAFKA_ERRORS.has(error)
  );
}

function buildError(error, code, type) {
  const message = isKafkaError(error) ? error.message : 'Kafka request failed';
  return {
    success: false,
    error: {
      message,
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
