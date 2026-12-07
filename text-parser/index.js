/**
 * @maitask/text-parser
 * High-performance text and markdown parser
 *
 * Supports:
 * - Plain text parsing with line/word/character analysis
 * - UTF-8 text from Base64 encoding
 * - Markdown files with metadata extraction
 * - Log files with structured output
 *
 * @version 0.1.1
 * @author Maitask Team
 * @license MIT
 */

const PACKAGE_VERSION = '0.1.1';
const MAX_TEXT_BYTES = 20 * 1024 * 1024;
const MAX_MARKDOWN_MATCHES = 10000;

/**
 * Main execution function for text parsing
 * @param {Object|string} input - Input data with text or base64 content
 * @param {Object} options - Parsing options
 * @param {Object} context - Execution context
 * @returns {Object} Parsed text data with statistics
 */
function execute(input, options = {}, context = {}) {
    try {
        const text = ensureTextPayload(input);

        if (!text) {
            return createEmptyResponse(input);
        }

        const byteSize = utf8ByteLength(text);
        if (byteSize > MAX_TEXT_BYTES) {
            throw new Error(`Text payload exceeds ${MAX_TEXT_BYTES} byte limit`);
        }

        const lines = text.split(/\r?\n/);
        let nonEmptyCount = 0;
        const preview = [];
        for (let i = 0; i < lines.length; i += 1) {
            if (lines[i].trim().length > 0) {
                nonEmptyCount += 1;
                if (preview.length < 3) {
                    preview.push(lines[i].substring(0, 100));
                }
            }
        }
        const wordCount = countWords(text);

        // Detect file type based on extension or content
        const fileType = detectFileType(input, text);

        // Parse markdown if applicable
        const markdownData = fileType === 'markdown' ? parseMarkdown(text, lines) : null;
        const inputPath = readOwnStringField(input, 'path');
        const inputExt = readOwnStringField(input, 'extension');
        const inputSize = input && typeof input === 'object' && Object.hasOwn(input, 'size') ? input.size : null;

        return {
            success: true,
            parser: 'text',
            fileType,
            text,
            lines,
            data: markdownData || {
                content: text,
                type: 'plaintext'
            },
            statistics: {
                totalLines: lines.length,
                nonEmptyLines: nonEmptyCount,
                wordCount,
                characterCount: text.length,
                byteSize,
                avgWordsPerLine: nonEmptyCount > 0 ? Math.round((wordCount / nonEmptyCount) * 100) / 100 : 0,
                preview
            },
            metadata: {
                package: '@maitask/text-parser',
                path: inputPath,
                size: inputSize,
                extension: inputExt || detectExtension(inputPath),
                encoding: 'utf-8',
                mimeType: getMimeType(fileType),
                parsedAt: new Date().toISOString(),
                version: PACKAGE_VERSION
            }
        };
    } catch (error) {
        return {
            success: false,
            error: {
                message: error?.message || 'Unknown parsing error',
                code: 'PARSE_ERROR',
                type: 'TextParsingError'
            },
            metadata: {
                package: '@maitask/text-parser',
                parsedAt: new Date().toISOString(),
                version: PACKAGE_VERSION
            }
        };
    }
}

function readOwnStringField(obj, key) {
    if (!obj || typeof obj !== 'object' || !Object.hasOwn(obj, key)) return null;
    return typeof obj[key] === 'string' && obj[key].length > 0 ? obj[key] : null;
}

/**
 * Create empty response for no input
 */
function createEmptyResponse(input) {
    return {
        success: true,
        parser: 'text',
        fileType: 'empty',
        text: '',
        lines: [],
        data: { content: '', type: 'empty' },
        statistics: {
            totalLines: 0,
            nonEmptyLines: 0,
            wordCount: 0,
            characterCount: 0,
            byteSize: 0,
            avgWordsPerLine: 0,
            preview: []
        },
        metadata: {
            package: '@maitask/text-parser',
            path: readOwnStringField(input, 'path'),
            encoding: 'utf-8',
            mimeType: 'text/plain',
            parsedAt: new Date().toISOString(),
            version: PACKAGE_VERSION
        }
    };
}

/**
 * Zero-allocation O(N) whitespace-delimited word counter
 */
function countWords(text) {
    let count = 0;
    let inWord = false;
    for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        const isSpace =
            code === 32 ||
            (code >= 9 && code <= 13) ||
            code === 0x00a0 ||
            code === 0x1680 ||
            (code >= 0x2000 && code <= 0x200a) ||
            code === 0x2028 ||
            code === 0x2029 ||
            code === 0x202f ||
            code === 0x205f ||
            code === 0x3000 ||
            code === 0xfeff;
        if (isSpace) {
            inWord = false;
        } else if (!inWord) {
            inWord = true;
            count += 1;
        }
    }
    return count;
}

