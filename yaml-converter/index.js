/**
 * @maitask/yaml-converter
 * YAML to JSON bidirectional converter
 *
 * Features:
 * - YAML to JSON conversion
 * - JSON to YAML conversion
 * - Basic YAML parsing (scalars, sequences, mappings)
 * - Indentation control
 * - Type preservation
 *
 * @version 0.1.1
 * @author Maitask Team
 * @license MIT
 */

/**
 * Main execution function
 * @param {Object} input - Input YAML or JSON data
 * @param {Object} options - Conversion options
 * @param {Object} context - Execution context
 * @returns {Object} Conversion results
 */
function execute(input, options = {}, context = {}) {
    try {
        const safeOptions = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
        const direction = safeOptions.direction || 'auto';
        const rawIndent = safeOptions.indent === undefined ? 2 : Number(safeOptions.indent);
        if (!Number.isFinite(rawIndent) || rawIndent < 1 || rawIndent > 16) {
            throw new Error('indent must be a number between 1 and 16');
        }
        const indent = Math.floor(rawIndent);

        let result;
        let detectedDirection;

        if (direction === 'auto') {
            detectedDirection = detectDirection(input);
        } else {
            detectedDirection = direction;
        }

        if (detectedDirection === 'yaml-to-json') {
            const yaml = ensureYaml(input);
            result = yamlToJson(yaml);
        } else if (detectedDirection === 'json-to-yaml') {
            const json = ensureJson(input);
            result = jsonToYaml(json, indent);
        } else {
            throw new Error(`Unknown direction: ${detectedDirection}`);
        }

        return {
            success: true,
            direction: detectedDirection,
            result,
            metadata: {
                timestamp: new Date().toISOString(),
                version: '0.1.1'
            }
        };
    } catch (error) {
        return {
            success: false,
            error: {
                message: error.message || 'Conversion error',
                code: 'CONVERT_ERROR',
                type: error.constructor.name
            },
            metadata: {
                timestamp: new Date().toISOString(),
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
 * Detect conversion direction
 */
function detectDirection(input) {
    if (typeof input === 'string') {
        const trimmed = input.trim();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            return 'json-to-yaml';
        }
        return 'yaml-to-json';
    }

    if (typeof input === 'object' && input !== null) {
        if (input.text && typeof input.text === 'string') {
            return detectDirection(input.text);
        }
        return 'json-to-yaml';
    }

    return 'yaml-to-json';
}

/**
 * Ensure input is YAML string
 */
function ensureYaml(input) {
    if (typeof input === 'string') {
        return input;
    }

    if (input && typeof input.text === 'string') {
        return input.text;
    }

    if (input && typeof input.yaml === 'string') {
        return input.yaml;
    }

    throw new Error('Invalid input: YAML string expected');
}

/**
 * Ensure input is JSON data
 */
function ensureJson(input) {
    if (typeof input === 'string') {
        return JSON.parse(input);
    }

    if (input && input.data !== undefined) {
        return input.data;
    }

    if (input && input.json !== undefined) {
        return input.json;
    }

    return input;
}

const MAX_YAML_DEPTH = 128;

/**
 * Convert YAML to JSON
 */
function yamlToJson(yaml) {
    const lines = String(yaml).replace(/\r\n?/g, '\n').split('\n');
    const result = parseYamlLines(lines, 0, -1, 0);
    return result.value;
}

function stripYamlInlineComment(line) {
    let quote = null;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (quote) {
            if (quote === '"' && ch === '\\') {
                i++;
                continue;
            }
            if (quote === "'" && ch === "'" && line[i + 1] === "'") {
                i++;
                continue;
            }
            if (ch === quote) {
                quote = null;
            }
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (ch === '#' && (i === 0 || line[i - 1] === ' ' || line[i - 1] === '\t')) {
            return line.slice(0, i);
        }
    }
    return line;
}

function findYamlMappingColon(text) {
    let quote = null;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (quote) {
            if (quote === '"' && ch === '\\') {
                i++;
                continue;
            }
            if (quote === "'" && ch === "'" && text[i + 1] === "'") {
                i++;
                continue;
            }
            if (ch === quote) {
                quote = null;
            }
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (ch === ':' && (i === text.length - 1 || text[i + 1] === ' ' || text[i + 1] === '\t')) {
            return i;
        }
    }
    return -1;
}

function parseYamlKey(rawKey) {
    const trimmed = rawKey.trim();
    let key = trimmed;
    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
        key = unescapeDoubleQuoted(trimmed.slice(1, -1));
    } else if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
        key = trimmed.slice(1, -1).replace(/''/g, "'");
    }
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        throw new Error(`Unsafe YAML mapping key: ${key}`);
    }
    return key;
}

