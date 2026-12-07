/**
 * @maitask/audio-processor
 * Speech-to-text, translation, audio analysis, and speech synthesis.
 *
 * @version 0.1.2
 * @license MIT
 */

const PACKAGE_VERSION = '0.1.2';
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_TEXT_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_ERROR_BYTES = 16 * 1024;
const MAX_ERROR_MESSAGE_LENGTH = 2000;
const RETRYABLE_GET_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

/**
 * @param {Object} input
 * @param {string} [input.audioUrl]
 * @param {string} [input.audioData]
 * @param {string} [input.task] transcribe | translate | analyze | summarize | generate
 * @param {string} [input.prompt]
 * @param {string} [input.text]
 * @param {string} [input.language]
 * @param {string} [input.provider] whisper | gemini | openai
 * @param {string} [input.model]
 * @param {Object} options
 * @param {string} options.apiKey
 * @param {Object} context
 * @returns {Object}
 */
async function execute(input = {}, options = {}, context = {}) {
  let activeApiKey = '';
  try {
    const safeInput = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const safeOptions = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
    const safeContext = context && typeof context === 'object' && !Array.isArray(context) ? context : {};
    const task = safeInput.task || safeOptions.task || 'transcribe';
    const provider =
      safeOptions.provider || safeInput.provider || (task === 'generate' ? 'openai' : 'whisper');
    const apiKey = resolveProviderApiKey(provider, safeOptions, safeContext);
    activeApiKey = apiKey;

    let result;
    if (task === 'generate') {
      if (provider !== 'openai') {
        throw new Error(`Unsupported provider: ${provider} with task: ${task}`);
      }
      result = await generateAudioWithOpenAI(safeInput, safeOptions, apiKey);
    } else if (!safeInput.audioUrl && !safeInput.audioData) {
      throw new Error('Either audioUrl or audioData is required');
    } else if (
      provider === 'whisper' ||
      (provider === 'openai' && (task === 'transcribe' || task === 'translate'))
    ) {
      result = await processWithWhisper(safeInput, safeOptions, apiKey);
    } else if (provider === 'gemini') {
      result = await processWithGemini(safeInput, safeOptions, apiKey);
    } else {
      throw new Error(`Unsupported provider: ${provider} with task: ${task}`);
    }

    return {
      success: true,
      data: result,
      metadata: {
        package: '@maitask/audio-processor',
        provider,
        task,
        timestamp: new Date().toISOString(),
        version: PACKAGE_VERSION
      }
    };
  } catch (error) {
    const safeMsg = sanitizeErrorMessage(error?.message || 'Audio processing failed', activeApiKey);
    return {
      success: false,
      error: {
        message: safeMsg,
        code: 'AUDIO_PROCESSOR_ERROR',
        type: error?.constructor?.name || 'Error'
      },
      metadata: {
        package: '@maitask/audio-processor',
        timestamp: new Date().toISOString(),
        version: PACKAGE_VERSION
      }
    };
  }
}

function resolveProviderApiKey(provider, options = {}, context = {}) {
  const secrets = (context && typeof context === 'object' && context.secrets) || {};
  const fromSecrets = provider === 'gemini'
    ? secrets.GEMINI_API_KEY || secrets.GOOGLE_API_KEY
    : secrets.OPENAI_API_KEY;
  const apiKey = options.apiKey || options.api_key || fromSecrets;
  if (!apiKey || typeof apiKey !== 'string' || !apiKey.trim()) {
    throw new Error('API key is required via options.apiKey or context.secrets');
  }
  return apiKey.trim();
}

