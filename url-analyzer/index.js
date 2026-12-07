/**
 * @maitask/url-analyzer
 * URL parsing, validation, and analysis
 *
 * Features:
 * - URL parsing and component extraction
 * - Query string parsing
 * - URL validation (IPv4, IPv6, punycode/IDN, ports)
 * - URL normalization
 * - Domain analysis
 * - Credential redaction by default
 *
 * @version 0.1.1
 * @author Maitask Team
 * @license MIT
 */

const PACKAGE_VERSION = '0.1.1';
const MAX_URL_LENGTH = 65536;
const MAX_QUERY_PARAMS = 2000;
const SUPPORTED_PROTOCOLS = new Set(['http', 'https', 'ftp', 'ws', 'wss']);
const SECURE_PROTOCOLS = new Set(['https', 'wss']);
const DEFAULT_PORTS = Object.assign(Object.create(null), {
    http: 80,
    https: 443,
    ftp: 21,
    ws: 80,
    wss: 443
});

/**
 * Main execution function
 * @param {Object|string} input - Input URL or config
 * @param {Object} options - Analysis options
 * @param {Object} context - Execution context
 * @returns {Object} URL analysis results
 */
function execute(input, options = {}, context = {}) {
    try {
        const safeOptions = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
        const rawUrl = ensureUrl(input);
        const operation = String(safeOptions.operation || 'parse');
        const redactCredentials = safeOptions.redactCredentials !== false;
        const outputUrl = redactCredentials ? redactUrlCredentials(rawUrl) : rawUrl;

        let result;
        switch (operation) {
            case 'parse':
                result = parseUrl(rawUrl, { redactCredentials });
                break;
            case 'validate':
                result = validateUrl(rawUrl, { redactCredentials });
                break;
            case 'normalize':
                result = normalizeUrl(rawUrl, { redactCredentials });
                break;
            case 'query':
                result = parseQueryString(rawUrl);
                break;
            case 'analyze':
                result = analyzeUrl(rawUrl, { redactCredentials });
                break;
            default:
                throw new Error(`Unknown operation: ${operation}`);
        }

        return {
            success: true,
            url: outputUrl,
            operation,
            result,
            metadata: {
                package: '@maitask/url-analyzer',
                timestamp: new Date().toISOString(),
                version: PACKAGE_VERSION
            }
        };
    } catch (error) {
        return {
            success: false,
            error: {
                message: sanitizeErrorMessage(error?.message || 'URL analysis error'),
                code: 'URL_ERROR',
                type: error?.constructor?.name || 'Error'
            },
            metadata: {
                package: '@maitask/url-analyzer',
                timestamp: new Date().toISOString(),
                version: PACKAGE_VERSION
            }
        };
    }
}

if (typeof module !== 'undefined') {
    module.exports = { execute };
}
execute;

