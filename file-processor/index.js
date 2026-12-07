/**
 * @maitask/file-processor
 * Powerful data processing and transformation engine
 *
 * Features:
 * - Data transformation with flexible mapping rules
 * - Advanced filtering with multiple operators
 * - Aggregation operations (sum, count, average, etc.)
 * - Multi-step processing pipelines
 * - Sorting and limiting capabilities
 * - Preprocessing (deduplication, flattening, cleanup)
 *
 * @version 0.1.1
 * @author Maitask Team
 * @license MIT
 */

const PACKAGE_VERSION = '0.1.1';
const MAX_RECURSION_DEPTH = 64;
const MAX_REGEX_LENGTH = 512;
const MAX_PIPELINE_STEPS = 100;
const MAX_FLATTENED_ROWS = 200000;

/**
 * Main execution function for data processing
 * @param {Object|Array|string} input - Input data to process
 * @param {Object} options - Processing configuration
 * @param {Object} context - Execution context
 * @returns {Object} Processing result with transformed data
 */
function execute(input, options, context) {
    try {
        var resolvedOptions = normalizeOptions(options, input, context);
        var operation = String(resolvedOptions.operation || 'transform').toLowerCase();
        var data = normalizeInput(input, 0, new WeakSet());
        var metadata = {
            package: '@maitask/file-processor',
            operation: operation,
            inputCount: data.length,
            steps: [],
            executedAt: new Date().toISOString(),
            version: PACKAGE_VERSION
        };

        var working = data.slice();
        if (resolvedOptions.preprocess) {
            working = applyPreprocess(working, resolvedOptions.preprocess, metadata);
        }

        var result;
        if (resolvedOptions.pipeline && Array.isArray(resolvedOptions.pipeline) && resolvedOptions.pipeline.length > 0) {
            result = runPipeline(working, resolvedOptions.pipeline, metadata);
        } else {
            switch (operation) {
                case 'transform':
                    result = applyTransform(working, resolvedOptions.transformRules || resolvedOptions.transforms || {});
                    break;
                case 'filter':
                    result = applyFilters(working, resolvedOptions.filterRules || resolvedOptions.filters || []);
                    break;
                case 'aggregate':
                    result = applyAggregations(working, resolvedOptions.aggregateRules || resolvedOptions.aggregations || {});
                    break;
                case 'pipeline':
                    result = runPipeline(working, resolvedOptions.steps || [], metadata);
                    break;
                default:
                    throw new Error('Unsupported operation: ' + operation);
            }
        }

        if (resolvedOptions.sort && Array.isArray(result)) {
            result = applySort(result, resolvedOptions.sort);
            metadata.steps.push({ type: 'sort', details: resolvedOptions.sort });
        }

        if (typeof resolvedOptions.limit === 'number' && Number.isFinite(resolvedOptions.limit) && Array.isArray(result)) {
            var safeLimit = Math.max(0, Math.trunc(resolvedOptions.limit));
            result = result.slice(0, safeLimit);
            metadata.steps.push({ type: 'limit', count: safeLimit });
        }

        metadata.outputCount = Array.isArray(result) ? result.length : 1;
        metadata.fields = inferFields(Array.isArray(result) ? result : [result]);

        return {
            success: true,
            data: {
                operation: operation,
                result: result
            },
            metadata: metadata
        };
    } catch (error) {
        return {
            success: false,
            error: {
                message: (error && error.message) || 'File processing failed',
                code: 'FILE_PROCESSOR_ERROR',
                type: (error && error.name) || 'FileProcessorError'
            },
            metadata: {
                package: '@maitask/file-processor',
                executedAt: new Date().toISOString(),
                version: PACKAGE_VERSION
            }
        };
    }
}

function normalizeOptions(options, _input, context) {
    var merged = isPlainObject(options) ? deepClone(options, 0, new WeakSet()) : {};

    if (context && typeof context === 'object') {
        if (isPlainObject(context.defaultOptions)) {
            merged = deepMerge(context.defaultOptions, merged, 0, new WeakSet());
        }
    }

    return merged;
}

function normalizeInput(input, depth, seen) {
    if (depth > MAX_RECURSION_DEPTH) {
        throw new Error('Input nesting exceeds maximum depth of ' + MAX_RECURSION_DEPTH);
    }

    if (input === null || input === undefined) {
        return [];
    }

    if (Array.isArray(input)) {
        if (seen.has(input)) {
            throw new Error('Input contains circular references');
        }
        seen.add(input);
        try {
            return input.map(function (item) {
                return isPlainObject(item) || Array.isArray(item)
                    ? deepClone(item, depth + 1, seen)
                    : item;
            });
        } finally {
            seen.delete(input);
        }
    }

    if (typeof input === 'string') {
        var trimmed = input.trim();
        if (!trimmed) {
            return [];
        }

        try {
            var parsed = JSON.parse(trimmed);
            return normalizeInput(parsed, depth + 1, seen);
        } catch (err) {
            var lines = trimmed.split(/\r?\n/).filter(function (line) { return line.trim().length > 0; });
            return lines.map(function (line, index) {
                return { line: line, index: index };
            });
        }
    }

    if (isPlainObject(input)) {
        if (seen.has(input)) {
            throw new Error('Input contains circular references');
        }
        seen.add(input);
        try {
            if (Object.hasOwn(input, 'rows') && Array.isArray(input.rows)) {
                return normalizeInput(input.rows, depth + 1, seen);
            }
            if (Object.hasOwn(input, 'records') && Array.isArray(input.records)) {
                return normalizeInput(input.records, depth + 1, seen);
            }
            if (Object.hasOwn(input, 'data') && Array.isArray(input.data)) {
                return normalizeInput(input.data, depth + 1, seen);
            }
            return [deepClone(input, depth + 1, new WeakSet())];
        } finally {
            seen.delete(input);
        }
    }

    return [{ value: input }];
}