async function processWithWhisper(input, options, apiKey) {
  const model = String(input.model || options.model || 'whisper-1').trim() || 'whisper-1';
  const task = input.task || options.task || 'transcribe';
  const audio = await readAudioBytes(input, options);
  const fields = [['model', model]];

  const responseFormat = String(input.response_format || options.response_format || '').trim().toLowerCase();
  if (input.language) fields.push(['language', String(input.language)]);
  if (input.prompt) fields.push(['prompt', String(input.prompt)]);
  if (input.temperature !== undefined) {
    const temp = Number(input.temperature);
    if (!Number.isFinite(temp)) {
      throw new Error('temperature must be a finite number');
    }
    fields.push(['temperature', String(temp)]);
  }
  if (responseFormat) fields.push(['response_format', responseFormat]);
  if (input.timestamp_granularities) {
    fields.push(['timestamp_granularities', JSON.stringify(input.timestamp_granularities)]);
  }

  const encoded = encodeMultipart(fields, {
    name: 'file',
    filename: 'audio.mp3',
    contentType: input.mimeType || options.mimeType || audio.mimeType || 'audio/mpeg',
    bytes: audio.bytes
  });

  const endpoint =
    task === 'translate'
      ? 'https://api.openai.com/v1/audio/translations'
      : 'https://api.openai.com/v1/audio/transcriptions';

  const useRuntimeBase64 = usesMaitaskRuntimeFetch();
  const response = await performFetch(
    endpoint,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': `multipart/form-data; boundary=${encoded.boundary}`
      },
      ...(useRuntimeBase64 ? { bodyBase64: encoded.bodyBase64 } : { body: encoded.bytes })
    },
    { ...(options || {}), maxResponseBytes: MAX_TEXT_RESPONSE_BYTES }
  );

  if (!response.ok) {
    const errorText = await readBoundedErrorText(response, MAX_ERROR_BYTES);
    throw new Error(`Whisper API Error (${response.status}): ${errorText}`);
  }

  if (responseFormat === 'text' || responseFormat === 'srt' || responseFormat === 'vtt') {
    const rawText = await readBoundedText(response, MAX_TEXT_RESPONSE_BYTES, 'Whisper response exceeds byte limit');
    return {
      text: rawText,
      format: responseFormat,
      raw: rawText
    };
  }

  const whisperResult = await readBoundedJson(response, MAX_TEXT_RESPONSE_BYTES, 'Whisper response exceeds byte limit');
  return {
    text: whisperResult.text,
    language: whisperResult.language,
    duration: whisperResult.duration,
    segments: whisperResult.segments,
    words: whisperResult.words,
    raw: whisperResult
  };
}

async function processWithGemini(input, options, apiKey) {
  const model = String(input.model || options.model || 'gemini-2.5-pro').trim() || 'gemini-2.5-pro';
  const task = input.task || options.task || 'analyze';

  let prompt;
  if (input.prompt) {
    prompt = String(input.prompt);
  } else {
    switch (task) {
      case 'transcribe':
        prompt = 'Transcribe this audio exactly as spoken, including all words and punctuation.';
        break;
      case 'analyze':
        prompt =
          'Analyze this audio. Describe what you hear, including speech content, tone, emotions, background sounds, and any other notable audio characteristics.';
        break;
      case 'summarize':
        prompt = 'Summarize the main points and key information from this audio.';
        break;
      default:
        prompt = 'Describe what you hear in this audio.';
    }
  }

  let audioBase64;
  let detectedMimeType = '';
  if (input.audioData) {
    const parsed = parseAudioDataBase64(input.audioData);
    audioBase64 = parsed.base64;
    detectedMimeType = parsed.mimeType;
  } else if (input.audioUrl) {
    const audio = await readAudioBytes(input, options);
    audioBase64 = bytesToBase64(audio.bytes);
    detectedMimeType = audio.mimeType;
  } else {
    throw new Error('Either audioUrl or audioData is required');
  }

  const requestBody = {
    contents: [
      {
        parts: [
          { text: prompt },
          {
            inlineData: {
              mimeType: input.mimeType || options.mimeType || detectedMimeType || 'audio/mpeg',
              data: audioBase64
            }
          }
        ]
      }
    ]
  };

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const response = await performFetch(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(requestBody)
    },
    { ...(options || {}), maxResponseBytes: MAX_TEXT_RESPONSE_BYTES }
  );

  if (!response.ok) {
    const errorText = await readBoundedErrorText(response, MAX_ERROR_BYTES);
    throw new Error(`Gemini API Error (${response.status}): ${errorText}`);
  }

  const geminiResult = await readBoundedJson(response, MAX_TEXT_RESPONSE_BYTES, 'Gemini response exceeds byte limit');
  const analysisText = geminiResult.candidates?.[0]?.content?.parts?.[0]?.text || '';
  return {
    analysis: analysisText,
    raw: geminiResult
  };
}