function sanitizeErrorMessage(message) {
    return String(message || 'URL analysis error').replace(
        /[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi,
        '[redacted-url]'
    );
}

/**
 * Ensure input is a bounded URL string
 */
function ensureUrl(input) {
    let raw = null;
    if (typeof input === 'string') {
        raw = input.trim();
    } else if (input && typeof input === 'object') {
        if (Object.hasOwn(input, 'url') && typeof input.url === 'string') {
            raw = input.url.trim();
        } else if (Object.hasOwn(input, 'text') && typeof input.text === 'string') {
            raw = input.text.trim();
        }
    }

    if (raw === null || raw.length === 0) {
        throw new Error('Invalid input: URL string expected');
    }
    if (raw.length > MAX_URL_LENGTH) {
        throw new Error(`URL exceeds maximum length of ${MAX_URL_LENGTH} characters`);
    }
    return raw;
}

function redactUrlCredentials(url) {
    const urlPattern = /^(?:([^:/?#]+):)?(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/;
    const match = url.match(urlPattern);
    if (!match || !match[2]) return url;
    const authority = match[2];
    const atIndex = authority.lastIndexOf('@');
    if (atIndex === -1) return url;
    const hostPort = authority.slice(atIndex + 1);
    const schemePart = match[1] ? `${match[1]}:` : '';
    const pathPart = match[3] || '';
    const queryPart = match[4] !== undefined ? `?${match[4]}` : '';
    const fragPart = match[5] !== undefined ? `#${match[5]}` : '';
    return `${schemePart}//[redacted]@${hostPort}${pathPart}${queryPart}${fragPart}`;
}

/**
 * Parse URL into components
 */
function parseUrl(url, { redactCredentials = true } = {}) {
    if (/[\u0000-\u001f\u007f]/.test(url)) {
        throw new Error('URL must not contain control characters');
    }
    const urlPattern = /^(?:([^:/?#]+):)?(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/;
    const match = url.match(urlPattern);

    if (!match) {
        throw new Error('Invalid URL format');
    }

    const [, protocol, rawAuthority, path, query, fragment] = match;
    const auth = parseAuthority(rawAuthority || '');

    const hasCredentials = auth.username !== null || auth.password !== null;
    const safeUsername = redactCredentials && auth.username !== null ? '[redacted]' : auth.username;
    const safePassword = redactCredentials && auth.password !== null ? '[redacted]' : auth.password;
    const safeAuthority =
        rawAuthority
            ? (redactCredentials && hasCredentials ? `[redacted]@${auth.host || ''}` : rawAuthority)
            : null;

    return {
        protocol: protocol || null,
        scheme: protocol || null,
        authority: safeAuthority,
        username: safeUsername,
        password: safePassword,
        host: auth.host,
        hostname: auth.hostname,
        port: auth.port,
        path: path || '/',
        query: query || null,
        queryParams: parseQueryParams(query || ''),
        fragment: fragment || null,
        hash: fragment ? `#${fragment}` : null
    };
}

function isSafeKey(key) {
    return key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

function safeDecodeURIComponent(value) {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

function parseAuthority(authority) {
    if (!authority) {
        return {
            username: null,
            password: null,
            host: null,
            hostname: null,
            port: null
        };
    }

    const atIndex = authority.lastIndexOf('@');
    let userInfo = '';
    let hostPort = authority;
    if (atIndex !== -1) {
        userInfo = authority.slice(0, atIndex);
        hostPort = authority.slice(atIndex + 1);
    }

    let username = null;
    let password = null;
    if (userInfo) {
        const colonIdx = userInfo.indexOf(':');
        if (colonIdx !== -1) {
            username = userInfo.slice(0, colonIdx) || null;
            password = userInfo.slice(colonIdx + 1) || null;
        } else {
            username = userInfo;
        }
    }

    let hostname = null;
    let port = null;
    if (hostPort.startsWith('[')) {
        const ipv6Match = hostPort.match(/^\[([^\]]+)\](?::(\d+))?$/);
        if (ipv6Match) {
            hostname = `[${ipv6Match[1]}]`;
            port = ipv6Match[2] ? parsePortNumber(ipv6Match[2]) : null;
        } else {
            hostname = hostPort;
        }
    } else {
        const colonIdx = hostPort.lastIndexOf(':');
        if (colonIdx !== -1 && /^\d+$/.test(hostPort.slice(colonIdx + 1))) {
            hostname = hostPort.slice(0, colonIdx) || null;
            port = parsePortNumber(hostPort.slice(colonIdx + 1));
        } else {
            hostname = hostPort || null;
        }
    }

    return {
        username,
        password,
        host: hostPort || null,
        hostname,
        port
    };
}

function parsePortNumber(rawPort) {
    if (rawPort.length > 7) return Number.MAX_SAFE_INTEGER;
    const parsed = Number.parseInt(rawPort, 10);
    return Number.isSafeInteger(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
}

/**
 * Parse query string into key-value pairs (prototype-safe, bounded)
 */
function parseQueryParams(query) {
    const params = Object.create(null);

    if (!query) return params;

    const pairs = query.split('&');
    if (pairs.length > MAX_QUERY_PARAMS) {
        throw new Error(`Query string exceeds maximum limit of ${MAX_QUERY_PARAMS} parameters`);
    }

    for (const pair of pairs) {
        if (!pair) continue;
        const eqIndex = pair.indexOf('=');
        const rawKey = eqIndex === -1 ? pair : pair.slice(0, eqIndex);
        const rawValue = eqIndex === -1 ? '' : pair.slice(eqIndex + 1);
        const key = safeDecodeURIComponent(rawKey);
        const value = safeDecodeURIComponent(rawValue);
        if (!key || !isSafeKey(key)) continue;

        if (Object.hasOwn(params, key)) {
            if (Array.isArray(params[key])) {
                params[key].push(value);
            } else {
                params[key] = [params[key], value];
            }
        } else {
            params[key] = value;
        }
    }

    return params;
}

/**
 * Parse query string from URL
 */
function parseQueryString(url) {
    const parsed = parseUrl(url, { redactCredentials: true });
    return {
        query: parsed.query,
        params: parsed.queryParams
    };
}

/**
 * Validate URL
 */
function validateUrl(url, { redactCredentials = true } = {}) {
    const issues = [];

    try {
        const parsed = parseUrl(url, { redactCredentials });

        if (!parsed.protocol) {
            issues.push('Missing protocol');
        } else if (!SUPPORTED_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
            issues.push(`Unsupported protocol: ${parsed.protocol}`);
        }

        if (!parsed.hostname) {
            issues.push('Missing hostname');
        } else if (!isValidHostname(parsed.hostname)) {
            issues.push('Invalid hostname format');
        }

        if (parsed.port !== null && (!Number.isSafeInteger(parsed.port) || parsed.port < 1 || parsed.port > 65535)) {
            issues.push('Invalid port number');
        }

        return {
            valid: issues.length === 0,
            issues: issues.length > 0 ? issues : null,
            parsed
        };
    } catch (error) {
        return {
            valid: false,
            issues: [sanitizeErrorMessage(error?.message || 'Invalid URL')],
            parsed: null
        };
    }
}

function toAsciiHostname(hostname) {
    if (!hostname) return null;
    if (!/[^\x00-\x7f]/.test(hostname)) {
        return hostname.toLowerCase();
    }
    try {
        const converted = new URL(`http://${hostname}`).hostname;
        return converted ? converted.toLowerCase() : null;
    } catch {
        return null;
    }
}

function isIpv4Literal(hostname) {
    const match = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!match) return false;
    for (let i = 1; i <= 4; i += 1) {
        const octet = match[i];
        if (octet.length > 1 && octet.startsWith('0')) return false;
        const num = Number(octet);
        if (num < 0 || num > 255) return false;
    }
    return true;
}

/**
 * Validate hostname (IPv4, IPv6 with optional zone ID, ASCII and IDN/punycode domains)
 */
function isValidHostname(hostname) {
    if (!hostname || typeof hostname !== 'string') return false;

    if (hostname.startsWith('[') && hostname.endsWith(']')) {
        const innerRaw = hostname.slice(1, -1);
        const zoneIdx = innerRaw.indexOf('%');
        let address = innerRaw;
        if (zoneIdx !== -1) {
            const zone = innerRaw.slice(zoneIdx + 1);
            if (!zone || !/^[A-Za-z0-9._~%-]+$/.test(zone)) return false;
            address = innerRaw.slice(0, zoneIdx);
        }
        return isValidIpv6(address);
    }

    if (/^\d+(?:\.\d+)*$/.test(hostname)) {
        return isIpv4Literal(hostname);
    }

    const ascii = toAsciiHostname(hostname);
    if (!ascii) return false;

    // Allow at most one trailing FQDN dot
    const domain = ascii.endsWith('.') ? ascii.slice(0, -1) : ascii;
    if (!domain || domain.length > 253 || domain.endsWith('.')) return false;

    const labels = domain.split('.');
    for (let i = 0; i < labels.length; i += 1) {
        const label = labels[i];
        if (!label || label.length > 63 || !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) {
            return false;
        }
    }

    // Reject all-numeric TLD labels (e.g., 127.1 or example.123)
    const lastLabel = labels[labels.length - 1];
    if (/^\d+$/.test(lastLabel)) return false;

    return true;
}

function isValidIpv6(address) {
    const halves = String(address || '').split('::');
    if (halves.length > 2) return false;
    const parsePart = part => {
        if (!part) return [];
        const tokens = part.split(':');
        const out = [];
        for (let i = 0; i < tokens.length; i += 1) {
            const token = tokens[i];
            if (!token) return null;
            if (token.includes('.')) {
                if (i !== tokens.length - 1) return null;
                if (!isIpv4Literal(token)) return null;
                const octets = token.split('.').map(Number);
                out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
            } else {
                if (!/^[0-9a-f]{1,4}$/i.test(token)) return null;
                out.push(parseInt(token, 16));
            }
        }
        return out;
    };
    const left = parsePart(halves[0]);
    if (!left) return false;
    if (halves.length === 1) return left.length === 8;
    const right = parsePart(halves[1]);
    if (!right) return false;
    return left.length + right.length < 8;
}

function normalizePathSegments(rawPath) {
    let path = (rawPath || '/').replace(/\/+/g, '/');
    const isAbsolute = path.startsWith('/');
    const segments = path.split('/');
    const stack = [];
    for (let i = 0; i < segments.length; i += 1) {
        const seg = segments[i];
        if (!seg || seg === '.') continue;
        if (seg === '..') {
            if (stack.length > 0) stack.pop();
        } else {
            stack.push(seg);
        }
    }
    const resolved = (isAbsolute ? '/' : '') + stack.join('/');
    return resolved || '/';
}

/**
 * Normalize URL
 */
function normalizeUrl(url, { redactCredentials = true } = {}) {
    const parsed = parseUrl(url, { redactCredentials });
    if (!parsed.hostname) {
        throw new Error('Cannot normalize URL without a hostname');
    }

    const protocol = (parsed.protocol || 'http').toLowerCase();
    let hostname = parsed.hostname;
    if (hostname.startsWith('[') && hostname.endsWith(']')) {
        hostname = hostname.toLowerCase();
    } else {
        const ascii = toAsciiHostname(hostname);
        hostname = (ascii || hostname.toLowerCase()).replace(/\.$/, '');
    }

    const defaultPort = Object.hasOwn(DEFAULT_PORTS, protocol) ? DEFAULT_PORTS[protocol] : null;
    const port = parsed.port === defaultPort ? null : parsed.port;

    const path = normalizePathSegments(parsed.path || '/');

    const queryPairs = [];
    const sortedKeys = Object.keys(parsed.queryParams).sort();
    for (const key of sortedKeys) {
        const value = parsed.queryParams[key];
        if (Array.isArray(value)) {
            for (const v of value) {
                queryPairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(v)}`);
            }
        } else {
            queryPairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
        }
    }

    const query = queryPairs.length > 0 ? `?${queryPairs.join('&')}` : '';
    const fragment = parsed.fragment ? `#${parsed.fragment}` : '';
    const portString = port ? `:${port}` : '';
    const normalized = `${protocol}://${hostname}${portString}${path}${query}${fragment}`;

    return {
        original: redactCredentials ? redactUrlCredentials(url) : url,
        normalized
    };
}

/**
 * Analyze URL
 */
function analyzeUrl(url, { redactCredentials = true } = {}) {
    const parsed = parseUrl(url, { redactCredentials });
    const validation = validateUrl(url, { redactCredentials });

    const domain = extractDomain(parsed.hostname);
    const pathSegments = parsed.path.split('/').filter(Boolean);
    const protoLower = (parsed.protocol || '').toLowerCase();

    return {
        ...parsed,
        validation: {
            valid: validation.valid,
            issues: validation.issues
        },
        domain: {
            full: parsed.hostname,
            ...domain
        },
        path: {
            full: parsed.path,
            segments: pathSegments,
            depth: pathSegments.length,
            extension: extractExtension(parsed.path)
        },
        query: {
            string: parsed.query,
            params: parsed.queryParams,
            count: Object.keys(parsed.queryParams).length
        },
        security: {
            isSecure: SECURE_PROTOCOLS.has(protoLower),
            hasAuth: Boolean(parsed.username || parsed.password),
            hasFragment: Boolean(parsed.fragment)
        }
    };
}

/**
 * Extract domain components (handles IPv4/IPv6 literals cleanly)
 */
function extractDomain(hostname) {
    if (!hostname) return { subdomain: null, domain: null, tld: null };

    if ((hostname.startsWith('[') && hostname.endsWith(']')) || isIpv4Literal(hostname)) {
        return { subdomain: null, domain: hostname, tld: null };
    }

    const clean = hostname.endsWith('.') ? hostname.slice(0, -1) : hostname;
    const parts = clean.split('.');

    if (parts.length < 2) {
        return { subdomain: null, domain: clean, tld: null };
    }

    const tld = parts[parts.length - 1];
    const domain = parts[parts.length - 2];
    const subdomain = parts.length > 2 ? parts.slice(0, -2).join('.') : null;

    return { subdomain, domain, tld };
}

/**
 * Extract file extension from path
 */
function extractExtension(path) {
    const lastSlash = path.lastIndexOf('/');
    const segment = lastSlash === -1 ? path : path.slice(lastSlash + 1);
    const match = segment.match(/\.([a-z0-9]+)$/i);
    return match ? match[1] : null;
}
