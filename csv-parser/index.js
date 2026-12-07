/**
 * @maitask/csv-parser
 * High-performance CSV parser with advanced features
 *
 * Features:
 * - RFC 4180 compliant CSV parsing
 * - Custom delimiters, quotes, and escape characters
 * - Header detection and custom headers
 * - Data validation and type inference
 * - UTF-8 and Base64 support
 * - Empty row handling
 *
 * @version 0.1.1
 * @author Maitask Team
 * @license MIT
 */

const BASE64_LOOKUP = (() => {
    const table = new Int8Array(128).fill(-1);
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    for (let i = 0; i < chars.length; i += 1) {
        table[chars.charCodeAt(i)] = i;
    }
    return table;
})();

const RE_INTEGER = /^\d+$/;
const RE_NUMBER = /^\d*\.?\d+$/;
const RE_BOOLEAN = /^(?:true|false)$/i;
const RE_DATE = /^\d{4}-\d{2}-\d{2}/;

/**
 * Main execution function for CSV parsing
 * @param {Object} input - Input data with text or base64 content
 * @param {Object} options - Parsing options
 * @param {Object} context - Execution context
 * @returns {Object} Parsed CSV data with validation
 */
function isSafeKey(key) {
    return key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

function execute(input, options = {}, context = {}) {
    try {
        const safeOptions = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
        const config = buildParsingConfig(safeOptions, input);
        const text = ensureTextPayload(input);

        if (!text) {
            return createEmptyResponse(input, config);
        }

        const rawRows = parseCsvContent(text, config);

        if (!rawRows.length) {
            return createEmptyResponse(input, config);
        }

        const { headers, dataRows } = processRowsAndHeaders(rawRows, config);
        const validatedData = validateAndTransformData(dataRows, headers, config);
        const format = detectFormat(config.delimiter);
        const dataTypes = inferColumnTypes(validatedData.rows, headers);

        return {
            success: true,
            parser: 'csv',
            format,
            headers,
            rows: validatedData.rows,
            statistics: {
                format,
                headers,
                totalRows: validatedData.rows.length,
                totalColumns: headers.length,
                sourceRows: rawRows.length,
                skippedRows: rawRows.length - validatedData.rows.length - (config.headers === true ? 1 : 0),
                emptyColumns: headers.filter(h => h.startsWith('column_')).length,
                dataTypes
            },
            metadata: {
                package: '@maitask/csv-parser',
                format,
                headers,
                path: input?.path || null,
                size: input?.size || null,
                extension: input?.extension || detectExtension(input?.path),
                encoding: 'utf-8',
                mimeType: getMimeType(config.delimiter),
                delimiter: config.delimiter,
                quote: config.quote,
                escape: config.escape,
                hasHeaders: config.headers !== false,
                parsedAt: new Date().toISOString(),
                version: '0.1.1'
            }
        };
    } catch (error) {
        return {
            success: false,
            error: {
                message: error.message || 'Unknown CSV parsing error',
                code: 'CSV_PARSE_ERROR',
                type: 'CsvParsingError',
                details: error.details || null
            },
            metadata: {
                package: '@maitask/csv-parser',
                parsedAt: new Date().toISOString(),
                version: '0.1.1'
            }
        };
    }
}

if (typeof module !== "undefined") {
  module.exports = { execute };
}
execute;

/**
 * Build parsing configuration from options and input
 */
function buildParsingConfig(options, input) {
    const extension = (input?.extension || detectExtension(input?.path) || '').toLowerCase();

    return {
        delimiter: options.delimiter || (extension === 'tsv' ? '\t' : ','),
        quote: options.quote || '"',
        escape: options.escape || options.quote || '"',
        skipEmpty: options.skipEmpty !== false,
        trimValues: options.trimValues !== false,
        headers: options.headers !== false ? (Array.isArray(options.headers) ? options.headers : true) : false
    };
}

/**
 * Detect CSV format type
 */
function detectFormat(delimiter) {
    switch (delimiter) {
        case '\t': return 'tsv';
        case ';': return 'csv-semicolon';
        case '|': return 'csv-pipe';
        default: return 'csv';
    }
}

/**
 * Get MIME type for delimiter
 */
function getMimeType(delimiter) {
    return delimiter === '\t' ? 'text/tab-separated-values' : 'text/csv';
}

/**
 * Extract extension from file path
 */
function detectExtension(path) {
    if (!path || typeof path !== 'string') return null;
    const match = path.match(/\.([^.]+)$/);
    return match ? match[1] : null;
}

/**
 * Create empty response for no data
 */
function createEmptyResponse(input, config) {
    const format = detectFormat(config.delimiter);
    return {
        success: true,
        parser: 'csv',
        format,
        headers: [],
        rows: [],
        data: [],
        statistics: {
            format,
            headers: [],
            totalRows: 0,
            totalColumns: 0,
            sourceRows: 0,
            skippedRows: 0,
            emptyColumns: 0,
            dataTypes: {}
        },
        metadata: {
            package: '@maitask/csv-parser',
            format,
            headers: [],
            path: input?.path || null,
            extension: input?.extension || detectExtension(input?.path),
            encoding: 'utf-8',
            mimeType: getMimeType(config.delimiter),
            delimiter: config.delimiter,
            hasHeaders: config.headers !== false,
            parsedAt: new Date().toISOString(),
            version: '0.1.1'
        }
    };
}

function deduplicateHeaders(rawHeaders) {
    const seen = new Set();
    const counts = Object.create(null);
    const out = new Array(rawHeaders.length);
    for (let i = 0; i < rawHeaders.length; i += 1) {
        const base = rawHeaders[i];
        if (!isSafeKey(base)) {
            throw new Error(`Unsafe CSV column header: ${base}`);
        }
        if (!seen.has(base)) {
            seen.add(base);
            counts[base] = 1;
            out[i] = base;
            continue;
        }
        let suffix = (counts[base] || 1) + 1;
        let candidate = `${base}_${suffix}`;
        while (seen.has(candidate) || !isSafeKey(candidate)) {
            suffix += 1;
            candidate = `${base}_${suffix}`;
        }
        counts[base] = suffix;
        seen.add(candidate);
        out[i] = candidate;
    }
    return out;
}

/**
 * Process rows and extract/generate headers
 */
function processRowsAndHeaders(rawRows, config) {
    let headers;
    let dataRows;

    if (Array.isArray(config.headers)) {
        // Custom headers provided
        const baseHeaders = config.headers.map((h, index) => {
            const text = String(h ?? '').trim();
            return text || `column_${index + 1}`;
        });
        headers = deduplicateHeaders(baseHeaders);
        dataRows = rawRows;
    } else if (config.headers === true && rawRows.length > 0) {
        // Use first row as headers
        const headerRow = rawRows[0];
        const baseHeaders = headerRow.map((header, index) => {
            const cleaned = header && typeof header === 'string' ? header.trim() : '';
            return cleaned || `column_${index + 1}`;
        });
        headers = deduplicateHeaders(baseHeaders);
        dataRows = rawRows.slice(1);
    } else {
        // Generate numeric headers without spread stack overflow
        let maxColumns = 0;
        for (let i = 0; i < rawRows.length; i += 1) {
            if (rawRows[i].length > maxColumns) {
                maxColumns = rawRows[i].length;
            }
        }
        headers = Array.from({ length: maxColumns }, (_, i) => `column_${i + 1}`);
        dataRows = rawRows;
    }

    return { headers, dataRows };
}

/**
 * Validate and transform data rows
 */
function validateAndTransformData(dataRows, headers, config) {
    const processedRows = [];
    const colCount = headers.length;
    const sourceOffset = config.headers === true ? 2 : 1;

    for (let rowIndex = 0; rowIndex < dataRows.length; rowIndex += 1) {
        const row = dataRows[rowIndex];

        // Skip empty rows if configured
        if (config.skipEmpty && isEmptyRow(row)) {
            continue;
        }

        const record = Object.create(null);

        // Process each column with direct null-prototype assignment
        for (let colIndex = 0; colIndex < colCount; colIndex += 1) {
            const header = headers[colIndex];
            let value = row[colIndex];

            if (value === undefined || value === null) {
                value = '';
            } else if (typeof value === 'string' && config.trimValues) {
                value = value.trim();
            }

            record[header] = value;
        }

        // Add row metadata
        record.__row = rowIndex + 1;
        record.__sourceRow = rowIndex + sourceOffset;

        processedRows.push(record);
    }

    return { rows: processedRows };
}

/**
 * Check if row is empty
 */
function isEmptyRow(row) {
    if (!row) return true;
    for (let i = 0; i < row.length; i += 1) {
        const cell = row[i];
        if (cell && (typeof cell !== 'string' || cell.trim() !== '')) {
            return false;
        }
    }
    return true;
}

/**
 * Infer data types for columns in a single pass
 */
function inferColumnTypes(rows, headers) {
    const colCount = headers.length;
    const flags = new Uint8Array(colCount);
    const hasValue = new Uint8Array(colCount);
    flags.fill(15); // bit 1: int, bit 2: number, bit 4: boolean, bit 8: date

    for (let r = 0; r < rows.length; r += 1) {
        const row = rows[r];
        if (!row) continue;
        for (let c = 0; c < colCount; c += 1) {
            const header = headers[c];
            const val = row[header];
            if (val === '' || val == null) continue;
            hasValue[c] = 1;
            let f = flags[c];
            if (f === 0) continue;
            const text = typeof val === 'string' ? val : String(val);
            if ((f & 1) && !RE_INTEGER.test(text)) f &= ~1;
            if ((f & 2) && !RE_NUMBER.test(text)) f &= ~2;
            if ((f & 4) && !RE_BOOLEAN.test(text)) f &= ~4;
            if ((f & 8) && !RE_DATE.test(text)) f &= ~8;
            flags[c] = f;
        }
    }

    const types = Object.create(null);
    for (let c = 0; c < colCount; c += 1) {
        const header = headers[c];
        if (!isSafeKey(header)) continue;
        if (!hasValue[c]) {
            types[header] = 'empty';
        } else {
            const f = flags[c];
            if (f & 1) types[header] = 'integer';
            else if (f & 2) types[header] = 'number';
            else if (f & 4) types[header] = 'boolean';
            else if (f & 8) types[header] = 'date';
            else types[header] = 'string';
        }
    }

    return types;
}

/**
 * Parse CSV content with advanced options
 */
function parseCsvContent(text, config) {
    const rows = [];
    let currentRow = [];
    let currentCell = '';
    let inQuotes = false;
    let i = 0;

    while (i < text.length) {
        const char = text[i];
        const nextChar = text[i + 1];

        // Handle quotes
        if (char === config.quote) {
            if (inQuotes) {
                if (nextChar === config.quote) {
                    // Escaped quote
                    currentCell += config.quote;
                    i += 2;
                    continue;
                } else if (nextChar === config.escape && config.escape !== config.quote) {
                    // Escaped character
                    currentCell += nextChar;
                    i += 2;
                    continue;
                } else {
                    // End quote
                    inQuotes = false;
                    i++;
                    continue;
                }
            } else {
                // Start quote
                inQuotes = true;
                i++;
                continue;
            }
        }

        // Handle escape characters (when different from quote)
        if (char === config.escape && config.escape !== config.quote && inQuotes) {
            if (nextChar) {
                currentCell += nextChar;
                i += 2;
                continue;
            }
        }

        // Handle delimiters
        if (char === config.delimiter && !inQuotes) {
            currentRow.push(currentCell);
            currentCell = '';
            i++;
            continue;
        }

        // Handle line breaks
        if ((char === '\n' || char === '\r') && !inQuotes) {
            // Handle CRLF
            if (char === '\r' && nextChar === '\n') {
                i++;
            }

            currentRow.push(currentCell);

            if (!config.skipEmpty || !isEmptyRow(currentRow)) {
                rows.push(currentRow);
            }

            currentRow = [];
            currentCell = '';
            i++;
            continue;
        }

        // Normalize CRLF/CR inside quotes without a separate full-string pass
        if (char === '\r' && inQuotes) {
            currentCell += '\n';
            i += nextChar === '\n' ? 2 : 1;
            continue;
        }

        // Regular character
        currentCell += char;
        i++;
    }

    // Handle final row
    currentRow.push(currentCell);
    if (!config.skipEmpty || !isEmptyRow(currentRow)) {
        rows.push(currentRow);
    }

    return rows;
}

/**
 * Extract text content from input payload
 */
function ensureTextPayload(input) {
    if (!input) {
        return '';
    }

    // Direct text property
    if (typeof input.text === 'string') {
        return input.text;
    }

    // Base64 encoded content
    if (typeof input.base64 === 'string' && input.base64.length > 0) {
        return decodeBase64ToUtf8(input.base64);
    }

    // Handle string input directly
    if (typeof input === 'string') {
        return input;
    }

    return '';
}

/**
 * Decode Base64 to UTF-8 text
 */
function decodeBase64ToUtf8(base64) {
    try {
        const bytes = decodeBase64ToBytes(base64);
        if (typeof TextDecoder === 'function') {
            return new TextDecoder('utf-8').decode(bytes);
        }
        return bytesToUtf8(bytes);
    } catch (error) {
        throw new Error(`Base64 decoding failed: ${error.message}`);
    }
}

/**
 * Decode Base64 string to Uint8Array via O(1) lookup table
 */
function decodeBase64ToBytes(base64) {
    const clean = String(base64).replace(/\s+/g, '');
    const len = clean.length;

    if (len === 0) {
        return new Uint8Array(0);
    }
    if ((len & 3) !== 0) {
        throw new Error('Invalid Base64 string length');
    }

    let pad = 0;
    if (clean.charCodeAt(len - 1) === 61) {
        pad = clean.charCodeAt(len - 2) === 61 ? 2 : 1;
    }

    const outLen = (len >>> 2) * 3 - pad;
    const out = new Uint8Array(outLen);
    let outIdx = 0;

    for (let i = 0; i < len; i += 4) {
        const c1 = clean.charCodeAt(i);
        const c2 = clean.charCodeAt(i + 1);
        const c3 = clean.charCodeAt(i + 2);
        const c4 = clean.charCodeAt(i + 3);
        const enc1 = c1 < 128 ? BASE64_LOOKUP[c1] : -1;
        const enc2 = c2 < 128 ? BASE64_LOOKUP[c2] : -1;
        const isLast = i + 4 === len;
        const enc3 = isLast && pad === 2 && c3 === 61 ? 0 : (c3 < 128 ? BASE64_LOOKUP[c3] : -1);
        const enc4 = isLast && pad >= 1 && c4 === 61 ? 0 : (c4 < 128 ? BASE64_LOOKUP[c4] : -1);

        if (enc1 < 0 || enc2 < 0 || enc3 < 0 || enc4 < 0) {
            throw new Error('Invalid Base64 character');
        }

        const triple = (enc1 << 18) | (enc2 << 12) | (enc3 << 6) | enc4;
        out[outIdx++] = (triple >>> 16) & 0xff;
        if (outIdx < outLen) out[outIdx++] = (triple >>> 8) & 0xff;
        if (outIdx < outLen) out[outIdx++] = triple & 0xff;
    }

    return out;
}

/**
 * Convert byte array to UTF-8 string
 */
function bytesToUtf8(bytes) {
    let result = '';
    let i = 0;

    while (i < bytes.length) {
        const byte1 = bytes[i++];

        if (byte1 < 0x80) {
            // Single-byte character (ASCII)
            result += String.fromCharCode(byte1);
        } else if (byte1 >= 0xC0 && byte1 < 0xE0 && i < bytes.length) {
            // Two-byte character
            const byte2 = bytes[i++];
            result += String.fromCharCode(((byte1 & 0x1F) << 6) | (byte2 & 0x3F));
        } else if (byte1 >= 0xE0 && byte1 < 0xF0 && i + 1 < bytes.length) {
            // Three-byte character
            const byte2 = bytes[i++];
            const byte3 = bytes[i++];
            result += String.fromCharCode(((byte1 & 0x0F) << 12) | ((byte2 & 0x3F) << 6) | (byte3 & 0x3F));
        } else if (byte1 >= 0xF0 && i + 2 < bytes.length) {
            // Four-byte character (surrogate pair)
            const byte2 = bytes[i++];
            const byte3 = bytes[i++];
            const byte4 = bytes[i++];
            const codePoint = ((byte1 & 0x07) << 18) |
                ((byte2 & 0x3F) << 12) |
                ((byte3 & 0x3F) << 6) |
                (byte4 & 0x3F);

            if (codePoint >= 0x10000) {
                const offset = codePoint - 0x10000;
                result += String.fromCharCode((offset >> 10) + 0xD800, (offset & 0x3FF) + 0xDC00);
            } else {
                result += String.fromCharCode(codePoint);
            }
        } else {
            // Invalid UTF-8 sequence, skip
            continue;
        }
    }

    return result;
}