function applyPreprocess(data, config, metadata) {
    var configList = Array.isArray(config) ? config : [config];
    var working = data.slice();

    for (var i = 0; i < configList.length; i++) {
        var step = configList[i];
        if (!isPlainObject(step)) {
            continue;
        }

        var kind = String(step.type || step.name || '').toLowerCase();
        if (kind === 'deduplicate' || kind === 'dedupe') {
            var seen = Object.create(null);
            var keys = Array.isArray(step.keys) ? step.keys : (step.key ? [step.key] : []);
            var unique = [];
            for (var j = 0; j < working.length; j++) {
                var item = working[j];
                var signature = keys.length > 0
                    ? JSON.stringify(keys.map(function (key) { return stringifySafe(getByPath(item, key)); }))
                    : stringifySafe(item);
                if (!Object.hasOwn(seen, signature)) {
                    seen[signature] = true;
                    unique.push(item);
                }
            }
            working = unique;
            metadata.steps.push({ type: 'deduplicate', keys: keys });
        } else if (kind === 'remove_empty' || kind === 'compact') {
            working = working.filter(function (item) {
                if (item === null || item === undefined) {
                    return false;
                }
                if (!isPlainObject(item)) {
                    return true;
                }
                var keys = Object.keys(item);
                for (var k = 0; k < keys.length; k++) {
                    var value = item[keys[k]];
                    if (value !== null && value !== undefined && String(value).trim() !== '') {
                        return true;
                    }
                }
                return false;
            });
            metadata.steps.push({ type: 'remove_empty' });
        } else if (kind === 'flatten') {
            var field = step.field || step.path;
            var flattened = [];
            for (var m = 0; m < working.length; m++) {
                var row = working[m];
                var nestedValues = field ? getByPath(row, field) : row;
                if (Array.isArray(nestedValues)) {
                    if (flattened.length + nestedValues.length > MAX_FLATTENED_ROWS) {
                        throw new Error('Flattened row count exceeds maximum limit of ' + MAX_FLATTENED_ROWS);
                    }
                    for (var n = 0; n < nestedValues.length; n++) {
                        var merged = deepClone(row, 0, new WeakSet());
                        if (field) {
                            setByPath(merged, field, nestedValues[n]);
                        }
                        flattened.push(merged);
                    }
                } else {
                    if (flattened.length + 1 > MAX_FLATTENED_ROWS) {
                        throw new Error('Flattened row count exceeds maximum limit of ' + MAX_FLATTENED_ROWS);
                    }
                    flattened.push(row);
                }
            }
            working = flattened;
            metadata.steps.push({ type: 'flatten', field: field });
        }
    }

    return working;
}

function runPipeline(data, steps, metadata) {
    if (!Array.isArray(steps)) {
        return data.slice();
    }
    if (steps.length > MAX_PIPELINE_STEPS) {
        throw new Error('Pipeline step count exceeds maximum limit of ' + MAX_PIPELINE_STEPS);
    }

    var current = data.slice();
    for (var i = 0; i < steps.length; i++) {
        var step = steps[i];
        if (!isPlainObject(step)) {
            continue;
        }

        var type = String(step.type || '').toLowerCase();
        if (!type && step.transformRules) {
            type = 'transform';
        }

        if (type === 'transform') {
            current = applyTransform(current, step.rules || step.transformRules || step.config || step);
        } else if (type === 'filter') {
            current = applyFilters(current, step.rules || step.conditions || step.filterRules || step);
        } else if (type === 'aggregate') {
            current = applyAggregations(current, step.rules || step.aggregateRules || step);
        } else if (type === 'sort') {
            current = applySort(current, step.by || step.fields || step);
        } else if (type === 'limit') {
            var count = typeof step.count === 'number' ? step.count : step.limit;
            if (typeof count === 'number' && Number.isFinite(count) && Array.isArray(current)) {
                current = current.slice(0, Math.max(0, Math.trunc(count)));
            }
        } else if (type === 'map') {
            current = applyTransform(current, { fields: step.fields || [] });
        }

        metadata.steps.push({ type: type || 'unknown', details: step });
    }
    return current;
}

function applyTransform(data, rules) {
    if (!Array.isArray(data) || data.length === 0) {
        return [];
    }

    if (!rules) {
        return data.map(function (item) { return deepClone(item, 0, new WeakSet()); });
    }

    if (Array.isArray(rules.fields)) {
        return data.map(function (item) {
            return buildTransformedRecord(item, rules.fields, rules.defaults || {});
        });
    }

    if (isPlainObject(rules)) {
        var keys = Object.keys(rules);
        return data.map(function (item) {
            var record = {};
            for (var i = 0; i < keys.length; i++) {
                var targetKey = keys[i];
                if (!isSafeKey(targetKey)) {
                    throw new Error('Unsafe transform key: ' + targetKey);
                }
                var descriptor = rules[targetKey];
                Object.defineProperty(record, targetKey, {
                    value: resolveRuleValue(item, descriptor, targetKey),
                    enumerable: true,
                    writable: true,
                    configurable: true
                });
            }
            return record;
        });
    }

    return data.map(function (item) { return deepClone(item, 0, new WeakSet()); });
}