function peekNextSignificantLine(lines, startIndex) {
    let i = startIndex;
    while (i < lines.length) {
        const cleaned = stripYamlInlineComment(lines[i]);
        const trimmed = cleaned.trim();
        if (trimmed) {
            return { index: i, indent: cleaned.search(/\S/), trimmed };
        }
        i++;
    }
    return null;
}

/**
 * Parse YAML lines recursively
 */
function parseYamlLines(lines, start, parentIndent, depth = 0) {
    if (depth > MAX_YAML_DEPTH) {
        throw new Error(`YAML nesting exceeds maximum depth (${MAX_YAML_DEPTH})`);
    }

    let i = start;
    let current = null;

    while (i < lines.length) {
        const rawLine = lines[i];
        const cleaned = stripYamlInlineComment(rawLine);
        const trimmed = cleaned.trim();

        if (!trimmed) {
            i++;
            continue;
        }

        const indent = cleaned.search(/\S/);

        if (indent <= parentIndent && parentIndent >= 0) {
            break;
        }

        if (trimmed === '-' || trimmed.startsWith('- ')) {
            if (!current) {
                current = [];
            }

            if (trimmed === '-') {
                const nested = parseYamlLines(lines, i + 1, indent, depth + 1);
                current.push(nested.value);
                i = nested.nextLine;
                continue;
            }

            const itemRest = trimmed.slice(2).trim();
            const colonIndex = findYamlMappingColon(itemRest);

            if (colonIndex > 0) {
                const itemObj = {};
                const key = parseYamlKey(itemRest.slice(0, colonIndex));
                const rawVal = itemRest.slice(colonIndex + 1).trim();
                const keyIndent = cleaned.indexOf('-', indent) + 2;

                if (!rawVal) {
                    const nested = parseYamlLines(lines, i + 1, keyIndent, depth + 1);
                    Object.defineProperty(itemObj, key, { value: nested.value, enumerable: true, writable: true, configurable: true });
                    i = nested.nextLine;
                } else {
                    const parsedVal = parseValue(rawVal);
                    Object.defineProperty(itemObj, key, { value: parsedVal.value, enumerable: true, writable: true, configurable: true });
                    i++;
                }

                const nextSig = peekNextSignificantLine(lines, i);
                if (nextSig && nextSig.indent > indent && !nextSig.trimmed.startsWith('- ') && nextSig.trimmed !== '-') {
                    const siblings = parseYamlLines(lines, nextSig.index, indent, depth + 1);
                    if (siblings.value && typeof siblings.value === 'object' && !Array.isArray(siblings.value)) {
                        for (const siblingKey of Object.keys(siblings.value)) {
                            Object.defineProperty(itemObj, siblingKey, {
                                value: siblings.value[siblingKey],
                                enumerable: true,
                                writable: true,
                                configurable: true
                            });
                        }
                    }
                    i = siblings.nextLine;
                }

                current.push(itemObj);
            } else {
                const parsed = parseValue(itemRest);
                if (parsed.type === 'object') {
                    const nested = parseYamlLines(lines, i + 1, indent, depth + 1);
                    current.push(nested.value);
                    i = nested.nextLine;
                } else {
                    current.push(parsed.value);
                    i++;
                }
            }
        } else {
            const colonIndex = findYamlMappingColon(trimmed);
            if (colonIndex > 0) {
                if (!current) {
                    current = {};
                }

                const key = parseYamlKey(trimmed.slice(0, colonIndex));
                const value = trimmed.slice(colonIndex + 1).trim();

                if (!value) {
                    const nested = parseYamlLines(lines, i + 1, indent, depth + 1);
                    Object.defineProperty(current, key, { value: nested.value, enumerable: true, writable: true, configurable: true });
                    i = nested.nextLine;
                } else {
                    const parsed = parseValue(value);
                    Object.defineProperty(current, key, { value: parsed.value, enumerable: true, writable: true, configurable: true });
                    i++;
                }
            } else {
                i++;
            }
        }
    }

    return { value: current, nextLine: i };
}

function unescapeDoubleQuoted(str) {
    let out = '';
    for (let i = 0; i < str.length; i++) {
        if (str[i] === '\\' && i + 1 < str.length) {
            const next = str[++i];
            switch (next) {
                case 'n': out += '\n'; break;
                case 'r': out += '\r'; break;
                case 't': out += '\t'; break;
                case '"': out += '"'; break;
                case '\\': out += '\\'; break;
                default: out += '\\' + next; break;
            }
        } else {
            out += str[i];
        }
    }
    return out;
}