async function generateAudioWithOpenAI(input, options, apiKey) {
  const model = String(input.model || options.model || 'tts-1-hd').trim() || 'tts-1-hd';
  const voice = String(input.voice || options.voice || 'alloy').trim() || 'alloy';
  const text = input.text || input.prompt;

  if (!text || typeof text !== 'string' || !text.trim()) {
    throw new Error('Text is required for audio generation');
  }

  const rawSpeed = input.speed ?? options.speed;
  let speed = 1.0;
  if (rawSpeed !== undefined && rawSpeed !== null && rawSpeed !== '') {
    const parsedSpeed = Number(rawSpeed);
    if (!Number.isFinite(parsedSpeed) || parsedSpeed < 0.25 || parsedSpeed > 4.0) {
      throw new Error('speed must be a finite number between 0.25 and 4.0');
    }
    speed = parsedSpeed;
  }

  const requestBody = {
    model,
    input: text,
    voice,
    response_format: String(input.response_format || options.response_format || 'mp3').trim() || 'mp3',
    speed
  };

  if (model === 'gpt-4o-mini-tts' && (input.instruction || options.instruction)) {
    requestBody.instruction = String(input.instruction || options.instruction);
  }

  const response = await performFetch(
    'https://api.openai.com/v1/audio/speech',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(requestBody)
    },
    { ...(options || {}), maxResponseBytes: MAX_AUDIO_BYTES }
  );

  if (!response.ok) {
    const errorText = await readBoundedErrorText(response, MAX_ERROR_BYTES);
    throw new Error(`OpenAI TTS API Error (${response.status}): ${errorText}`);
  }

  const audioBytes = await readBoundedAudioBytes(response, MAX_AUDIO_BYTES);
  return {
    audioData: bytesToBase64(audioBytes),
    format: requestBody.response_format,
    model,
    voice
  };
}

async function readAudioBytes(input, options = {}) {
  if (input.audioUrl) {
    let parsed;
    try {
      parsed = new URL(String(input.audioUrl).trim());
    } catch {
      throw new Error('audioUrl must be a valid HTTP or HTTPS URL');
    }
    const allowInsecureHttp = options?.allowInsecureHttp === true;
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && allowInsecureHttp)) {
      throw new Error('audioUrl must use https unless options.allowInsecureHttp is enabled');
    }
    if (parsed.username || parsed.password) {
      throw new Error('audioUrl must not embed credentials');
    }
    if (options?.allowPrivateHosts !== true && isPrivateOrLocalHost(parsed.hostname)) {
      throw new Error('audioUrl host is not permitted');
    }
    const audioResponse = await performIdempotentGet(
      parsed.toString(),
      { ...(options || {}), maxResponseBytes: MAX_AUDIO_BYTES },
      'audioUrl redirects are not allowed'
    );
    if (!audioResponse.ok) {
      await cancelBodyQuietly(audioResponse);
      throw new Error(`Failed to fetch audio (${audioResponse.status})`);
    }
    const contentType = String(audioResponse.headers?.get?.('content-type') || '').split(';')[0].trim();
    const bytes = await readBoundedAudioBytes(audioResponse, MAX_AUDIO_BYTES);
    return { bytes, mimeType: contentType };
  }

  if (input.audioData) {
    const parsed = parseAudioDataBase64(input.audioData);
    return { bytes: base64ToBytes(parsed.base64), mimeType: parsed.mimeType };
  }

  throw new Error('Either audioUrl or audioData is required');
}

function parseAudioDataBase64(rawValue) {
  if (typeof rawValue !== 'string' || !rawValue.trim()) {
    throw new Error('audioData must be a non-empty Base64 string');
  }
  let trimmed = rawValue.trim();
  let mimeType = '';
  const dataUriMatch = trimmed.match(/^data:([^;,\s]+);base64,/i);
  if (dataUriMatch) {
    mimeType = dataUriMatch[1].trim();
    trimmed = trimmed.slice(dataUriMatch[0].length);
  }
  const clean = trimmed.replace(/\s+/g, '');
  if (!clean || !isCanonicalBase64(clean)) {
    throw new Error('audioData must be valid canonical Base64');
  }
  const estimatedBytes = estimateDecodedBase64Bytes(clean);
  if (estimatedBytes > MAX_AUDIO_BYTES) {
    throw new Error('Audio payload exceeds 25MB limit');
  }
  return { base64: clean, mimeType };
}