function buildTransformedRecord(item, fields, defaults) {
    var output = {};
    for (var i = 0; i < fields.length; i++) {
        var spec = fields[i];
        if (!isPlainObject(spec)) {
            continue;
        }
        var target = spec.to || spec.as || spec.name;
        if (typeof target !== 'string' || !target) {
            continue;
        }
        if (!isSafeKey(target)) {
            throw new Error('Unsafe transform target field: ' + target);
        }
        var value = resolveRuleValue(item, spec, target);
        if ((value === undefined || value === null || value === '') && Object.hasOwn(spec, 'default')) {
            value = spec.default;
        }
        Object.defineProperty(output, target, {
            value: value,
            enumerable: true,
            writable: true,
            configurable: true
        });
    }

    if (isPlainObject(defaults)) {
        var defaultKeys = Object.keys(defaults);
        for (var j = 0; j < defaultKeys.length; j++) {
            var key = defaultKeys[j];
            if (!isSafeKey(key)) continue;
            if (!Object.hasOwn(output, key)) {
                Object.defineProperty(output, key, {
                    value: defaults[key],
                    enumerable: true,
                    writable: true,
                    configurable: true
                });
            }
        }
    }

    return output;
}

function resolveRuleValue(item, descriptor, fallbackKey) {
    if (descriptor === null || descriptor === undefined) {
        return undefined;
    }

    if (typeof descriptor === 'string') {
        return getByPath(item, descriptor);
    }

    if (typeof descriptor === 'function') {
        return undefined;
    }

    if (!isPlainObject(descriptor)) {
        return descriptor;
    }

    var sourcePath = descriptor.from || descriptor.field || descriptor.path || fallbackKey;
    var value;

    if (Object.hasOwn(descriptor, 'value')) {
        value = descriptor.value;
    } else if (Object.hasOwn(descriptor, 'constant')) {
        value = descriptor.constant;
    } else if (descriptor.template) {
        value = interpolateTemplate(descriptor.template, item);
    } else if (descriptor.compute) {
        value = computeDynamicValue(item, descriptor.compute);
    } else {
        value = getByPath(item, sourcePath);
    }

    if ((value === undefined || value === null || value === '') && Object.hasOwn(descriptor, 'default')) {
        value = descriptor.default;
    }

    value = applyTypeConversion(value, descriptor.type, descriptor);
    value = applyValueTransforms(value, descriptor);

    return value;
}

function computeDynamicValue(item, config) {
    if (!isPlainObject(config)) {
        return undefined;
    }

    var op = String(config.op || config.operation || '').toLowerCase();
    if (op === 'concat') {
        var fields = Array.isArray(config.fields) ? config.fields : [];
        var parts = [];
        for (var i = 0; i < fields.length; i++) {
            var part = getByPath(item, fields[i]);
            if (part !== null && part !== undefined) {
                parts.push(String(part));
            }
        }
        var separator = config.separator !== undefined ? String(config.separator) : '';
        return parts.join(separator);
    }

    if (op === 'sum' || op === 'avg' || op === 'average') {
        var values = [];
        var fieldList = Array.isArray(config.fields) ? config.fields : (config.field ? [config.field] : []);
        for (var j = 0; j < fieldList.length; j++) {
            var numeric = toNumber(getByPath(item, fieldList[j]));
            if (!isNaN(numeric)) {
                values.push(numeric);
            }
        }
        if (values.length === 0) {
            return undefined;
        }
        var total = 0;
        for (var k = 0; k < values.length; k++) {
            total += values[k];
        }
        if (op === 'avg' || op === 'average') {
            return total / values.length;
        }
        return total;
    }

    if (op === 'coalesce') {
        var paths = Array.isArray(config.fields) ? config.fields : [];
        for (var m = 0; m < paths.length; m++) {
            var candidate = getByPath(item, paths[m]);
            if (candidate !== undefined && candidate !== null && candidate !== '') {
                return candidate;
            }
        }
        return config.defaultValue;
    }

    if (op === 'length') {
        var targetValue = getByPath(item, config.field || config.path);
        if (typeof targetValue === 'string' || Array.isArray(targetValue)) {
            return targetValue.length;
        }
        if (isPlainObject(targetValue)) {
            return Object.keys(targetValue).length;
        }
        return 0;
    }

    if (op === 'map' && isPlainObject(config.map)) {
        var keyValue = getByPath(item, config.field || config.path);
        var mapKey = stringifySafe(keyValue);
        if (isSafeKey(mapKey) && Object.hasOwn(config.map, mapKey)) {
            return config.map[mapKey];
        }
        return config.defaultValue;
    }

    return undefined;
}