/**
 * Parse YAML value
 */
function parseValue(value) {
    const trimmed = value.trim();

    if (trimmed === 'null' || trimmed === '~') {
        return { type: 'null', value: null };
    }

    if (trimmed === 'true') {
        return { type: 'boolean', value: true };
    }

    if (trimmed === 'false') {
        return { type: 'boolean', value: false };
    }

    if (trimmed === '[]') {
        return { type: 'array', value: [] };
    }

    if (trimmed === '{}') {
        return { type: 'empty-object', value: {} };
    }

    if (/^-?\d+$/.test(trimmed)) {
        return { type: 'number', value: parseInt(trimmed, 10) };
    }

    if (/^-?\d*\.\d+$/.test(trimmed)) {
        return { type: 'number', value: parseFloat(trimmed) };
    }

    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
        return { type: 'string', value: unescapeDoubleQuoted(trimmed.slice(1, -1)) };
    }

    if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
        return { type: 'string', value: trimmed.slice(1, -1).replace(/''/g, "'") };
    }

    if (trimmed === '') {
        return { type: 'object', value: {} };
    }

    return { type: 'string', value: trimmed };
}

/**
 * Convert JSON to YAML
 */
function jsonToYaml(data, indent = 2) {
    return serializeYaml(data, 0, indent, new WeakSet());
}

function formatYamlKey(key) {
    if (key === '' || needsQuoting(key)) {
        return `"${escapeString(key)}"`;
    }
    return key;
}

/**
 * Serialize data to YAML format
 */
function serializeYaml(data, level, indent, seen = new WeakSet()) {
    if (level > MAX_YAML_DEPTH) {
        throw new Error(`YAML serialization exceeds maximum depth (${MAX_YAML_DEPTH})`);
    }
    const space = ' '.repeat(level * indent);

    if (data === null || data === undefined) {
        return 'null';
    }

    if (typeof data === 'boolean') {
        return String(data);
    }

    if (typeof data === 'number') {
        return String(data);
    }

    if (typeof data === 'string') {
        if (data === '' || needsQuoting(data)) {
            return `"${escapeString(data)}"`;
        }
        return data;
    }

    if (typeof data === 'object') {
        if (seen.has(data)) {
            throw new Error('Cannot serialize circular object reference to YAML');
        }
        seen.add(data);
    }

    try {
        if (Array.isArray(data)) {
            if (data.length === 0) {
                return '[]';
            }

            const items = data.map(item => {
                const value = serializeYaml(item, level + 1, indent, seen);
                if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
                    const itemLines = value.split('\n');
                    const first = itemLines[0].trimStart();
                    const rest = itemLines.slice(1).join('\n');
                    return rest ? `${space}- ${first}\n${rest}` : `${space}- ${first}`;
                }
                return `${space}- ${value}`;
            });

            return items.join('\n');
        }

        if (typeof data === 'object') {
            const keys = Object.keys(data);

            if (keys.length === 0) {
                return '{}';
            }

            const pairs = keys.map(key => {
                const formattedKey = formatYamlKey(key);
                const value = data[key];
                const serialized = serializeYaml(value, level + 1, indent, seen);

                if (typeof value === 'object' && value !== null) {
                    if (Array.isArray(value) && value.length > 0) {
                        return `${space}${formattedKey}:\n${serialized}`;
                    } else if (!Array.isArray(value) && Object.keys(value).length > 0) {
                        return `${space}${formattedKey}:\n${serialized}`;
                    }
                }

                return `${space}${formattedKey}: ${serialized}`;
            });

            return pairs.join('\n');
        }

        return String(data);
    } finally {
        if (typeof data === 'object' && data !== null) {
            seen.delete(data);
        }
    }
}

/**
 * Check if string needs quoting
 */
function needsQuoting(str) {
    if (str === '') {
        return true;
    }

    if (/^(true|false|null|~)$/i.test(str)) {
        return true;
    }

    if (/^-?\d+(\.\d+)?$/.test(str)) {
        return true;
    }

    if (/[:#\[\]{}|>*&!%@`"'\\\n\r\t]/.test(str)) {
        return true;
    }

    if (str === '-' || str.startsWith('- ') || str.startsWith(' ') || str.endsWith(' ')) {
        return true;
    }

    return false;
}

/**
 * Escape string for YAML
 */
function escapeString(str) {
    return str.replace(/\\/g, '\\\\')
              .replace(/"/g, '\\"')
              .replace(/\n/g, '\\n')
              .replace(/\r/g, '\\r')
              .replace(/\t/g, '\\t');
}