async function readBoundedAudioBytes(response, maxBytes) {
  const contentLength = Number(response.headers?.get?.('content-length') || 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await cancelBodyQuietly(response);
    throw new Error('Audio payload exceeds 25MB limit');
  }
  if (response?.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        const part = toUint8Array(value);
        if (total + part.byteLength > maxBytes) {
          throw new Error('Audio payload exceeds 25MB limit');
        }
        chunks.push(part);
        total += part.byteLength;
      }
    } finally {
      try { await reader.cancel(); } catch {}
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const part of chunks) {
      merged.set(part, offset);
      offset += part.byteLength;
    }
    return merged;
  }
  if (typeof response?.arrayBuffer === 'function') {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw new Error('Audio payload exceeds 25MB limit');
    }
    return bytes;
  }
  throw new Error('Audio response body is unavailable');
}

async function readBoundedJson(response, maxBytes, limitMessage) {
  if (!response?.body?.getReader && typeof response?.text !== 'function' && typeof response?.json === 'function') {
    const parsed = await response.json();
    return parsed && typeof parsed === 'object' ? parsed : {};
  }
  const rawJson = await readBoundedText(response, maxBytes, limitMessage);
  if (!rawJson) return {};
  try {
    return JSON.parse(rawJson);
  } catch {
    throw new Error('Upstream audio API returned invalid JSON');
  }
}

async function readBoundedText(response, maxBytes, limitMessage) {
  const contentLength = Number(response.headers?.get?.('content-length') || 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await cancelBodyQuietly(response);
    throw new Error(limitMessage);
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
          throw new Error(limitMessage);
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
    throw new Error(limitMessage);
  }
  return text || '';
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

function resolveTimeoutMs(options = {}) {
  const n = Number(options?.timeoutMs);
  if (!Number.isFinite(n) || n <= 0) return 30000;
  return Math.min(Math.max(Math.trunc(n), 1000), 120000);
}

function resolveGetRetries(options = {}) {
  const n = Number(options?.retries);
  if (!Number.isFinite(n)) return 1;
  return Math.min(Math.max(Math.trunc(n), 0), 3);
}

async function performIdempotentGet(url, options = {}, redirectErrorMessage = 'audioUrl redirects are not allowed') {
  const timeoutMs = resolveTimeoutMs(options);
  const maxRetries = resolveGetRetries(options);
  const deadlineAt = Date.now() + timeoutMs;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const remainingMs = attempt === 0 ? timeoutMs : Math.max(1000, deadlineAt - Date.now());
    try {
      const response = await performFetch(
        url,
        { method: 'GET' },
        { ...(options || {}), timeoutMs: remainingMs },
        redirectErrorMessage
      );
      if (!response.ok && attempt < maxRetries && RETRYABLE_GET_STATUSES.has(response.status)) {
        await cancelBodyQuietly(response);
        const waitMs = computeJitteredBackoff(attempt);
        if (deadlineAt - Date.now() > waitMs + 50) {
          await sleep(waitMs);
          continue;
        }
      }
      return response;
    } catch (error) {
      if (error?.nonRetryable || attempt >= maxRetries) {
        throw error;
      }
      const waitMs = computeJitteredBackoff(attempt);
      if (deadlineAt - Date.now() <= waitMs + 50) {
        throw error;
      }
      await sleep(waitMs);
    }
  }
  throw new Error('Failed to fetch audio');
}