function applyTypeConversion(value, type, descriptor) {
    if (!type) {
        return value;
    }
    var targetType = String(type).toLowerCase();

    if (targetType === 'string') {
        if (value === null || value === undefined) {
            return '';
        }
        return String(value);
    }

    if (targetType === 'number') {
        var numeric = toNumber(value);
        if (isNaN(numeric)) {
            return descriptor && Object.hasOwn(descriptor, 'defaultNumber') ? descriptor.defaultNumber : undefined;
        }
        return numeric;
    }

    if (targetType === 'boolean') {
        if (typeof value === 'boolean') {
            return value;
        }
        if (typeof value === 'string') {
            var lower = value.toLowerCase();
            if (lower === 'true' || lower === 'yes' || lower === '1') {
                return true;
            }
            if (lower === 'false' || lower === 'no' || lower === '0') {
                return false;
            }
        }
        if (typeof value === 'number') {
            return value !== 0 && !isNaN(value);
        }
        return Boolean(value);
    }

    if (targetType === 'date') {
        if (value === null || value === undefined || value === '') {
            return null;
        }
        var date = new Date(value);
        if (isNaN(date.getTime())) {
            return null;
        }
        if (descriptor && descriptor.format === 'timestamp') {
            return date.getTime();
        }
        if (descriptor && descriptor.format === 'date') {
            return date.toISOString().split('T')[0];
        }
        return date.toISOString();
    }

    if (targetType === 'array') {
        if (Array.isArray(value)) {
            return value;
        }
        if (value === null || value === undefined) {
            return [];
        }
        if (typeof value === 'string' && descriptor && descriptor.delimiter) {
            return value.split(descriptor.delimiter).map(function (item) { return item.trim(); });
        }
        return [value];
    }

    return value;
}

function applyValueTransforms(value, descriptor) {
    if (!descriptor || value === null || value === undefined) {
        return value;
    }

    var transforms = descriptor.transform || descriptor.transforms;
    if (typeof transforms === 'string') {
        transforms = [transforms];
    }

    if (Array.isArray(transforms)) {
        for (var i = 0; i < transforms.length; i++) {
            var action = String(transforms[i]).toLowerCase();
            if (action === 'uppercase' && typeof value === 'string') {
                value = value.toUpperCase();
            } else if (action === 'lowercase' && typeof value === 'string') {
                value = value.toLowerCase();
            } else if (action === 'trim' && typeof value === 'string') {
                value = value.trim();
            } else if (action === 'slug' && typeof value === 'string') {
                value = value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
            }
        }
    }

    if (typeof descriptor.multiplier === 'number' && Number.isFinite(descriptor.multiplier) && typeof value === 'number') {
        value = value * descriptor.multiplier;
    }

    if (
        (descriptor.round === true || (typeof descriptor.round === 'number' && Number.isFinite(descriptor.round))) &&
        typeof value === 'number'
    ) {
        var precision = typeof descriptor.round === 'number' ? clampPrecision(descriptor.round) : 0;
        var factor = Math.pow(10, precision);
        value = Math.round(value * factor) / factor;
    }

    if (descriptor.split && typeof value === 'string') {
        var delimiter = descriptor.split === true ? ',' : descriptor.split;
        value = value.split(delimiter).map(function (item) { return item.trim(); });
    }

    if (descriptor.join && Array.isArray(value)) {
        value = value.join(descriptor.join === true ? ',' : descriptor.join);
    }

    return value;
}

function clampPrecision(value) {
    return Math.min(Math.max(Math.trunc(value), 0), 15);
}

function applyFilters(data, rules) {
    if (!Array.isArray(data) || data.length === 0) {
        return [];
    }

    if (!rules) {
        return data.slice();
    }

    var normalized = normalizeFilterRules(rules);
    if (normalized.length === 0) {
        return data.slice();
    }

    var filterCache = {
        regexes: new Map(),
        sets: new WeakMap()
    };

    return data.filter(function (item) {
        for (var i = 0; i < normalized.length; i++) {
            if (!evaluateFilterRule(item, normalized[i], filterCache, 0, new WeakSet())) {
                return false;
            }
        }
        return true;
    });
}

function normalizeFilterRules(rules) {
    if (Array.isArray(rules)) {
        return rules;
    }

    if (isPlainObject(rules)) {
        var entries = [];
        var keys = Object.keys(rules);
        for (var i = 0; i < keys.length; i++) {
            var key = keys[i];
            if (!isSafeKey(key)) continue;
            var value = rules[key];
            if (isPlainObject(value) && Object.hasOwn(value, 'operator')) {
                var clone = deepClone(value, 0, new WeakSet());
                clone.field = clone.field || key;
                entries.push(clone);
            } else {
                entries.push({ field: key, operator: 'eq', value: value });
            }
        }
        return entries;
    }

    return [];
}

function compileSafeFilterRegex(pattern, rawFlags, cache) {
    var source = typeof pattern === 'string' ? pattern : String(pattern);
    if (source.length > MAX_REGEX_LENGTH) {
        throw new Error('Filter regex exceeds maximum length of ' + MAX_REGEX_LENGTH);
    }
    if (isPotentiallyUnsafeRegex(source)) {
        throw new Error('Filter regex contains unsafe nested quantifiers');
    }
    var flags = sanitizeRegexFlags(rawFlags === undefined ? 'i' : String(rawFlags));
    var cacheKey = source + '\0' + flags;
    if (cache && cache.regexes.has(cacheKey)) {
        return cache.regexes.get(cacheKey);
    }
    var compiled = new RegExp(source, flags);
    if (cache) {
        cache.regexes.set(cacheKey, compiled);
    }
    return compiled;
}

function sanitizeRegexFlags(rawFlags) {
    var allowed = '';
    var seen = Object.create(null);
    for (var i = 0; i < rawFlags.length; i++) {
        var ch = rawFlags[i];
        if ((ch === 'i' || ch === 'm' || ch === 's' || ch === 'u') && !seen[ch]) {
            seen[ch] = true;
            allowed += ch;
        }
    }
    return allowed;
}

