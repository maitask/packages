/**
 * @maitask/cron-parser
 * Cron expression parser and scheduler
 *
 * Features:
 * - Parse standard cron expressions (5 or 6 fields)
 * - Calculate next execution times
 * - Validate cron syntax
 * - Support ranges, lists, steps
 * - Human-readable descriptions
 *
 * @version 0.1.1
 * @author Maitask Team
 * @license MIT
 */

/**
 * Main execution function
 * @param {Object} input - Input cron expression or config
 * @param {Object} options - Parser options
 * @param {Object} context - Execution context
 * @returns {Object} Parsed cron data
 */
function execute(input, options = {}, context = {}) {
    try {
        const safeOptions = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
        const expression = ensureExpression(input);
        const operation = safeOptions.operation || 'parse';

        let result;
        switch (operation) {
            case 'parse':
                result = parseCron(expression);
                break;
            case 'next':
                result = getNextRuns(expression, safeOptions.count || 5, safeOptions.from);
                break;
            case 'validate':
                result = validateCron(expression);
                break;
            case 'describe':
                result = describeCron(expression);
                break;
            default:
                throw new Error(`Unknown operation: ${operation}`);
        }

        return {
            success: true,
            data: {
                expression,
                operation,
                result
            },
            metadata: {
                package: '@maitask/cron-parser',
                timestamp: new Date().toISOString(),
                version: '0.1.1'
            }
        };
    } catch (error) {
        return {
            success: false,
            error: {
                message: error.message || 'Cron parsing error',
                code: 'CRON_ERROR',
                type: error.constructor.name
            },
            metadata: {
                package: '@maitask/cron-parser',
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
 * Ensure input is cron expression string
 */
function ensureExpression(input) {
    if (typeof input === 'string') {
        return input.trim();
    }

    if (input && typeof input.expression === 'string') {
        return input.expression.trim();
    }

    if (input && typeof input.cron === 'string') {
        return input.cron.trim();
    }

    throw new Error('Invalid input: cron expression string expected');
}

/**
 * Parse cron expression
 */
function parseCron(expression) {
    const parts = expression.split(/\s+/);

    if (parts.length < 5 || parts.length > 6) {
        throw new Error('Invalid cron expression: expected 5 or 6 fields');
    }

    const hasSeconds = parts.length === 6;
    const offset = hasSeconds ? 0 : -1;

    return {
        seconds: hasSeconds ? parseField(parts[0], 0, 59) : { values: [0] },
        minutes: parseField(parts[offset + 1], 0, 59),
        hours: parseField(parts[offset + 2], 0, 23),
        dayOfMonth: parseField(parts[offset + 3], 1, 31),
        month: parseField(parts[offset + 4], 1, 12),
        dayOfWeek: parseField(parts[offset + 5], 0, 6),
        hasSeconds
    };
}

/**
 * Parse single cron field
 */
function normalizeCronPart(field, min, max) {
    if (field === '*') {
        return null;
    }

    if (field.includes(',')) {
        const valueSet = new Set();
        for (const item of field.split(',')) {
            const sub = normalizeCronPart(item.trim(), min, max);
            if (!sub) {
                for (let i = min; i <= max; i++) valueSet.add(i);
            } else {
                for (const val of sub) valueSet.add(val);
            }
        }
        return [...valueSet].sort((a, b) => a - b);
    }

    if (field.includes('/')) {
        const slashParts = field.split('/');
        if (slashParts.length !== 2) {
            throw new Error(`Invalid step syntax: ${field}`);
        }
        const [range, step] = slashParts;
        const stepNum = Number.parseInt(step, 10);
        if (!/^\d+$/.test(step) || !Number.isFinite(stepNum) || stepNum < 1) {
            throw new Error(`Invalid step: ${step}`);
        }

        let start = min;
        let end = max;
        if (range !== '*') {
            if (range.includes('-')) {
                const rangeParts = range.split('-');
                if (rangeParts.length !== 2) throw new Error(`Invalid step range: ${field}`);
                start = Number.parseInt(rangeParts[0], 10);
                end = Number.parseInt(rangeParts[1], 10);
            } else {
                start = Number.parseInt(range, 10);
            }
        }
        if (Number.isNaN(start) || Number.isNaN(end) || start < min || end > max || start > end) {
            throw new Error(`Invalid range in step: ${field}`);
        }
        const values = [];
        for (let i = start; i <= end; i += stepNum) {
            values.push(i);
        }
        return values;
    }

    if (field.includes('-')) {
        const rangeParts = field.split('-');
        if (rangeParts.length !== 2) {
            throw new Error(`Invalid range: ${field}`);
        }
        const start = Number.parseInt(rangeParts[0], 10);
        const end = Number.parseInt(rangeParts[1], 10);
        if (Number.isNaN(start) || Number.isNaN(end) || start < min || end > max || start > end) {
            throw new Error(`Invalid range: ${field}`);
        }
        const values = [];
        for (let i = start; i <= end; i++) {
            values.push(i);
        }
        return values;
    }

    if (!/^\d+$/.test(field)) {
        throw new Error(`Invalid value: ${field}`);
    }
    const value = Number.parseInt(field, 10);
    if (value < min || value > max) {
        throw new Error(`Invalid value: ${field} (expected ${min}-${max})`);
    }
    return [value];
}

function parseField(field, min, max) {
    const trimmed = field.trim();
    if (trimmed === '*') {
        return { type: 'all', values: null };
    }
    const isDow = min === 0 && max === 6;
    const effectiveMax = isDow ? 7 : max;
    const rawValues = normalizeCronPart(trimmed, min, effectiveMax);
    if (!rawValues) {
        return { type: 'all', values: null };
    }
    const values = isDow
        ? [...new Set(rawValues.map(v => (v === 7 ? 0 : v)))].sort((a, b) => a - b)
        : rawValues;
    const type = trimmed.includes(',') ? 'list' : trimmed.includes('/') ? 'step' : trimmed.includes('-') ? 'range' : 'value';
    if (type === 'step') {
        const step = Number.parseInt(trimmed.split('/')[1], 10);
        return { type, step, values };
    }
    return { type, values };
}

function hasValidCalendarDay(parsed) {
    if (!parsed.dayOfMonth.values || !parsed.month.values || parsed.dayOfWeek.values !== null) {
        return true;
    }
    const maxDaysPerMonth = {
        1: 31, 2: 29, 3: 31, 4: 30, 5: 31, 6: 30,
        7: 31, 8: 31, 9: 30, 10: 31, 11: 30, 12: 31
    };
    for (const month of parsed.month.values) {
        const maxDay = maxDaysPerMonth[month] || 31;
        if (parsed.dayOfMonth.values.some(dom => dom <= maxDay)) {
            return true;
        }
    }
    return false;
}

function daysInUtcMonth(year, month) {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function nextInField(values, current, min, max) {
    if (!values) {
        return current <= max ? Math.max(current, min) : null;
    }
    for (let i = 0; i < values.length; i++) {
        if (values[i] >= current) {
            return values[i];
        }
    }
    return null;
}

function firstValidDayInMonth(year, month, minDay, domSet, dowSet) {
    const maxDay = daysInUtcMonth(year, month);
    if (minDay > maxDay) {
        return null;
    }
    if (!domSet && !dowSet) {
        return minDay;
    }
    const firstDow = new Date(Date.UTC(year, month - 1, minDay)).getUTCDay();
    const domRestricted = domSet !== null;
    const dowRestricted = dowSet !== null;

    for (let day = minDay; day <= maxDay; day++) {
        const dow = (firstDow + (day - minDay)) % 7;
        const domOk = !domRestricted || domSet.has(day);
        const dowOk = !dowRestricted || dowSet.has(dow);
        const matched = domRestricted && dowRestricted ? (domOk || dowOk) : (domOk && dowOk);
        if (matched) {
            return day;
        }
    }
    return null;
}

/**
 * Get next N execution times (UTC) using direct field-jump advancement
 */
function getNextRuns(expression, count = 5, from) {
    const safeCount = Number.isFinite(Number(count)) ? Math.min(Math.max(Math.floor(Number(count)), 1), 500) : 5;
    const parsed = parseCron(expression);
    if (!hasValidCalendarDay(parsed)) {
        throw new Error('Cron schedule matches no valid calendar dates');
    }
    const start = from !== undefined ? new Date(from) : new Date();
    if (Number.isNaN(start.getTime())) {
        throw new Error('Invalid reference timestamp for from');
    }

    const current = new Date(start.getTime());
    current.setUTCMilliseconds(0);
    if (!parsed.hasSeconds) {
        current.setUTCSeconds(0);
    }

    let year = current.getUTCFullYear();
    let month = current.getUTCMonth() + 1;
    let day = current.getUTCDate();
    let hour = current.getUTCHours();
    let minute = current.getUTCMinutes();
    let second = parsed.hasSeconds ? current.getUTCSeconds() : 0;

    const monthValues = parsed.month.values;
    const hourValues = parsed.hours.values;
    const minuteValues = parsed.minutes.values;
    const secondValues = parsed.hasSeconds ? parsed.seconds.values : [0];
    const domSet = parsed.dayOfMonth.values ? new Set(parsed.dayOfMonth.values) : null;
    const dowSet = parsed.dayOfWeek.values ? new Set(parsed.dayOfWeek.values) : null;

    const minMonth = monthValues ? monthValues[0] : 1;
    const minHour = hourValues ? hourValues[0] : 0;
    const minMinute = minuteValues ? minuteValues[0] : 0;
    const minSecond = secondValues ? secondValues[0] : 0;

    const maxYear = Math.min(275000, year + Math.max(100, safeCount * 9));
    const maxSteps = Math.max(20000, safeCount * 100);
    const runs = [];
    let steps = 0;

    while (runs.length < safeCount && steps < maxSteps && year <= maxYear) {
        steps++;

        const nextMonth = nextInField(monthValues, month, 1, 12);
        if (nextMonth === null) {
            year += 1;
            month = minMonth;
            day = 1;
            hour = minHour;
            minute = minMinute;
            second = minSecond;
            continue;
        }
        if (nextMonth !== month) {
            month = nextMonth;
            day = 1;
            hour = minHour;
            minute = minMinute;
            second = minSecond;
            continue;
        }

        const nextDay = firstValidDayInMonth(year, month, day, domSet, dowSet);
        if (nextDay === null) {
            month += 1;
            if (month > 12) {
                year += 1;
                month = minMonth;
            }
            day = 1;
            hour = minHour;
            minute = minMinute;
            second = minSecond;
            continue;
        }
        if (nextDay !== day) {
            day = nextDay;
            hour = minHour;
            minute = minMinute;
            second = minSecond;
            continue;
        }

        const nextHour = nextInField(hourValues, hour, 0, 23);
        if (nextHour === null) {
            day += 1;
            hour = minHour;
            minute = minMinute;
            second = minSecond;
            continue;
        }
        if (nextHour !== hour) {
            hour = nextHour;
            minute = minMinute;
            second = minSecond;
            continue;
        }

        const nextMinute = nextInField(minuteValues, minute, 0, 59);
        if (nextMinute === null) {
            hour += 1;
            minute = minMinute;
            second = minSecond;
            if (hour > 23) {
                hour = minHour;
                day += 1;
            }
            continue;
        }
        if (nextMinute !== minute) {
            minute = nextMinute;
            second = minSecond;
            continue;
        }

        if (parsed.hasSeconds) {
            const nextSecond = nextInField(secondValues, second, 0, 59);
            if (nextSecond === null) {
                minute += 1;
                second = minSecond;
                if (minute > 59) {
                    minute = minMinute;
                    hour += 1;
                    if (hour > 23) {
                        hour = minHour;
                        day += 1;
                    }
                }
                continue;
            }
            if (nextSecond !== second) {
                second = nextSecond;
                continue;
            }
        }

        runs.push(new Date(Date.UTC(year, month - 1, day, hour, minute, second)).toISOString());

        if (parsed.hasSeconds) {
            second += 1;
            if (second > 59) {
                second = minSecond;
                minute += 1;
                if (minute > 59) {
                    minute = minMinute;
                    hour += 1;
                    if (hour > 23) {
                        hour = minHour;
                        day += 1;
                    }
                }
            }
        } else {
            minute += 1;
            if (minute > 59) {
                minute = minMinute;
                hour += 1;
                if (hour > 23) {
                    hour = minHour;
                    day += 1;
                }
            }
        }
    }

    return runs;
}

/**
 * Check if UTC date matches cron expression
 */
function matchesCron(date, parsed) {
    const matches = (field, value) => {
        if (!field.values) return true;
        return field.values.includes(value);
    };

    const domRestricted = parsed.dayOfMonth.values !== null;
    const dowRestricted = parsed.dayOfWeek.values !== null;
    const dayMatch = domRestricted && dowRestricted
        ? (matches(parsed.dayOfMonth, date.getUTCDate()) || matches(parsed.dayOfWeek, date.getUTCDay()))
        : (matches(parsed.dayOfMonth, date.getUTCDate()) && matches(parsed.dayOfWeek, date.getUTCDay()));

    return matches(parsed.seconds, date.getUTCSeconds()) &&
           matches(parsed.minutes, date.getUTCMinutes()) &&
           matches(parsed.hours, date.getUTCHours()) &&
           dayMatch &&
           matches(parsed.month, date.getUTCMonth() + 1);
}

/**
 * Validate cron expression
 */
function validateCron(expression) {
    try {
        parseCron(expression);
        return {
            valid: true,
            message: 'Valid cron expression'
        };
    } catch (error) {
        return {
            valid: false,
            message: error.message
        };
    }
}

/**
 * Describe cron expression in human-readable format
 */
function describeCron(expression) {
    const parsed = parseCron(expression);
    const parts = [];

    const describeField = (field, names) => {
        if (!field.values) return 'every ' + names.unit;

        if (field.values.length === 1) {
            return names.format ? names.format(field.values[0]) : field.values[0];
        }

        if (field.type === 'step') {
            return field.step !== undefined ? `every ${field.step} ${names.unit}` : field.values.join(', ');
        }

        if (field.values.length === 2) {
            const v1 = names.format ? names.format(field.values[0]) : field.values[0];
            const v2 = names.format ? names.format(field.values[1]) : field.values[1];
            return `${v1} and ${v2}`;
        }

        return field.values.map(v => names.format ? names.format(v) : v).join(', ');
    };

    const minuteDesc = describeField(parsed.minutes, { unit: 'minute' });
    const hourDesc = describeField(parsed.hours, { unit: 'hour' });
    const monthDesc = describeField(parsed.month, {
        unit: 'month',
        format: m => ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]
    });
    const dowDesc = describeField(parsed.dayOfWeek, {
        unit: 'day',
        format: d => ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d]
    });

    if (parsed.minutes.values && parsed.minutes.values.length === 1 &&
        parsed.hours.values && parsed.hours.values.length === 1) {
        const hour = parsed.hours.values[0];
        const minute = parsed.minutes.values[0];
        const time = `${hour.toString().padStart(2, '0')}:${minute.toString().padStart(2, '0')}`;
        parts.push(`At ${time}`);
    } else {
        if (minuteDesc !== 'every minute') parts.push(minuteDesc);
        if (hourDesc !== 'every hour') parts.push(hourDesc);
    }

    if (monthDesc !== 'every month') parts.push(`in ${monthDesc}`);
    if (dowDesc !== 'every day') parts.push(`on ${dowDesc}`);

    return parts.join(', ') || 'Every minute';
}