function computeJitteredBackoff(attempt) {
  const base = Math.min(1500, 75 * Math.pow(2, attempt));
  return Math.max(10, Math.round(base * (0.75 + Math.random() * 0.5)));
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function performFetch(url, init = {}, options = {}, redirectErrorMessage = 'HTTP redirects are not allowed') {
  const timeoutMs = resolveTimeoutMs(options);
  const runtimeFetch = usesMaitaskRuntimeFetch();
  const controller = runtimeFetch ? null : new AbortController();
  const timer = runtimeFetch ? null : setTimeout(() => controller.abort(), timeoutMs);
  try {
    const fetchInit = {
      ...init,
      redirect: 'manual',
      timeoutMs
    };
    if (runtimeFetch) {
      fetchInit.maxResponseBytes = options?.maxResponseBytes || MAX_TEXT_RESPONSE_BYTES;
    } else {
      fetchInit.signal = controller.signal;
    }
    const response = await fetch(url, fetchInit);
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      await cancelBodyQuietly(response);
      const redirectErr = new Error(redirectErrorMessage);
      redirectErr.nonRetryable = true;
      throw redirectErr;
    }
    return response;
  } catch (error) {
    if (error?.name === 'AbortError') {
      const timeoutErr = new Error(`Request timed out after ${timeoutMs}ms`);
      timeoutErr.nonRetryable = true;
      throw timeoutErr;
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

async function readBoundedErrorText(response, maxBytes = MAX_ERROR_BYTES) {
  if (response?.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = typeof TextDecoder === 'function' ? new TextDecoder() : null;
    let out = '';
    let total = 0;
    try {
      while (total < maxBytes) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          const chunk = toUint8Array(value);
          const remaining = maxBytes - total;
          const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
          out += decoder ? decoder.decode(slice, { stream: true }) : bytesToLatin1(slice);
          total += slice.byteLength;
          if (total >= maxBytes) break;
        }
      }
    } finally {
      try {
        await reader.cancel();
      } catch {}
    }
    if (decoder) out += decoder.decode();
    return out;
  }
  if (typeof response?.text === 'function') {
    const text = await response.text();
    return typeof text === 'string' ? text.slice(0, maxBytes) : '';
  }
  return '';
}

function sanitizeErrorMessage(rawMessage, secret) {
  let msg = String(rawMessage || 'Audio processing failed');
  if (secret) {
    msg = msg.split(secret).join('[redacted]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) {
      msg = msg.split(encoded).join('[redacted]');
    }
  }
  msg = msg.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, '[redacted-url]');
  return msg.slice(0, MAX_ERROR_MESSAGE_LENGTH);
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
    if ((hextets[0] & 0xffc0) === 0xfe80) return true; // fe80::/10
    if ((hextets[0] & 0xfe00) === 0xfc00) return true; // fc00::/7
    // IPv4-mapped ::ffff:0:0/96
    if (hextets.slice(0, 5).every(part => part === 0) && hextets[5] === 0xffff) {
      return isPrivateOrLocalIpv4((hextets[6] >>> 8) & 0xff, hextets[6] & 0xff);
    }
    // IPv4-compatible ::/96
    if (hextets.slice(0, 6).every(part => part === 0)) {
      return isPrivateOrLocalIpv4((hextets[6] >>> 8) & 0xff, hextets[6] & 0xff);
    }
    // NAT64 well-known prefix 64:ff9b::/96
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
  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }
  const right = parsePart(halves[1]);
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array(missing).fill(0), ...right];
}

function sanitizeHeaderParam(value) {
  return String(value || '').replace(/[\r\n"\\]/g, '_');
}

function encodeMultipart(fields, file) {
  const boundary = `maitask-${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const chunks = [];
  const pushText = value => chunks.push(utf8Encode(value));

  for (const [name, value] of fields) {
    const safeName = sanitizeHeaderParam(name);
    pushText(
      `--${boundary}\r\nContent-Disposition: form-data; name="${safeName}"\r\n\r\n${value}\r\n`
    );
  }

  const safeField = sanitizeHeaderParam(file.name);
  const safeFilename = sanitizeHeaderParam(file.filename);
  const safeContentType = String(file.contentType || 'application/octet-stream').replace(/[\r\n]/g, '');
  pushText(
    `--${boundary}\r\nContent-Disposition: form-data; name="${safeField}"; filename="${safeFilename}"\r\nContent-Type: ${safeContentType}\r\n\r\n`
  );
  chunks.push(file.bytes);
  pushText(`\r\n--${boundary}--\r\n`);

  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { boundary, bytes, bodyBase64: bytesToBase64(bytes) };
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
  return utf8Encode(text).byteLength;
}

function utf8Encode(value) {
  if (typeof TextEncoder === 'function') {
    return new TextEncoder().encode(value);
  }
  const bytes = [];
  for (let i = 0; i < value.length; i += 1) {
    let code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i += 1;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }
  return Uint8Array.from(bytes);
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

function estimateDecodedBase64Bytes(clean) {
  const len = clean.length;
  if (len === 0) return 0;
  let pad = 0;
  if (clean.charCodeAt(len - 1) === 61) {
    pad = 1;
    if (clean.charCodeAt(len - 2) === 61) pad = 2;
  }
  return (len / 4) * 3 - pad;
}

function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  return btoa(bytesToLatin1(bytes));
}

function base64ToBytes(value) {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(value, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

if (typeof module !== 'undefined') {
  module.exports = { execute };
}
execute;