function isPotentiallyUnsafeRegex(pattern) {
    // Detect nested quantifiers like (a+)+, ([a-z]*)*, (a|aa)+, (.+){2,}
    var groupStack = [];
    var inCharClass = false;
    for (var i = 0; i < pattern.length; i++) {
        var ch = pattern[i];
        if (ch === '\\') {
            i++;
            continue;
        }
        if (inCharClass) {
            if (ch === ']') inCharClass = false;
            continue;
        }
        if (ch === '[') {
            inCharClass = true;
            continue;
        }
        if (ch === '(') {
            groupStack.push({ hasQuantifier: false, hasAlternation: false });
            continue;
        }
        if (ch === ')') {
            var finished = groupStack.pop();
            if (!finished) continue;
            var next = pattern[i + 1];
            var groupRepeated = next === '+' || next === '*' || next === '{';
            if (groupRepeated && (finished.hasQuantifier || finished.hasAlternation)) {
                return true;
            }
            if (groupStack.length > 0 && (finished.hasQuantifier || groupRepeated)) {
                groupStack[groupStack.length - 1].hasQuantifier = true;
            }
            continue;
        }
        if (ch === '|' && groupStack.length > 0) {
            groupStack[groupStack.length - 1].hasAlternation = true;
            continue;
        }
        if ((ch === '+' || ch === '*' || ch === '{') && groupStack.length > 0) {
            groupStack[groupStack.length - 1].hasQuantifier = true;
        }
    }
    return false;
}

function evaluateFilterRule(item, rule, filterCache, depth, seenRules) {
    if (depth > MAX_RECURSION_DEPTH) {
        throw new Error('Filter rule nesting exceeds maximum depth of ' + MAX_RECURSION_DEPTH);
    }
    if (!isPlainObject(rule)) {
        return true;
    }
    if (seenRules.has(rule)) {
        throw new Error('Filter rules contain circular references');
    }

    seenRules.add(rule);
    try {
        if (Array.isArray(rule.any)) {
            for (var i = 0; i < rule.any.length; i++) {
                if (evaluateFilterRule(item, rule.any[i], filterCache, depth + 1, seenRules)) {
                    return true;
                }
            }
            return false;
        }

        if (Array.isArray(rule.all)) {
            for (var j = 0; j < rule.all.length; j++) {
                if (!evaluateFilterRule(item, rule.all[j], filterCache, depth + 1, seenRules)) {
                    return false;
                }
            }
            return true;
        }

        if (rule.not) {
            return !evaluateFilterRule(item, rule.not, filterCache, depth + 1, seenRules);
        }

        var field = rule.field || rule.key;
        var operator = String(rule.operator || 'eq').toLowerCase();
        var expected = rule.value;
        var actual = getByPath(item, field);

        if (operator === 'eq' || operator === '===' || operator === 'equals') {
            return stringifySafe(actual) === stringifySafe(expected);
        }

        if (operator === 'neq' || operator === '!=' || operator === 'not_equals') {
            return stringifySafe(actual) !== stringifySafe(expected);
        }

        if (operator === 'exists') {
            return actual !== undefined && actual !== null;
        }

        if (operator === 'missing') {
            return actual === undefined || actual === null;
        }

        if (operator === 'gt' || operator === 'greater_than') {
            return toNumber(actual) > toNumber(expected);
        }

        if (operator === 'gte' || operator === 'greater_or_equal') {
            return toNumber(actual) >= toNumber(expected);
        }

        if (operator === 'lt' || operator === 'less_than') {
            return toNumber(actual) < toNumber(expected);
        }

        if (operator === 'lte' || operator === 'less_or_equal') {
            return toNumber(actual) <= toNumber(expected);
        }

        if (operator === 'contains') {
            if (typeof actual === 'string') {
                return actual.indexOf(String(expected)) !== -1;
            }
            if (Array.isArray(actual)) {
                return indexOfValue(actual, expected) !== -1;
            }
            return false;
        }

        if (operator === 'not_contains') {
            return !evaluateFilterRule(item, { field: field, operator: 'contains', value: expected }, filterCache, depth + 1, seenRules);
        }

        if (operator === 'starts_with') {
            return typeof actual === 'string' && actual.startsWith(String(expected));
        }

        if (operator === 'ends_with') {
            return typeof actual === 'string' && actual.endsWith(String(expected));
        }

        if (operator === 'in') {
            var list = Array.isArray(expected) ? expected : [expected];
            if (filterCache && Array.isArray(expected)) {
                var valueSet = filterCache.sets.get(expected);
                if (!valueSet) {
                    valueSet = new Set();
                    for (var idx = 0; idx < list.length; idx++) {
                        valueSet.add(stringifySafe(list[idx]));
                    }
                    filterCache.sets.set(expected, valueSet);
                }
                return valueSet.has(stringifySafe(actual));
            }
            return indexOfValue(list, actual) !== -1;
        }

        if (operator === 'not_in') {
            return !evaluateFilterRule(item, { field: field, operator: 'in', value: expected }, filterCache, depth + 1, seenRules);
        }

        if (operator === 'between') {
            var min = rule.min !== undefined ? rule.min : (Array.isArray(expected) ? expected[0] : undefined);
            var max = rule.max !== undefined ? rule.max : (Array.isArray(expected) ? expected[1] : undefined);
            var numeric = toNumber(actual);
            if (isNaN(numeric)) {
                return false;
            }
            if (min !== undefined) {
                var minNum = toNumber(min);
                if (isNaN(minNum) || numeric < minNum) {
                    return false;
                }
            }
            if (max !== undefined) {
                var maxNum = toNumber(max);
                if (isNaN(maxNum) || numeric > maxNum) {
                    return false;
                }
            }
            return true;
        }

        if (operator === 'regex' || operator === 'matches') {
            if (actual === null || actual === undefined) {
                return false;
            }
            var regex = compileSafeFilterRegex(expected, rule.flags, filterCache);
            return regex.test(String(actual));
        }

        return true;
    } finally {
        seenRules.delete(rule);
    }
}

