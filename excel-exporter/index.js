/**
 * @maitask/excel-exporter
 * Convert tabular data into formula-safe CSV spreadsheets for Excel and downstream adapters
 *
 * Features:
 * - Exports JSON objects, arrays of arrays, or primitive lists to RFC 4180 CSV
 * - Formula injection neutralization (=, +, -, @, leading control characters)
 * - Automatic header detection or custom header ordering
 * - Preserves CSV artifact inside standardized item.data and summary for Runtime compatibility
 *
 * @version 0.1.1
 * @author Maitask Team
 * @license MIT
 */

/**
 * Main execution function for tabular CSV export
 * @param {Object|Array} input - Data to export (array of objects or arrays)
 * @param {Object} options - Export options
 * @param {Object} context - Execution context
 * @returns {Object} Export result with CSV payload, rows, and statistics
 */
function execute(input, options = {}, context = {}) {
    try {
        // Validate input
        if (!input) {
            throw new Error('Input data is required');
        }

        const safeOptions = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
        const data = Array.isArray(input) ? input : [input];

        if (data.length === 0) {
            throw new Error('Input data is empty');
        }

        const sheetName = safeOptions.sheet_name || safeOptions.sheetName || 'Sheet1';
        const rawFilename = String(safeOptions.filename || safeOptions.path || 'export.csv')
            .replace(/\.xlsx$/i, '.csv');
        const resolvedFilename = rawFilename.endsWith('.csv') ? rawFilename : `${rawFilename}.csv`;
        const dataType = detectDataType(data);
        const headers = extractHeaders(data, safeOptions.headers, dataType);
        const structuredData = structureData(data, headers, dataType);
        const csv = toCsv(headers, structuredData);

        return {
            success: true,
            data: {
                items: [
                    {
                        index: 0,
                        id: resolvedFilename,
                        data: {
                            format: 'csv',
                            filename: resolvedFilename,
                            sheetName,
                            headers,
                            rows: structuredData,
                            csv
                        },
                        metadata: {
                            rowCount: structuredData.length,
                            columnCount: headers.length,
                            dataType
                        }
                    }
                ],
                summary: {
                    total: 1,
                    success_count: 1,
                    failure_count: 0,
                    format: 'csv',
                    filename: resolvedFilename,
                    sheetName,
                    rowCount: structuredData.length,
                    columnCount: headers.length,
                    dataType,
                    csv,
                    metrics: {
                        format: 'csv',
                        filename: resolvedFilename,
                        sheetName,
                        rowCount: structuredData.length,
                        columnCount: headers.length,
                        csvBytes: csv.length,
                        dataType
                    }
                },
                rows: structuredData,
                csv
            },
            metadata: {
                package: '@maitask/excel-exporter',
                version: '0.1.1',
                format: 'csv',
                filename: resolvedFilename,
                exportedAt: new Date().toISOString()
            }
        };
    } catch (error) {
        return {
            success: false,
            error: {
                message: error.message || 'Unknown Excel export error',
                code: 'EXCEL_EXPORT_ERROR',
                type: 'ExcelExportError'
            },
            metadata: {
                package: '@maitask/excel-exporter',
                exportedAt: new Date().toISOString(),
                version: '0.1.1'
            }
        };
    }
}

/**
 * Detect the type of data structure
 */
function detectDataType(data) {
    if (!Array.isArray(data) || data.length === 0) {
        return 'unknown';
    }

    const first = data[0];

    if (typeof first === 'object' && first !== null && !Array.isArray(first)) {
        return 'object_array';
    }

    if (Array.isArray(first)) {
        return 'array_of_arrays';
    }

    return 'primitive_array';
}

/**
 * Extract headers from data or use provided headers
 */
function extractHeaders(data, customHeaders, dataType) {
    if (customHeaders && Array.isArray(customHeaders)) {
        return customHeaders;
    }

    if (dataType === 'object_array' && data.length > 0) {
        const first = data[0];
        return Object.keys(first);
    }

    if (dataType === 'array_of_arrays' && data.length > 0) {
        const first = data[0];
        return first.map((_, idx) => `Column ${idx + 1}`);
    }

    if (dataType === 'primitive_array') {
        return ['Value'];
    }

    return ['Data'];
}

/**
 * Structure data for Excel export
 */
function isSafeKey(key) {
    return key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

function structureData(data, headers, dataType) {
    if (dataType === 'object_array') {
        return data.map(obj => {
            const row = Object.create(null);
            headers.forEach(header => {
                if (!isSafeKey(header)) return;
                row[header] = obj && Object.hasOwn(obj, header) && obj[header] !== undefined ? obj[header] : null;
            });
            return row;
        });
    }

    if (dataType === 'array_of_arrays') {
        return data.map(arr => {
            const row = Object.create(null);
            headers.forEach((header, idx) => {
                if (!isSafeKey(header)) return;
                row[header] = arr[idx] !== undefined ? arr[idx] : null;
            });
            return row;
        });
    }

    if (dataType === 'primitive_array') {
        return data.map(value => ({ 'Value': value }));
    }

    return [{ 'Data': JSON.stringify(data) }];
}

function csvCell(value) {
    if (value == null) return '';
    let text = String(value);
    if (/^[\t\r\n ]*[=+\-@]/.test(text) || text.startsWith('\t') || text.startsWith('\r')) {
        text = `'${text}`;
    }
    if (/[",\n\r]/.test(text)) {
        return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
}

function toCsv(headers, rows) {
    const headerLine = headers.map(csvCell).join(',');
    const body = rows.map(row => headers.map(header => csvCell(row[header])).join(','));
    return [headerLine, ...body].join('\n');
}

if (typeof module !== "undefined") {
  module.exports = { execute };
}
execute;
