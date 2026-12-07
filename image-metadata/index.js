/**
 * @maitask/image-metadata
 * Image metadata extraction from file headers
 *
 * Features:
 * - PNG, JPEG, GIF, BMP, WebP, SVG format detection
 * - Dimensions extraction with strict binary bounds checking
 * - Color depth and type
 * - File size analysis
 * - Basic EXIF detection (JPEG)
 *
 * @version 0.1.1
 * @author Maitask Team
 * @license MIT
 */

const PACKAGE_VERSION = '0.1.1';
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
const MAX_SVG_HEADER_BYTES = 4096;

const PNG_COLOR_TYPES = Object.assign(Object.create(null), {
    0: 'Grayscale',
    2: 'RGB',
    3: 'Indexed',
    4: 'Grayscale + Alpha',
    6: 'RGBA'
});

const PNG_VALID_BIT_DEPTHS = new Set([1, 2, 4, 8, 16]);

/**
 * Main execution function
 * @param {Object|string|Uint8Array|Array<number>} input - Input image data (base64 or binary)
 * @param {Object} options - Extraction options
 * @param {Object} context - Execution context
 * @returns {Object} Image metadata
 */
function execute(input, options = {}, context = {}) {
    try {
        const bytes = ensureBytes(input);
        const metadata = extractMetadata(bytes);

        return {
            success: true,
            data: metadata,
            metadata: {
                package: '@maitask/image-metadata',
                timestamp: new Date().toISOString(),
                version: PACKAGE_VERSION
            }
        };
    } catch (error) {
        return {
            success: false,
            error: {
                message: error?.message || 'Metadata extraction error',
                code: 'METADATA_ERROR',
                type: error?.name || 'MetadataError'
            },
            metadata: {
                package: '@maitask/image-metadata',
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

/**
 * Ensure input is a bounded Uint8Array
 */
function ensureBytes(input) {
    if (input instanceof Uint8Array) {
        if (input.byteLength > MAX_IMAGE_BYTES) {
            throw new Error(`Image payload exceeds ${MAX_IMAGE_BYTES} byte limit`);
        }
        return input;
    }

    if (Array.isArray(input)) {
        return arrayToBytes(input);
    }

    if (typeof input === 'string') {
        return base64ToBytes(input);
    }

    if (input && typeof input === 'object') {
        if (Object.hasOwn(input, 'base64') && typeof input.base64 === 'string') {
            return base64ToBytes(input.base64);
        }
        if (Object.hasOwn(input, 'data')) {
            if (input.data instanceof Uint8Array) {
                if (input.data.byteLength > MAX_IMAGE_BYTES) {
                    throw new Error(`Image payload exceeds ${MAX_IMAGE_BYTES} byte limit`);
                }
                return input.data;
            }
            if (Array.isArray(input.data)) {
                return arrayToBytes(input.data);
            }
        }
    }

    throw new Error('Invalid input: expected base64 string or byte array');
}

function arrayToBytes(list) {
    if (list.length > MAX_IMAGE_BYTES) {
        throw new Error(`Image payload exceeds ${MAX_IMAGE_BYTES} byte limit`);
    }
    const bytes = new Uint8Array(list.length);
    for (let i = 0; i < list.length; i += 1) {
        const value = list[i];
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 255) {
            throw new Error('Byte array must contain integer values between 0 and 255');
        }
        bytes[i] = value;
    }
    return bytes;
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
    if (len === 0) return false;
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

/**
 * Strictly validate and decode Base64 (or data URI) to Uint8Array
 */
function base64ToBytes(rawValue) {
    let trimmed = String(rawValue || '').trim();
    const dataUriMatch = trimmed.match(/^data:[^;,\s]+;base64,/i);
    if (dataUriMatch) {
        trimmed = trimmed.slice(dataUriMatch[0].length);
    }
    const clean = trimmed.replace(/\s+/g, '');
    if (!clean || !isCanonicalBase64(clean)) {
        throw new Error('Invalid Base64 image payload');
    }

    const len = clean.length;
    let pad = 0;
    if (clean.charCodeAt(len - 1) === 61) {
        pad = 1;
        if (clean.charCodeAt(len - 2) === 61) pad = 2;
    }
    const outLen = (len / 4) * 3 - pad;
    if (outLen > MAX_IMAGE_BYTES) {
        throw new Error(`Image payload exceeds ${MAX_IMAGE_BYTES} byte limit`);
    }

    if (typeof Buffer !== 'undefined') {
        const buf = Buffer.from(clean, 'base64');
        return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }

    const bytes = new Uint8Array(outLen);
    let outIdx = 0;
    for (let i = 0; i < len; i += 4) {
        const enc1 = base64CharValue(clean.charCodeAt(i));
        const enc2 = base64CharValue(clean.charCodeAt(i + 1));
        const enc3 = clean.charCodeAt(i + 2) === 61 ? 64 : base64CharValue(clean.charCodeAt(i + 2));
        const enc4 = clean.charCodeAt(i + 3) === 61 ? 64 : base64CharValue(clean.charCodeAt(i + 3));

        bytes[outIdx++] = (enc1 << 2) | (enc2 >> 4);
        if (enc3 !== 64) bytes[outIdx++] = ((enc2 & 15) << 4) | (enc3 >> 2);
        if (enc4 !== 64) bytes[outIdx++] = ((enc3 & 3) << 6) | enc4;
    }

    return bytes;
}

/**
 * Extract metadata from image bytes
 */
function extractMetadata(bytes) {
    const format = detectFormat(bytes);

    if (!format) {
        throw new Error('Unknown or unsupported image format');
    }

    let dimensions = null;
    let colorInfo = null;
    let exif = null;

    switch (format) {
        case 'PNG':
            dimensions = extractPngDimensions(bytes);
            colorInfo = extractPngColorInfo(bytes);
            break;
        case 'JPEG': {
            const jpegMeta = parseJpegMetadata(bytes);
            dimensions = jpegMeta.dimensions;
            exif = jpegMeta.exif;
            break;
        }
        case 'GIF':
            dimensions = extractGifDimensions(bytes);
            break;
        case 'BMP':
            dimensions = extractBmpDimensions(bytes);
            colorInfo = extractBmpColorInfo(bytes);
            break;
        case 'WebP':
            dimensions = extractWebPDimensions(bytes);
            break;
        case 'SVG':
            dimensions = extractSvgDimensions(bytes);
            break;
    }

    return {
        format,
        fileSize: bytes.byteLength,
        dimensions,
        colorInfo,
        exif
    };
}

/**
 * Detect image format from magic bytes
 */
function detectFormat(bytes) {
    if (bytes.byteLength < 4) return null;

    // PNG: 8-byte signature 89 50 4E 47 0D 0A 1A 0A
    if (
        bytes.byteLength >= 8 &&
        bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 &&
        bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A
    ) {
        return 'PNG';
    }

    // JPEG: FF D8 FF
    if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
        return 'JPEG';
    }

    // GIF: GIF87a or GIF89a
    if (
        bytes.byteLength >= 6 &&
        bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 &&
        bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
    ) {
        return 'GIF';
    }

    // BMP: BM
    if (bytes.byteLength >= 14 && bytes[0] === 0x42 && bytes[1] === 0x4D) {
        return 'BMP';
    }

    // WebP: RIFF....WEBP
    if (
        bytes.byteLength >= 12 &&
        bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
        bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) {
        return 'WebP';
    }

    // SVG: bounded opening header inspection
    if (isSvgHeader(bytes)) {
        return 'SVG';
    }

    return null;
}

function readUInt32BE(bytes, offset) {
    return (
        ((bytes[offset] << 24) |
            (bytes[offset + 1] << 16) |
            (bytes[offset + 2] << 8) |
            bytes[offset + 3]) >>> 0
    );
}

function readUInt32LE(bytes, offset) {
    return (
        (bytes[offset] |
            (bytes[offset + 1] << 8) |
            (bytes[offset + 2] << 16) |
            (bytes[offset + 3] << 24)) >>> 0
    );
}

function readInt32LE(bytes, offset) {
    return (
        bytes[offset] |
        (bytes[offset + 1] << 8) |
        (bytes[offset + 2] << 16) |
        (bytes[offset + 3] << 24)
    );
}

function hasValidPngIhdr(bytes, minLength) {
    if (bytes.byteLength < minLength) return false;
    const chunkLen = readUInt32BE(bytes, 8);
    if (chunkLen !== 13) return false;
    return bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52;
}

/**
 * Extract PNG dimensions (validated IHDR chunk)
 */
function extractPngDimensions(bytes) {
    if (!hasValidPngIhdr(bytes, 24)) return null;
    const width = readUInt32BE(bytes, 16);
    const height = readUInt32BE(bytes, 20);
    if (width === 0 || height === 0) return null;
    return { width, height };
}

/**
 * Extract PNG color info (validated IHDR chunk)
 */
function extractPngColorInfo(bytes) {
    if (!hasValidPngIhdr(bytes, 26)) return null;
    const bitDepth = bytes[24];
    const colorType = bytes[25];
    if (!PNG_VALID_BIT_DEPTHS.has(bitDepth)) return null;
    const colorTypeName = Object.hasOwn(PNG_COLOR_TYPES, colorType)
        ? PNG_COLOR_TYPES[colorType]
        : 'Unknown';

    return {
        bitDepth,
        colorType: colorTypeName
    };
}

/**
 * Walk JPEG markers safely without scanning compressed entropy data
 */
function parseJpegMetadata(bytes) {
    let i = 2;
    let dimensions = null;
    let hasExif = false;

    while (i + 1 < bytes.byteLength) {
        if (bytes[i] !== 0xFF) break;
        while (i < bytes.byteLength && bytes[i] === 0xFF) i += 1;
        if (i >= bytes.byteLength) break;

        const marker = bytes[i];
        i += 1;

        // EOI (0xD9) or SOS (0xDA): stop before compressed scan data
        if (marker === 0xD9 || marker === 0xDA) break;

        // Standalone markers without length payload
        if (marker === 0x00 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD8)) {
            continue;
        }

        if (i + 1 >= bytes.byteLength) break;
        const segmentLength = (bytes[i] << 8) | bytes[i + 1];
        if (segmentLength < 2 || i + segmentLength > bytes.byteLength) break;

        // APP1 EXIF marker
        if (marker === 0xE1 && !hasExif && segmentLength >= 8) {
            if (
                bytes[i + 2] === 0x45 &&
                bytes[i + 3] === 0x78 &&
                bytes[i + 4] === 0x69 &&
                bytes[i + 5] === 0x66 &&
                bytes[i + 6] === 0x00 &&
                bytes[i + 7] === 0x00
            ) {
                hasExif = true;
            }
        }

        // SOF0..SOF15 (excluding DHT=0xC4, JPG=0xC8, DAC=0xCC)
        const isSof =
            marker >= 0xC0 &&
            marker <= 0xCF &&
            marker !== 0xC4 &&
            marker !== 0xC8 &&
            marker !== 0xCC;
        if (isSof && !dimensions && segmentLength >= 7) {
            const height = (bytes[i + 3] << 8) | bytes[i + 4];
            const width = (bytes[i + 5] << 8) | bytes[i + 6];
            if (width > 0 && height > 0) {
                dimensions = { width, height };
            }
        }

        if (dimensions && hasExif) break;
        i += segmentLength;
    }

    return { dimensions, exif: { hasExif } };
}

/**
 * Extract GIF dimensions
 */
function extractGifDimensions(bytes) {
    if (bytes.byteLength < 10) return null;
    const width = bytes[6] | (bytes[7] << 8);
    const height = bytes[8] | (bytes[9] << 8);
    if (width === 0 || height === 0) return null;
    return { width, height };
}

/**
 * Extract BMP dimensions (supports BITMAPCOREHEADER=12 and BITMAPINFOHEADER>=40)
 */
function extractBmpDimensions(bytes) {
    if (bytes.byteLength < 18) return null;
    const dibSize = readUInt32LE(bytes, 14);
    if (dibSize === 12) {
        if (bytes.byteLength < 22) return null;
        const width = bytes[18] | (bytes[19] << 8);
        const height = bytes[20] | (bytes[21] << 8);
        if (width === 0 || height === 0) return null;
        return { width, height };
    }
    if (dibSize >= 40) {
        if (bytes.byteLength < 26) return null;
        const width = readInt32LE(bytes, 18);
        const height = readInt32LE(bytes, 22);
        if (width <= 0 || height === 0) return null;
        return { width, height: Math.abs(height) };
    }
    return null;
}

/**
 * Extract BMP color info
 */
function extractBmpColorInfo(bytes) {
    if (bytes.byteLength < 18) return null;
    const dibSize = readUInt32LE(bytes, 14);
    let bitDepth = null;
    if (dibSize === 12 && bytes.byteLength >= 26) {
        bitDepth = bytes[24] | (bytes[25] << 8);
    } else if (dibSize >= 40 && bytes.byteLength >= 30) {
        bitDepth = bytes[28] | (bytes[29] << 8);
    }
    if (!bitDepth) return null;

    return {
        bitDepth,
        colorType: bitDepth <= 8 ? 'Indexed' : 'RGB'
    };
}

/**
 * Extract WebP dimensions (VP8, VP8L, VP8X) with exact per-chunk length bounds
 */
function extractWebPDimensions(bytes) {
    if (bytes.byteLength < 20) return null;
    if (bytes[12] !== 0x56 || bytes[13] !== 0x50 || bytes[14] !== 0x38) {
        return null;
    }

    const variant = bytes[15];
    const chunkSize = readUInt32LE(bytes, 16);

    // Lossy VP8 ("VP8 ")
    if (variant === 0x20) {
        if (bytes.byteLength < 30 || chunkSize < 10) return null;
        // Verify VP8 keyframe start code 0x9D 0x01 0x2A
        if (bytes[23] !== 0x9D || bytes[24] !== 0x01 || bytes[25] !== 0x2A) return null;
        const width = (bytes[26] | (bytes[27] << 8)) & 0x3FFF;
        const height = (bytes[28] | (bytes[29] << 8)) & 0x3FFF;
        if (width === 0 || height === 0) return null;
        return { width, height };
    }

    // Lossless VP8L ("VP8L") — needs 25 bytes minimum
    if (variant === 0x4C) {
        if (bytes.byteLength < 25 || chunkSize < 5) return null;
        if (bytes[20] !== 0x2F) return null;
        const bits = readUInt32LE(bytes, 21);
        const width = (bits & 0x3FFF) + 1;
        const height = ((bits >>> 14) & 0x3FFF) + 1;
        return { width, height };
    }

    // Extended VP8X ("VP8X") — needs 30 bytes minimum
    if (variant === 0x58) {
        if (bytes.byteLength < 30 || chunkSize < 10) return null;
        const width = (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)) + 1;
        const height = (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) + 1;
        return { width, height };
    }

    return null;
}

function decodeHeaderSnippet(bytes) {
    const end = Math.min(bytes.byteLength, MAX_SVG_HEADER_BYTES);
    let start = 0;
    if (end >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
        start = 3;
    }
    const slice = bytes.subarray(start, end);
    if (typeof TextDecoder === 'function') {
        return new TextDecoder('utf-8', { fatal: false }).decode(slice);
    }
    let out = '';
    for (let i = 0; i < slice.length; i += 1) {
        out += String.fromCharCode(slice[i]);
    }
    return out;
}

function locateSvgOpenTag(headerText) {
    let i = 0;
    const len = headerText.length;

    while (i < len) {
        while (i < len && headerText.charCodeAt(i) <= 32) i += 1;
        if (i >= len || headerText[i] !== '<') return null;

        if (headerText.startsWith('<?', i)) {
            const closeIdx = headerText.indexOf('?>', i + 2);
            if (closeIdx === -1) return null;
            i = closeIdx + 2;
            continue;
        }
        if (headerText.startsWith('<!--', i)) {
            const closeIdx = headerText.indexOf('-->', i + 4);
            if (closeIdx === -1) return null;
            i = closeIdx + 3;
            continue;
        }
        if (headerText.slice(i, i + 9).toUpperCase() === '<!DOCTYPE') {
            const closeIdx = headerText.indexOf('>', i + 9);
            if (closeIdx === -1) return null;
            i = closeIdx + 1;
            continue;
        }

        const tagPrefix = headerText.slice(i, i + 4).toLowerCase();
        if (tagPrefix !== '<svg') return null;
        const afterTag = headerText[i + 4];
        if (afterTag !== undefined && afterTag !== '>' && afterTag !== '/' && afterTag.charCodeAt(0) > 32) {
            return null;
        }

        // Linearly scan for closing '>' respecting quotes
        let quote = '';
        let cursor = i + 4;
        while (cursor < len) {
            const ch = headerText[cursor];
            if (quote) {
                if (ch === quote) quote = '';
            } else if (ch === '"' || ch === "'") {
                quote = ch;
            } else if (ch === '>') {
                return { found: true, complete: true, tagBody: headerText.slice(i + 4, cursor) };
            }
            cursor += 1;
        }
        return { found: true, complete: false, tagBody: '' };
    }

    return null;
}

function isSvgHeader(bytes) {
    const snippet = decodeHeaderSnippet(bytes);
    const located = locateSvgOpenTag(snippet);
    return Boolean(located && located.found);
}

function parseSvgAttributes(tagBody) {
    const attrs = Object.create(null);
    let i = 0;
    const len = tagBody.length;
    while (i < len) {
        while (i < len && (tagBody.charCodeAt(i) <= 32 || tagBody[i] === '/')) i += 1;
        if (i >= len) break;
        const nameStart = i;
        while (i < len && tagBody.charCodeAt(i) > 32 && tagBody[i] !== '=' && tagBody[i] !== '/') i += 1;
        const name = tagBody.slice(nameStart, i).toLowerCase();
        while (i < len && tagBody.charCodeAt(i) <= 32) i += 1;
        if (tagBody[i] !== '=') continue;
        i += 1;
        while (i < len && tagBody.charCodeAt(i) <= 32) i += 1;
        if (i >= len) break;
        let value = '';
        if (tagBody[i] === '"' || tagBody[i] === "'") {
            const quote = tagBody[i++];
            const valStart = i;
            while (i < len && tagBody[i] !== quote) i += 1;
            if (i >= len) break; // truncated quote
            value = tagBody.slice(valStart, i);
            i += 1;
        } else {
            const valStart = i;
            while (i < len && tagBody.charCodeAt(i) > 32 && tagBody[i] !== '/') i += 1;
            value = tagBody.slice(valStart, i);
        }
        if (name && name !== '__proto__' && name !== 'constructor' && name !== 'prototype') {
            attrs[name] = value;
        }
    }
    return attrs;
}

function parseSvgLength(raw) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    const match = trimmed.match(/^([0-9]+(?:\.[0-9]+)?)(?:px)?$/i);
    if (!match) return null;
    const num = Number(match[1]);
    return Number.isFinite(num) && num > 0 ? Math.round(num) : null;
}

function extractSvgDimensions(bytes) {
    const snippet = decodeHeaderSnippet(bytes);
    const located = locateSvgOpenTag(snippet);
    if (!located || !located.complete) return null;

    const attrs = parseSvgAttributes(located.tagBody);
    const width = parseSvgLength(attrs.width);
    const height = parseSvgLength(attrs.height);
    if (width && height) {
        return { width, height };
    }

    if (typeof attrs.viewbox === 'string') {
        const parts = attrs.viewbox.trim().split(/[\s,]+/);
        if (parts.length === 4) {
            const vbW = Number(parts[2]);
            const vbH = Number(parts[3]);
            if (Number.isFinite(vbW) && Number.isFinite(vbH) && vbW > 0 && vbH > 0) {
                return { width: Math.round(vbW), height: Math.round(vbH) };
            }
        }
    }

    return null;
}