function applyAggregations(data, rules) {
    if (!Array.isArray(data) || data.length === 0) {
        return [];
    }

    var config = normalizeAggregationRules(rules);
    if (config.metrics.length === 0) {
        throw new Error('No aggregation metrics specified');
    }

    if (config.groupBy.length === 0) {
        return computeAggregateForGroup(data, config.metrics);
    }

    var groups = Object.create(null);
    for (var i = 0; i < data.length; i++) {
        var row = data[i];
        var keyValues = [];
        var keyParts = [];
        for (var g = 0; g < config.groupBy.length; g++) {
            var rawKeyVal = getByPath(row, config.groupBy[g]);
            keyValues.push(rawKeyVal);
            keyParts.push(typeof rawKeyVal + ':' + stringifySafe(rawKeyVal));
        }
        var signature = JSON.stringify(keyParts);
        if (!Object.hasOwn(groups, signature)) {
            groups[signature] = { rows: [], keyValues: keyValues };
        }
        groups[signature].rows.push(row);
    }

    var result = [];
    var groupKeys = Object.keys(groups);
    for (var k = 0; k < groupKeys.length; k++) {
        var group = groups[groupKeys[k]];
        var record = Object.create(null);
        for (var idx = 0; idx < config.groupBy.length; idx++) {
            var groupField = config.groupBy[idx];
            if (typeof groupField !== 'string' || !isSafeKey(groupField)) continue;
            var groupVal = group.keyValues[idx];
            record[groupField] = groupVal === undefined ? '' : groupVal;
        }
        var metricsResult = computeAggregateForGroup(group.rows, config.metrics);
        mergeObjects(record, metricsResult);
        result.push(record);
    }

    if (config.sort) {
        result = applySort(result, config.sort);
    }

    return result;
}

function normalizeAggregationRules(rules) {
    var config = { groupBy: [], metrics: [], sort: null };

    if (!rules) {
        config.metrics.push({ op: 'count', as: 'count' });
        return config;
    }

    if (Array.isArray(rules.metrics) || Array.isArray(rules.groupBy)) {
        config.groupBy = Array.isArray(rules.groupBy) ? rules.groupBy.slice() : [];
        if (Array.isArray(rules.metrics)) {
            for (var i = 0; i < rules.metrics.length; i++) {
                var metric = normalizeMetric(rules.metrics[i]);
                if (metric) {
                    config.metrics.push(metric);
                }
            }
        }
        if (rules.sort) {
            config.sort = rules.sort;
        }
    }

    if (isPlainObject(rules)) {
        if (Array.isArray(rules.groupBy)) {
            config.groupBy = rules.groupBy.slice();
        }
        var keys = Object.keys(rules);
        for (var k = 0; k < keys.length; k++) {
            var key = keys[k];
            if (key === 'groupBy' || key === 'sort' || key === 'type' || key === 'metrics') {
                continue;
            }
            if (!isSafeKey(key)) continue;
            var metricDescriptor = normalizeMetric(rules[key], key);
            if (metricDescriptor) {
                config.metrics.push(metricDescriptor);
            }
        }
        if (rules.sort) {
            config.sort = rules.sort;
        }
    }

    if (config.metrics.length === 0) {
        config.metrics.push({ op: 'count', as: 'count' });
    }

    return config;
}

function normalizeMetric(metric, fallbackName) {
    if (!metric && fallbackName) {
        return { op: 'count', as: fallbackName };
    }

    if (typeof metric === 'string') {
        var parts = metric.split(':');
        if (parts.length === 2) {
            return { op: parts[0], field: parts[1], as: fallbackName || parts[0] + '_' + parts[1] };
        }
        return { op: metric, field: fallbackName, as: fallbackName || metric };
    }

    if (isPlainObject(metric)) {
        return {
            op: String(metric.op || metric.operator || 'count').toLowerCase(),
            field: metric.field || metric.path,
            as: metric.as || metric.name || fallbackName || metric.op,
            precision: metric.precision,
            multiplier: metric.multiplier
        };
    }

    return null;
}

function computeAggregateForGroup(rows, metrics) {
    var result = Object.create(null);

    for (var i = 0; i < metrics.length; i++) {
        var metric = metrics[i];
        var op = metric.op || 'count';
        var values = [];
        if (metric.field) {
            for (var j = 0; j < rows.length; j++) {
                values.push(getByPath(rows[j], metric.field));
            }
        } else {
            values = rows.slice();
        }

        var computed = computeMetric(op, values, rows.length);
        if (typeof metric.multiplier === 'number' && Number.isFinite(metric.multiplier) && typeof computed === 'number') {
            computed = computed * metric.multiplier;
        }
        if (typeof metric.precision === 'number' && Number.isFinite(metric.precision) && typeof computed === 'number') {
            var factor = Math.pow(10, clampPrecision(metric.precision));
            computed = Math.round(computed * factor) / factor;
        }
        var metricKey = metric.as || op;
        if (typeof metricKey !== 'string' || !isSafeKey(metricKey)) continue;
        result[metricKey] = computed;
    }

    return result;
}

