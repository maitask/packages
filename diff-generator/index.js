/**
 * @maitask/diff-generator
 * Data difference comparison and patch generation
 *
 * Features:
 * - JSON object comparison
 * - Text line-by-line diff
 * - Array difference detection
 * - Patch generation and application
 * - Change highlighting
 *
 * @version 0.1.1
 * @author Maitask Team
 * @license MIT
 */

/**
 * Main execution function
 * @param {Object} input - Input with old and new data
 * @param {Object} options - Diff options
 * @param {Object} context - Execution context
 * @returns {Object} Diff results
 */
function execute(input, options = {}, context = {}) {
    try {
        const { old: oldData, new: newData } = ensureInputPair(input);
        const mode = options.mode || 'auto';

        let result;
        const detectedMode = detectMode(oldData, newData, mode);

        switch (detectedMode) {
            case 'json':
                result = diffJson(oldData, newData, options);
                break;
            case 'text':
                result = diffText(oldData, newData, options);
                break;
            case 'array':
                result = diffArray(oldData, newData, options);
                break;
            default:
                throw new Error(`Unknown mode: ${detectedMode}`);
        }

        return {
            success: true,
            mode: detectedMode,
            ...result,
            metadata: {
                timestamp: new Date().toISOString(),
                version: '0.1.1'
            }
        };
    } catch (error) {
        return {
            success: false,
            error: {
                message: error.message || 'Diff generation error',
                code: 'DIFF_ERROR',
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
 * Ensure input has old and new data
 */
function ensureInputPair(input) {
    if (!input || typeof input !== 'object') {
        throw new Error('Input is required');
    }

    const pickFirstDefined = (obj, keys) => {
        for (const key of keys) {
            if (Object.hasOwn(obj, key) && obj[key] !== undefined) {
                return obj[key];
            }
        }
        return undefined;
    };

    const oldData = pickFirstDefined(input, ['old', 'before', 'source']);
    const newData = pickFirstDefined(input, ['new', 'after', 'target']);

    if (oldData === undefined || newData === undefined) {
        throw new Error('Input must contain "old" and "new" data');
    }

    return { old: oldData, new: newData };
}

/**
 * Detect comparison mode
 */
function detectMode(oldData, newData, requestedMode) {
    if (requestedMode !== 'auto') {
        return requestedMode;
    }

    if (Array.isArray(oldData) && Array.isArray(newData)) {
        return 'array';
    }

    if (typeof oldData === 'object' && typeof newData === 'object' &&
        oldData !== null && newData !== null &&
        !Array.isArray(oldData) && !Array.isArray(newData)) {
        return 'json';
    }

    return 'text';
}

const MAX_DIFF_DEPTH = 128;
const MAX_MYERS_EDIT_DISTANCE = 2000;

/**
 * Diff JSON objects
 */
function diffJson(oldObj, newObj, options = {}) {
    const changes = [];
    const summary = { added: 0, removed: 0, modified: 0, unchanged: 0 };

    compareObjects(oldObj, newObj, '', changes, summary, 0, new WeakSet(), new WeakSet());

    return {
        changes,
        summary,
        hasChanges: changes.length > 0
    };
}

/**
 * Compare two objects recursively in a single pass with cycle and depth guards
 */
function compareObjects(oldObj, newObj, path, changes, summary, depth = 0, seenOld = new WeakSet(), seenNew = new WeakSet()) {
    if (depth > MAX_DIFF_DEPTH) {
        throw new Error(`Object comparison exceeded maximum nesting depth (${MAX_DIFF_DEPTH})`);
    }
    if (oldObj && typeof oldObj === 'object') {
        if (seenOld.has(oldObj)) {
            throw new Error('Circular reference detected in old object');
        }
        seenOld.add(oldObj);
    }
    if (newObj && typeof newObj === 'object') {
        if (seenNew.has(newObj)) {
            if (oldObj && typeof oldObj === 'object') seenOld.delete(oldObj);
            throw new Error('Circular reference detected in new object');
        }
        seenNew.add(newObj);
    }

    try {
        const oldKeys = Object.keys(oldObj || {});
        const newKeys = Object.keys(newObj || {});
        const allKeys = new Set([...oldKeys, ...newKeys]);

        for (const key of allKeys) {
            const currentPath = path ? `${path}.${key}` : key;
            const hasOld = oldObj != null && Object.hasOwn(oldObj, key);
            const hasNew = newObj != null && Object.hasOwn(newObj, key);
            const oldValue = hasOld ? oldObj[key] : undefined;
            const newValue = hasNew ? newObj[key] : undefined;

            if (!hasOld) {
                changes.push({
                    type: 'added',
                    path: currentPath,
                    value: newValue
                });
                summary.added++;
            } else if (!hasNew) {
                changes.push({
                    type: 'removed',
                    path: currentPath,
                    value: oldValue
                });
                summary.removed++;
            } else if (oldValue === newValue) {
                summary.unchanged++;
            } else if (isObject(oldValue) && isObject(newValue)) {
                const prevChanges = changes.length;
                const prevUnchanged = summary.unchanged;
                compareObjects(oldValue, newValue, currentPath, changes, summary, depth + 1, seenOld, seenNew);
                if (changes.length === prevChanges) {
                    summary.unchanged = prevUnchanged + 1;
                }
            } else if (areEqual(oldValue, newValue, depth + 1, seenOld, seenNew)) {
                summary.unchanged++;
            } else {
                changes.push({
                    type: 'modified',
                    path: currentPath,
                    oldValue,
                    newValue
                });
                summary.modified++;
            }
        }
    } finally {
        if (oldObj && typeof oldObj === 'object') seenOld.delete(oldObj);
        if (newObj && typeof newObj === 'object') seenNew.delete(newObj);
    }
}

/**
 * Check if value is object
 */
function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Check if two values are deeply equal with depth and cycle guards
 */
function areEqual(a, b, depth = 0, seenA = new WeakSet(), seenB = new WeakSet()) {
    if (a === b) return true;
    if (depth > MAX_DIFF_DEPTH) {
        throw new Error(`Value comparison exceeded maximum nesting depth (${MAX_DIFF_DEPTH})`);
    }
    if (a === null || b === null) return false;
    if (typeof a !== typeof b) return false;

    if (typeof a === 'object') {
        if (seenA.has(a) || seenB.has(b)) {
            throw new Error('Circular reference detected during equality check');
        }
        seenA.add(a);
        seenB.add(b);
        try {
            if (Array.isArray(a) || Array.isArray(b)) {
                if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
                for (let i = 0; i < a.length; i++) {
                    if (!areEqual(a[i], b[i], depth + 1, seenA, seenB)) return false;
                }
                return true;
            }
            const keysA = Object.keys(a);
            const keysB = Object.keys(b);
            if (keysA.length !== keysB.length) return false;
            for (let i = 0; i < keysA.length; i++) {
                const key = keysA[i];
                if (!Object.hasOwn(b, key) || !areEqual(a[key], b[key], depth + 1, seenA, seenB)) {
                    return false;
                }
            }
            return true;
        } finally {
            seenA.delete(a);
            seenB.delete(b);
        }
    }

    return false;
}

/**
 * Diff text line by line
 */
function diffText(oldText, newText, options = {}) {
    const oldLines = String(oldText).split('\n');
    const newLines = String(newText).split('\n');

    const diff = computeLcsDiff(oldLines, newLines);

    let added = 0;
    let removed = 0;
    let unchanged = 0;
    for (let i = 0; i < diff.length; i++) {
        const type = diff[i].type;
        if (type === 'added') added++;
        else if (type === 'removed') removed++;
        else if (type === 'unchanged') unchanged++;
    }
    const summary = { added, removed, unchanged };

    return {
        diff,
        summary,
        hasChanges: summary.added > 0 || summary.removed > 0
    };
}

/**
 * Compute line diff via prefix/suffix trimming + Myers O((N+M)D) shortest edit script
 */
function computeLcsDiff(oldLines, newLines) {
    let prefixLen = 0;
    const minLen = Math.min(oldLines.length, newLines.length);
    while (prefixLen < minLen && oldLines[prefixLen] === newLines[prefixLen]) {
        prefixLen++;
    }

    let suffixLen = 0;
    while (
        suffixLen < minLen - prefixLen &&
        oldLines[oldLines.length - 1 - suffixLen] === newLines[newLines.length - 1 - suffixLen]
    ) {
        suffixLen++;
    }

    const diff = [];
    for (let i = 0; i < prefixLen; i++) {
        diff.push({
            type: 'unchanged',
            line: oldLines[i],
            oldLineNo: i + 1,
            newLineNo: i + 1
        });
    }

    const mid1Start = prefixLen;
    const mid1End = oldLines.length - suffixLen;
    const mid2Start = prefixLen;
    const mid2End = newLines.length - suffixLen;
    const n = mid1End - mid1Start;
    const m = mid2End - mid2Start;

    if (n === 0) {
        for (let j = 0; j < m; j++) {
            diff.push({
                type: 'added',
                line: newLines[mid2Start + j],
                newLineNo: mid2Start + j + 1
            });
        }
    } else if (m === 0) {
        for (let i = 0; i < n; i++) {
            diff.push({
                type: 'removed',
                line: oldLines[mid1Start + i],
                oldLineNo: mid1Start + i + 1
            });
        }
    } else {
        const midOps = computeMyersDiff(oldLines, mid1Start, n, newLines, mid2Start, m);
        for (let i = 0; i < midOps.length; i++) {
            diff.push(midOps[i]);
        }
    }

    const oldSuffixStart = oldLines.length - suffixLen;
    const newSuffixStart = newLines.length - suffixLen;
    for (let i = 0; i < suffixLen; i++) {
        diff.push({
            type: 'unchanged',
            line: oldLines[oldSuffixStart + i],
            oldLineNo: oldSuffixStart + i + 1,
            newLineNo: newSuffixStart + i + 1
        });
    }

    return diff;
}

function computeMyersDiff(oldLines, oldOffset, n, newLines, newOffset, m) {
    const maxD = Math.min(n + m, MAX_MYERS_EDIT_DISTANCE);
    const offset = maxD;
    const v = new Int32Array(2 * maxD + 1);
    const trace = [];
    let foundD = -1;

    for (let d = 0; d <= maxD; d++) {
        let reached = false;
        if (d === 0) {
            let x = 0;
            let y = 0;
            while (x < n && y < m && oldLines[oldOffset + x] === newLines[newOffset + y]) {
                x++;
                y++;
            }
            v[offset] = x;
            if (x >= n && y >= m) {
                foundD = 0;
                reached = true;
            }
        } else {
            for (let k = -d; k <= d; k += 2) {
                let x;
                if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
                    x = v[offset + k + 1];
                } else {
                    x = v[offset + k - 1] + 1;
                }
                let y = x - k;
                while (x < n && y < m && oldLines[oldOffset + x] === newLines[newOffset + y]) {
                    x++;
                    y++;
                }
                v[offset + k] = x;
                if (x >= n && y >= m) {
                    foundD = d;
                    reached = true;
                    break;
                }
            }
        }

        if (reached) {
            break;
        }

        const snapshot = new Int32Array(d + 1);
        for (let k = -d, idx = 0; k <= d; k += 2, idx++) {
            snapshot[idx] = v[offset + k];
        }
        trace.push(snapshot);
    }

    if (foundD === -1) {
        throw new Error(`Diff input middle region edit distance exceeds ${MAX_MYERS_EDIT_DISTANCE} limit (${n}x${m} lines)`);
    }

    const reversed = [];
    let x = n;
    let y = m;

    for (let step = foundD; step > 0; step--) {
        const prev = trace[step - 1];
        const k = x - y;
        let prevK;
        if (
            k === -step ||
            (k !== step && prev[((k - 1) + step - 1) >> 1] < prev[((k + 1) + step - 1) >> 1])
        ) {
            prevK = k + 1;
        } else {
            prevK = k - 1;
        }

        const prevX = prev[(prevK + step - 1) >> 1];
        const prevY = prevX - prevK;

        while (x > prevX && y > prevY) {
            reversed.push({
                type: 'unchanged',
                line: oldLines[oldOffset + x - 1],
                oldLineNo: oldOffset + x,
                newLineNo: newOffset + y
            });
            x--;
            y--;
        }

        if (x === prevX) {
            reversed.push({
                type: 'added',
                line: newLines[newOffset + prevY],
                newLineNo: newOffset + prevY + 1
            });
        } else {
            reversed.push({
                type: 'removed',
                line: oldLines[oldOffset + prevX],
                oldLineNo: oldOffset + prevX + 1
            });
        }

        x = prevX;
        y = prevY;
    }

    while (x > 0 && y > 0) {
        reversed.push({
            type: 'unchanged',
            line: oldLines[oldOffset + x - 1],
            oldLineNo: oldOffset + x,
            newLineNo: newOffset + y
        });
        x--;
        y--;
    }

    reversed.reverse();
    return reversed;
}

/**
 * Memoized canonical serialization for array diffing
 */
function canonicalStringifyInternal(value, seen, memo) {
    if (value === null || typeof value !== 'object') {
        return { text: JSON.stringify(value), hasCycle: false };
    }
    if (memo && memo.has(value)) {
        return { text: memo.get(value), hasCycle: false };
    }
    if (seen.has(value)) {
        return { text: '"[Circular]"', hasCycle: true };
    }
    seen.add(value);
    let hasCycle = false;
    let out;
    if (Array.isArray(value)) {
        const parts = new Array(value.length);
        for (let i = 0; i < value.length; i++) {
            const sub = canonicalStringifyInternal(value[i], seen, memo);
            if (sub.hasCycle) hasCycle = true;
            parts[i] = sub.text;
        }
        out = '[' + parts.join(',') + ']';
    } else {
        const keys = Object.keys(value).sort();
        const entries = new Array(keys.length);
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            const sub = canonicalStringifyInternal(value[key], seen, memo);
            if (sub.hasCycle) hasCycle = true;
            entries[i] = JSON.stringify(key) + ':' + sub.text;
        }
        out = '{' + entries.join(',') + '}';
    }
    seen.delete(value);
    if (!hasCycle && memo) {
        memo.set(value, out);
    }
    return { text: out, hasCycle };
}

function canonicalStringify(value, seen = new WeakSet(), memo = null) {
    return canonicalStringifyInternal(value, seen, memo).text;
}

/**
 * Diff arrays while preserving duplicate multiplicities
 */
function diffArray(oldArr, newArr, options = {}) {
    const added = [];
    const removed = [];
    const unchanged = [];

    const memo = new WeakMap();
    const oldKeys = new Array(oldArr.length);
    const newKeys = new Array(newArr.length);

    for (let i = 0; i < oldArr.length; i++) {
        oldKeys[i] = canonicalStringify(oldArr[i], new WeakSet(), memo);
    }

    const remainingNewCounts = new Map();
    for (let i = 0; i < newArr.length; i++) {
        const key = canonicalStringify(newArr[i], new WeakSet(), memo);
        newKeys[i] = key;
        remainingNewCounts.set(key, (remainingNewCounts.get(key) || 0) + 1);
    }

    const matchedCounts = new Map();
    for (let i = 0; i < oldArr.length; i++) {
        const key = oldKeys[i];
        const available = remainingNewCounts.get(key) || 0;
        if (available > 0) {
            unchanged.push(oldArr[i]);
            remainingNewCounts.set(key, available - 1);
            matchedCounts.set(key, (matchedCounts.get(key) || 0) + 1);
        } else {
            removed.push(oldArr[i]);
        }
    }

    for (let i = 0; i < newArr.length; i++) {
        const key = newKeys[i];
        const skip = matchedCounts.get(key) || 0;
        if (skip > 0) {
            matchedCounts.set(key, skip - 1);
        } else {
            added.push(newArr[i]);
        }
    }

    return {
        added,
        removed,
        unchanged,
        summary: {
            added: added.length,
            removed: removed.length,
            unchanged: unchanged.length
        },
        hasChanges: added.length > 0 || removed.length > 0
    };
}