/**
 * Zero-allocation UTF-8 byte length calculation
 */
function utf8ByteLength(text) {
    if (typeof Buffer !== 'undefined') {
        return Buffer.byteLength(text, 'utf8');
    }
    let bytes = 0;
    for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
            const next = text.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                bytes += 4;
                i += 1;
            } else {
                bytes += 3;
            }
        } else {
            bytes += 3;
        }
    }
    return bytes;
}

/**
 * Detect file type based on extension and content
 */
function detectFileType(input, text) {
    const ext = (
        readOwnStringField(input, 'extension') ||
        detectExtension(readOwnStringField(input, 'path')) ||
        ''
    ).toLowerCase();

    if (ext === 'md' || ext === 'markdown') {
        return 'markdown';
    }
    if (ext === 'log') {
        return 'log';
    }
    if (ext === 'txt' || ext === 'text') {
        return 'plaintext';
    }

    // Content-based detection
    if (text.includes('# ') || text.includes('## ') || text.includes('```')) {
        return 'markdown';
    }

    return 'plaintext';
}

/**
 * Get MIME type for file type
 */
function getMimeType(fileType) {
    switch (fileType) {
        case 'markdown': return 'text/markdown';
        case 'log': return 'text/x-log';
        default: return 'text/plain';
    }
}

/**
 * Extract extension from file path basename safely
 */
function detectExtension(filePath) {
    if (!filePath || typeof filePath !== 'string') return null;
    const lastSlash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
    const basename = lastSlash === -1 ? filePath : filePath.slice(lastSlash + 1);
    const dotIdx = basename.lastIndexOf('.');
    if (dotIdx <= 0 || dotIdx === basename.length - 1) return null;
    return basename.slice(dotIdx + 1);
}

/**
 * Parse markdown content and extract structure in linear time
 */
function parseMarkdown(text, existingLines) {
    const lines = existingLines || text.split(/\r?\n/);
    const structure = {
        content: text,
        type: 'markdown',
        headings: [],
        codeBlocks: [],
        links: [],
        images: []
    };

    let inCodeBlock = false;
    let codeBlockStart = -1;

    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];

        // Code blocks
        if (line.startsWith('```')) {
            if (inCodeBlock) {
                structure.codeBlocks.push({
                    language: lines[codeBlockStart].substring(3).trim(),
                    startLine: codeBlockStart + 1,
                    endLine: i + 1,
                    content: lines.slice(codeBlockStart + 1, i).join('\n')
                });
                inCodeBlock = false;
            } else {
                inCodeBlock = true;
                codeBlockStart = i;
            }
            continue;
        }

        if (inCodeBlock) continue;

        // Headings
        const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
        if (headingMatch) {
            structure.headings.push({
                level: headingMatch[1].length,
                text: headingMatch[2].trim(),
                line: i + 1
            });
        }

        // Linear-time balanced scanner for images & links (no ReDoS, no image-as-link duplication)
        scanMarkdownLinksAndImages(line, i + 1, structure.links, structure.images);
    }

    return structure;
}

function scanMarkdownLinksAndImages(line, lineNumber, links, images) {
    if (links.length + images.length >= MAX_MARKDOWN_MATCHES) return;
    if (line.indexOf('](') === -1) return;

    const len = line.length;
    const bracketStack = [];
    const bracketMatch = new Map();
    const parenStack = [];
    const parenMatch = new Map();

    // Single O(N) pre-pass to pair matching [...] and (...) respecting backslash escapes
    for (let i = 0; i < len; i += 1) {
        const ch = line[i];
        if (ch === '\\') {
            i += 1;
            continue;
        }
        if (ch === '[') {
            bracketStack.push(i);
        } else if (ch === ']') {
            if (bracketStack.length > 0) {
                bracketMatch.set(bracketStack.pop(), i);
            }
        } else if (ch === '(') {
            parenStack.push(i);
        } else if (ch === ')') {
            if (parenStack.length > 0) {
                parenMatch.set(parenStack.pop(), i);
            }
        }
    }

    let i = 0;
    while (i < len) {
        if (links.length + images.length >= MAX_MARKDOWN_MATCHES) return;
        const ch = line[i];
        if (ch === '\\') {
            i += 2;
            continue;
        }
        const isImage = ch === '!' && i + 1 < len && line[i + 1] === '[';
        if (!isImage && ch !== '[') {
            i += 1;
            continue;
        }

        const openBracket = isImage ? i + 1 : i;
        const closeBracket = bracketMatch.get(openBracket);
        if (closeBracket === undefined || closeBracket + 1 >= len || line[closeBracket + 1] !== '(') {
            i += isImage ? 2 : 1;
            continue;
        }

        const openParen = closeBracket + 1;
        const closeParen = parenMatch.get(openParen);
        if (closeParen === undefined) {
            i = openParen + 1;
            continue;
        }

        const label = line.slice(openBracket + 1, closeBracket);
        const url = line.slice(openParen + 1, closeParen).trim();
        if (url.length > 0) {
            if (isImage) {
                images.push({ alt: label, url, line: lineNumber });
            } else if (label.length > 0) {
                links.push({ text: label, url, line: lineNumber });
            }
        }
        i = closeParen + 1;
    }
}