function computeMetric(op, values, totalCount) {
    var operation = String(op || 'count').toLowerCase();

    if (operation === 'count') {
        return totalCount;
    }

    if (operation === 'count_distinct' || operation === 'distinct') {
        var seen = Object.create(null);
        var unique = 0;
        for (var i = 0; i < values.length; i++) {
            var key = typeof values[i] + ':' + stringifySafe(values[i]);
            if (!Object.hasOwn(seen, key)) {
                seen[key] = true;
                unique++;
            }
        }
        return unique;
    }

    var numeric = [];
    for (var j = 0; j < values.length; j++) {
        var num = toNumber(values[j]);
        if (!isNaN(num)) {
            numeric.push(num);
        }
    }

    if (numeric.length === 0) {
        return null;
    }

    if (operation === 'sum' || operation === 'avg' || operation === 'average') {
        var total = 0;
        for (var k = 0; k < numeric.length; k++) {
            total += numeric[k];
        }
        return operation === 'sum' ? total : total / numeric.length;
    }

    if (operation === 'min') {
        var minValue = numeric[0];
        for (var m = 1; m < numeric.length; m++) {
            if (numeric[m] < minValue) {
                minValue = numeric[m];
            }
        }
        return minValue;
    }

    if (operation === 'max') {
        var maxValue = numeric[0];
        for (var n = 1; n < numeric.length; n++) {
            if (numeric[n] > maxValue) {
                maxValue = numeric[n];
            }
        }
        return maxValue;
    }

    if (operation === 'median') {
        var sorted = numeric.slice().sort(function (a, b) { return a - b; });
        var mid = Math.floor(sorted.length / 2);
        if (sorted.length % 2 === 0) {
            return (sorted[mid - 1] + sorted[mid]) / 2;
        }
        return sorted[mid];
    }

    return null;
}

function applySort(data, sortConfig) {
    if (!Array.isArray(data) || data.length === 0) {
        return data;
    }

    var criteria = Array.isArray(sortConfig) ? sortConfig : [sortConfig];
    var normalized = [];
    for (var i = 0; i < criteria.length; i++) {
        var rule = criteria[i];
        if (typeof rule === 'string') {
            normalized.push({ field: rule, direction: 'asc' });
        } else if (isPlainObject(rule)) {
            normalized.push({
                field: rule.field || rule.by,
                direction: String(rule.direction || rule.order || 'asc').toLowerCase()
            });
        }
    }

    if (normalized.length === 0) {
        return data;
    }

    var sorted = data.slice();
    sorted.sort(function (a, b) {
        for (var idx = 0; idx < normalized.length; idx++) {
            var spec = normalized[idx];
            var left = getByPath(a, spec.field);
            var right = getByPath(b, spec.field);
            var cmp = compareValues(left, right);
            if (cmp !== 0) {
                return spec.direction === 'desc' ? -cmp : cmp;
            }
        }
        return 0;
    });

    return sorted;
}

function compareValues(left, right) {
    if (typeof left === 'number' && typeof right === 'number' && !isNaN(left) && !isNaN(right)) {
        return left < right ? -1 : (left > right ? 1 : 0);
    }
    if (left instanceof Date && right instanceof Date) {
        var lt = left.getTime();
        var rt = right.getTime();
        if (!isNaN(lt) && !isNaN(rt)) {
            return lt < rt ? -1 : (lt > rt ? 1 : 0);
        }
    }
    var lhs = stringifySortable(left);
    var rhs = stringifySortable(right);
    if (lhs < rhs) return -1;
    if (lhs > rhs) return 1;
    return 0;
}

function inferFields(data) {
    var set = Object.create(null);
    for (var i = 0; i < data.length; i++) {
        var item = data[i];
        if (!isPlainObject(item)) {
            continue;
        }
        var keys = Object.keys(item);
        for (var k = 0; k < keys.length; k++) {
            var key = keys[k];
            if (isSafeKey(key)) {
                set[key] = true;
            }
        }
    }
    return Object.keys(set);
}

function interpolateTemplate(template, item) {
    return String(template).replace(/\{\{\s*([^}\s]+)\s*\}\}/g, function (_, path) {
        var value = getByPath(item, path);
        return value === undefined || value === null ? '' : String(value);
    });
}

function getByPath(obj, path) {
    if (typeof path !== 'string' || !path || obj === null || obj === undefined) {
        return undefined;
    }

    if (path.indexOf('.') === -1) {
        if (!isSafeKey(path) || !Object.hasOwn(obj, path)) {
            return undefined;
        }
        return obj[path];
    }

    var segments = path.split('.');
    if (segments.length > MAX_RECURSION_DEPTH) {
        throw new Error('Field path depth exceeds maximum limit of ' + MAX_RECURSION_DEPTH);
    }
    var current = obj;
    for (var i = 0; i < segments.length; i++) {
        var seg = segments[i];
        if (current === null || current === undefined || !isSafeKey(seg) || !Object.hasOwn(current, seg)) {
            return undefined;
        }
        current = current[seg];
    }
    return current;
}

function isSafeKey(key) {
    return key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

function setByPath(obj, path, value) {
    if (typeof path !== 'string' || !path) {
        return;
    }
    var segments = path.split('.');
    if (segments.length > MAX_RECURSION_DEPTH) {
        throw new Error('Field path depth exceeds maximum limit of ' + MAX_RECURSION_DEPTH);
    }
    var current = obj;
    for (var i = 0; i < segments.length - 1; i++) {
        var key = segments[i];
        if (!isSafeKey(key)) {
            throw new Error('Unsafe path key: ' + key);
        }
        if (!Object.hasOwn(current, key) || !current[key] || typeof current[key] !== 'object') {
            Object.defineProperty(current, key, { value: {}, enumerable: true, writable: true, configurable: true });
        }
        current = current[key];
    }
    var lastKey = segments[segments.length - 1];
    if (!isSafeKey(lastKey)) {
        throw new Error('Unsafe path key: ' + lastKey);
    }
    Object.defineProperty(current, lastKey, { value: value, enumerable: true, writable: true, configurable: true });
}

function deepClone(value, depth, seen) {
    if (depth > MAX_RECURSION_DEPTH) {
        throw new Error('Data nesting exceeds maximum depth of ' + MAX_RECURSION_DEPTH);
    }
    if (Array.isArray(value)) {
        if (seen.has(value)) {
            throw new Error('Input contains circular references');
        }
        seen.add(value);
        try {
            var arrClone = new Array(value.length);
            for (var a = 0; a < value.length; a++) {
                arrClone[a] = deepClone(value[a], depth + 1, seen);
            }
            return arrClone;
        } finally {
            seen.delete(value);
        }
    }
    if (isPlainObject(value)) {
        if (seen.has(value)) {
            throw new Error('Input contains circular references');
        }
        seen.add(value);
        try {
            var clone = {};
            var keys = Object.keys(value);
            for (var i = 0; i < keys.length; i++) {
                var key = keys[i];
                if (!isSafeKey(key)) continue;
                Object.defineProperty(clone, key, {
                    value: deepClone(value[key], depth + 1, seen),
                    enumerable: true,
                    writable: true,
                    configurable: true
                });
            }
            return clone;
        } finally {
            seen.delete(value);
        }
    }
    return value;
}

function deepMerge(target, source, depth, seen) {
    if (depth > MAX_RECURSION_DEPTH) {
        throw new Error('Options nesting exceeds maximum depth of ' + MAX_RECURSION_DEPTH);
    }
    var output = deepClone(target, depth, new WeakSet());
    if (!isPlainObject(source)) {
        return output;
    }
    if (seen.has(source)) {
        throw new Error('Options contain circular references');
    }
    seen.add(source);
    try {
        var keys = Object.keys(source);
        for (var i = 0; i < keys.length; i++) {
            var key = keys[i];
            if (!isSafeKey(key)) continue;
            var sourceValue = source[key];
            if (isPlainObject(sourceValue)) {
                var baseTarget = Object.hasOwn(output, key) && isPlainObject(output[key]) ? output[key] : {};
                Object.defineProperty(output, key, {
                    value: deepMerge(baseTarget, sourceValue, depth + 1, seen),
                    enumerable: true,
                    writable: true,
                    configurable: true
                });
            } else if (Array.isArray(sourceValue)) {
                Object.defineProperty(output, key, {
                    value: deepClone(sourceValue, depth + 1, seen),
                    enumerable: true,
                    writable: true,
                    configurable: true
                });
            } else {
                Object.defineProperty(output, key, {
                    value: sourceValue,
                    enumerable: true,
                    writable: true,
                    configurable: true
                });
            }
        }
        return output;
    } finally {
        seen.delete(source);
    }
}

function mergeObjects(target, source) {
    var keys = Object.keys(source);
    for (var i = 0; i < keys.length; i++) {
        var key = keys[i];
        if (!isSafeKey(key)) continue;
        Object.defineProperty(target, key, { value: source[key], enumerable: true, writable: true, configurable: true });
    }
}

function isPlainObject(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    var proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

function stringifySafe(value) {
    if (value === null || value === undefined) {
        return '';
    }
    if (typeof value === 'string') {
        return value;
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
        return String(value);
    }
    try {
        return JSON.stringify(value);
    } catch (err) {
        return String(value);
    }
}

function stringifySortable(value) {
    if (value === null || value === undefined) {
        return '';
    }
    if (value instanceof Date) {
        return isNaN(value.getTime()) ? '' : value.toISOString();
    }
    if (typeof value === 'number') {
        return String(value);
    }
    if (typeof value === 'string') {
        return value;
    }
    return stringifySafe(value);
}

function toNumber(value) {
    if (value === null || value === undefined || value === '') {
        return NaN;
    }
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : NaN;
    }
    if (typeof value === 'boolean') {
        return value ? 1 : 0;
    }
    if (typeof value === 'string') {
        var trimmed = value.trim();
        if (!trimmed) return NaN;
        var parsed = Number(trimmed);
        return Number.isFinite(parsed) ? parsed : NaN;
    }
    return NaN;
}

function indexOfValue(list, value) {
    var stringValue = stringifySafe(value);
    for (var i = 0; i < list.length; i++) {
        if (stringifySafe(list[i]) === stringValue) {
            return i;
        }
    }
    return -1;
}

if (typeof module !== 'undefined') {
  module.exports = { execute };
}
execute;