/**
 * Extract text content from input payload
 */
function ensureTextPayload(input) {
    if (!input) {
        return '';
    }

    if (typeof input === 'string') {
        return input;
    }

    if (typeof input === 'object') {
        if (Object.hasOwn(input, 'text') && typeof input.text === 'string') {
            return input.text;
        }
        if (Object.hasOwn(input, 'base64') && typeof input.base64 === 'string' && input.base64.length > 0) {
            return decodeBase64ToUtf8(input.base64);
        }
    }

    return '';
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
 * Decode Base64 to UTF-8 text
 */
function decodeBase64ToUtf8(base64) {
    try {
        const bytes = decodeBase64ToBytes(base64);
        return bytesToUtf8(bytes);
    } catch (error) {
        throw new Error(`Base64 decoding failed: ${error.message}`);
    }
}

/**
 * Decode Base64 string to bounded Uint8Array
 */
function decodeBase64ToBytes(base64) {
    const clean = String(base64).replace(/\s+/g, '');

    if (!clean || !isCanonicalBase64(clean)) {
        throw new Error('Invalid Base64 string');
    }

    const len = clean.length;
    let pad = 0;
    if (clean.charCodeAt(len - 1) === 61) {
        pad = 1;
        if (clean.charCodeAt(len - 2) === 61) pad = 2;
    }
    const outLen = (len / 4) * 3 - pad;
    if (outLen > MAX_TEXT_BYTES) {
        throw new Error(`Decoded payload exceeds ${MAX_TEXT_BYTES} byte limit`);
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
 * Convert byte array to UTF-8 string
 */
function bytesToUtf8(bytes) {
    if (typeof TextDecoder === 'function') {
        return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    }
    const chunks = [];
    let i = 0;

    while (i < bytes.length) {
        const byte1 = bytes[i++];

        if (byte1 < 0x80) {
            chunks.push(String.fromCharCode(byte1));
        } else if (byte1 >= 0xc2 && byte1 < 0xe0 && i < bytes.length) {
            const byte2 = bytes[i];
            if ((byte2 & 0xc0) !== 0x80) continue;
            i += 1;
            chunks.push(String.fromCharCode(((byte1 & 0x1f) << 6) | (byte2 & 0x3f)));
        } else if (byte1 >= 0xe0 && byte1 < 0xf0 && i + 1 < bytes.length) {
            const byte2 = bytes[i];
            const byte3 = bytes[i + 1];
            if ((byte2 & 0xc0) !== 0x80 || (byte3 & 0xc0) !== 0x80) continue;
            const codePoint = ((byte1 & 0x0f) << 12) | ((byte2 & 0x3f) << 6) | (byte3 & 0x3f);
            if (codePoint < 0x800 || (codePoint >= 0xd800 && codePoint <= 0xdfff)) continue;
            i += 2;
            chunks.push(String.fromCharCode(codePoint));
        } else if (byte1 >= 0xf0 && byte1 <= 0xf4 && i + 2 < bytes.length) {
            const byte2 = bytes[i];
            const byte3 = bytes[i + 1];
            const byte4 = bytes[i + 2];
            if ((byte2 & 0xc0) !== 0x80 || (byte3 & 0xc0) !== 0x80 || (byte4 & 0xc0) !== 0x80) continue;
            const codePoint =
                ((byte1 & 0x07) << 18) |
                ((byte2 & 0x3f) << 12) |
                ((byte3 & 0x3f) << 6) |
                (byte4 & 0x3f);
            if (codePoint < 0x10000 || codePoint > 0x10ffff) continue;
            i += 3;
            const offset = codePoint - 0x10000;
            chunks.push(String.fromCharCode((offset >> 10) + 0xd800, (offset & 0x3ff) + 0xdc00));
        }
    }

    return chunks.join('');
}

if (typeof module !== 'undefined') {
    module.exports = { execute };
}
execute;
