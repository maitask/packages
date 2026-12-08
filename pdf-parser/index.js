/**
 * @maitask/pdf-parser
 * Extract Info metadata, uncompressed text streams, and FlateDecode compressed text streams from PDF bytes.
 *
 * Encrypted files fail closed. FlateDecode streams are decompressed in pure JavaScript;
 * unsupported non-Flate compressed filters remain skipped and counted cleanly.
 */

const PACKAGE_NAME = '@maitask/pdf-parser';
const PACKAGE_VERSION = '0.1.1';
const INFO_KEY_PATTERNS = [
  ['Title', 'title'],
  ['Author', 'author'],
  ['Subject', 'subject'],
  ['Creator', 'creator'],
  ['Producer', 'producer'],
  ['CreationDate', 'creationDate'],
  ['ModDate', 'modificationDate']
].map(([key, outputKey]) => ({
  key,
  outputKey,
  isDate: key === 'CreationDate' || key === 'ModDate',
  regex: new RegExp(`/${key}\\s*(\\((?:\\\\.|[^\\\\)])*\\)|<[^>]*>)`)
}));

const BASE64_LOOKUP = (() => {
  const table = new Int8Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i += 1) {
    table[chars.charCodeAt(i)] = i;
  }
  return table;
})();

const LEN_BASE = new Uint16Array([3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258]);
const LEN_EXTRA = new Uint8Array([0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0]);
const DIST_BASE = new Uint16Array([1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577]);
const DIST_EXTRA = new Uint8Array([0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13]);
const CL_ORDER = new Uint8Array([16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15]);

function reverseBits(code, length) {
  let out = 0;
  for (let i = 0; i < length; i += 1) {
    out = (out << 1) | ((code >>> i) & 1);
  }
  return out;
}

function buildHuffmanTree(lengths) {
  let maxLen = 0;
  for (let i = 0; i < lengths.length; i += 1) {
    if (lengths[i] > maxLen) maxLen = lengths[i];
  }
  if (maxLen === 0 || maxLen > 15) {
    return { maxLen: 0, fastBits: 0, fastMask: 0, fast: new Int32Array(0), counts: new Uint16Array(1), firstCode: new Int32Array(1), firstSym: new Uint16Array(1), symbols: new Uint16Array(0) };
  }

  const counts = new Uint16Array(maxLen + 1);
  let totalSymbols = 0;
  for (let i = 0; i < lengths.length; i += 1) {
    const len = lengths[i];
    if (len > 0) {
      counts[len] += 1;
      totalSymbols += 1;
    }
  }

  const firstCode = new Int32Array(maxLen + 1);
  const firstSym = new Uint16Array(maxLen + 1);
  const nextCode = new Int32Array(maxLen + 1);
  const nextSym = new Uint16Array(maxLen + 1);
  let code = 0;
  let symOffset = 0;
  for (let bits = 1; bits <= maxLen; bits += 1) {
    code = (code + counts[bits - 1]) << 1;
    firstCode[bits] = code;
    nextCode[bits] = code;
    firstSym[bits] = symOffset;
    nextSym[bits] = symOffset;
    symOffset += counts[bits];
  }

  const fastBits = Math.min(maxLen, 9);
  const fastSize = 1 << fastBits;
  const fastMask = fastSize - 1;
  const fast = new Int32Array(fastSize).fill(-1);
  const symbols = new Uint16Array(totalSymbols);

  for (let sym = 0; sym < lengths.length; sym += 1) {
    const len = lengths[sym];
    if (len === 0) continue;
    const canonicalCode = nextCode[len]++;
    symbols[nextSym[len]++] = sym;
    if (len <= fastBits) {
      const rev = reverseBits(canonicalCode, len);
      const step = 1 << len;
      const entry = (sym << 5) | len;
      for (let idx = rev; idx < fastSize; idx += step) {
        fast[idx] = entry;
      }
    }
  }

  return { maxLen, fastBits, fastMask, fast, counts, firstCode, firstSym, symbols };
}

const FIXED_LIT_TREE = (() => {
  const lens = new Uint8Array(288);
  lens.fill(8, 0, 144);
  lens.fill(9, 144, 256);
  lens.fill(7, 256, 280);
  lens.fill(8, 280, 288);
  return buildHuffmanTree(lens);
})();

const FIXED_DIST_TREE = (() => {
  const lens = new Uint8Array(32);
  lens.fill(5);
  return buildHuffmanTree(lens);
})();

function execute(input, options = {}, context = {}) {
  try {
    const safeOptions = options && typeof options === 'object' ? options : {};
    const config = {
      maxTextLength: clampPositiveInt(safeOptions.maxTextLength, 200000, 1, 2_000_000)
    };
    const bytes = extractBytes(input);
    if (!bytes.length) {
      throw Object.assign(new Error('PDF content is required'), { code: 'PDF_INPUT_REQUIRED' });
    }

    const headerOffset = findPdfHeader(bytes);
    if (headerOffset < 0) {
      throw Object.assign(new Error('Input is not a PDF document'), { code: 'PDF_INVALID_HEADER' });
    }

    const pdfBytes = headerOffset === 0 ? bytes : bytes.subarray(headerOffset);
    const source = bytesToLatin1(pdfBytes);
    const scanned = scanAndExtractPdfStreams(source, pdfBytes, config.maxTextLength);
    if (scanned.encrypted) {
      throw Object.assign(new Error('Encrypted PDFs are not supported'), { code: 'PDF_ENCRYPTED' });
    }

    const text = truncateText(scanned.text, config.maxTextLength);
    const info = extractInfoDictionary(source);

    return {
      success: true,
      data: {
        text,
        pages: countPages(source),
        uncompressedStreams: scanned.uncompressedStreams,
        decompressedStreams: scanned.decompressedStreams,
        compressedStreamsSkipped: scanned.unsupportedStreams,
        metadata: info
      },
      metadata: {
        package: PACKAGE_NAME,
        extractor: scanned.decompressedStreams > 0 ? 'flate-and-uncompressed-pdf' : 'uncompressed-pdf',
        timestamp: new Date().toISOString(),
        version: PACKAGE_VERSION
      }
    };
  } catch (error) {
    return {
      success: false,
      error: {
        message: error.message || 'PDF parsing failed',
        code: error.code || 'PDF_PARSE_ERROR',
        type: error.name || 'PdfParseError'
      },
      metadata: {
        package: PACKAGE_NAME,
        timestamp: new Date().toISOString(),
        version: PACKAGE_VERSION
      }
    };
  }
}

function extractBytes(input) {
  if (!input) return new Uint8Array(0);
  if (typeof input === 'string') {
    return looksLikeBase64(input) ? decodeBase64ToBytes(input) : stringToBytes(input);
  }
  if (input instanceof Uint8Array) {
    return input;
  }
  if (Array.isArray(input)) {
    return Uint8Array.from(input, value => Number(value) & 0xff);
  }
  if (typeof input.base64 === 'string' && input.base64.length > 0) {
    return decodeBase64ToBytes(input.base64);
  }
  if (typeof input.text === 'string') {
    return stringToBytes(input.text);
  }
  if (Array.isArray(input.bytes)) {
    return Uint8Array.from(input.bytes, value => Number(value) & 0xff);
  }
  return new Uint8Array(0);
}

function looksLikeBase64(value) {
  const clean = value.replace(/\s+/g, '');
  return clean.length >= 8 && clean.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(clean);
}

function findPdfHeader(bytes) {
  const limit = Math.min(bytes.length - 4, 1024);
  for (let index = 0; index <= limit; index += 1) {
    if (
      bytes[index] === 0x25 &&
      bytes[index + 1] === 0x50 &&
      bytes[index + 2] === 0x44 &&
      bytes[index + 3] === 0x46 &&
      bytes[index + 4] === 0x2d
    ) {
      return index;
    }
  }
  return -1;
}

function countPages(source) {
  const matches = source.match(/\/Type\s*\/Page\b/g);
  return matches ? matches.length : 0;
}

function findStreamDictionary(source, streamPos, minStart) {
  let end = streamPos - 1;
  while (end >= minStart) {
    const code = source.charCodeAt(end);
    if (code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 0) {
      end -= 1;
    } else {
      break;
    }
  }
  if (end < minStart + 1 || source.charCodeAt(end) !== 62 || source.charCodeAt(end - 1) !== 62) {
    return null;
  }
  let depth = 1;
  let pos = end - 2;
  while (pos >= minStart + 1) {
    const c = source.charCodeAt(pos);
    const prev = source.charCodeAt(pos - 1);
    if (c === 62 && prev === 62) {
      depth += 1;
      pos -= 2;
      continue;
    }
    if (c === 60 && prev === 60) {
      depth -= 1;
      if (depth === 0) {
        return source.slice(pos + 1, end - 1);
      }
      pos -= 2;
      continue;
    }
    pos -= 1;
  }
  return null;
}

function extractDirectStreamLength(dict) {
  const match = dict.match(/\/Length\s+(\d+)\b(?!\s+\d+\s+R\b)/);
  if (!match) return -1;
  const len = Number(match[1]);
  return Number.isSafeInteger(len) && len >= 0 ? len : -1;
}

function scanAndExtractPdfStreams(source, pdfBytes, maxBytes = 2_000_000) {
  const texts = [];
  let uncompressedStreams = 0;
  let decompressedStreams = 0;
  let unsupportedStreams = 0;
  let encrypted = false;
  let cursor = 0;
  const sourceLen = source.length;
  const inflateCap = Math.min(Math.max(maxBytes * 4, 2_000_000), 8_000_000);

  while (cursor < sourceLen) {
    const streamPos = source.indexOf('stream', cursor);
    if (streamPos === -1) {
      if (!encrypted && /\/Encrypt\b/.test(source.slice(cursor))) {
        encrypted = true;
      }
      break;
    }

    // Skip 'endstream' or identifiers containing 'stream'
    if (streamPos > 0) {
      const prevCode = source.charCodeAt(streamPos - 1);
      if (
        (prevCode >= 65 && prevCode <= 90) ||
        (prevCode >= 97 && prevCode <= 122) ||
        (prevCode >= 48 && prevCode <= 57) ||
        prevCode === 95
      ) {
        cursor = streamPos + 6;
        continue;
      }
    }

    const afterKeyword = streamPos + 6;
    if (afterKeyword >= sourceLen) {
      cursor = afterKeyword;
      continue;
    }
    const afterCode = source.charCodeAt(afterKeyword);
    if (afterCode !== 10 && afterCode !== 13 && afterCode !== 32 && afterCode !== 9) {
      cursor = afterKeyword;
      continue;
    }

    const dict = findStreamDictionary(source, streamPos, cursor);
    if (dict === null) {
      cursor = afterKeyword;
      continue;
    }

    if (!encrypted && /\/Encrypt\b/.test(source.slice(cursor, streamPos))) {
      encrypted = true;
    }

    let bodyStart = afterKeyword;
    if (source.charCodeAt(bodyStart) === 13 && source.charCodeAt(bodyStart + 1) === 10) {
      bodyStart += 2;
    } else if (source.charCodeAt(bodyStart) === 10 || source.charCodeAt(bodyStart) === 13) {
      bodyStart += 1;
    }

    const declaredLength = extractDirectStreamLength(dict);
    let bodyEnd = -1;
    let nextCursor = -1;

    if (declaredLength >= 0 && bodyStart + declaredLength <= sourceLen) {
      let probe = bodyStart + declaredLength;
      while (probe < sourceLen && (source.charCodeAt(probe) === 13 || source.charCodeAt(probe) === 10 || source.charCodeAt(probe) === 32)) {
        probe += 1;
      }
      if (source.startsWith('endstream', probe)) {
        bodyEnd = bodyStart + declaredLength;
        nextCursor = probe + 9;
      }
    }

    if (bodyEnd === -1) {
      const endPos = source.indexOf('endstream', bodyStart);
      if (endPos === -1) {
        cursor = bodyStart;
        continue;
      }
      bodyEnd = endPos;
      if (bodyEnd > bodyStart && source.charCodeAt(bodyEnd - 1) === 10) {
        bodyEnd -= 1;
        if (bodyEnd > bodyStart && source.charCodeAt(bodyEnd - 1) === 13) {
          bodyEnd -= 1;
        }
      } else if (bodyEnd > bodyStart && source.charCodeAt(bodyEnd - 1) === 13) {
        bodyEnd -= 1;
      }
      nextCursor = endPos + 9;
    }

    cursor = nextCursor;

    const hasFilter = /\/Filter\b/.test(dict);
    if (!hasFilter) {
      uncompressedStreams += 1;
      const extracted = extractTextOperators(source.slice(bodyStart, bodyEnd));
      if (extracted) texts.push(extracted);
      continue;
    }

    const isFlateOnly =
      /\/Filter\s*(?:\[\s*)?\/FlateDecode\b/.test(dict) &&
      !/\/(ASCIIHexDecode|ASCII85Decode|LZWDecode|RunLengthDecode|CCITTFaxDecode|JBIG2Decode|DCTDecode|JPXDecode)\b/.test(dict);
    if (!isFlateOnly) {
      unsupportedStreams += 1;
      continue;
    }

    try {
      const streamBytes = pdfBytes.subarray(bodyStart, bodyEnd);
      const inflatedBytes = inflateZlib(streamBytes, inflateCap);
      decompressedStreams += 1;
      const inflatedText = bytesToLatin1(inflatedBytes);
      const extracted = extractTextOperators(inflatedText);
      if (extracted) texts.push(extracted);
    } catch {
      unsupportedStreams += 1;
    }
  }

  if (!encrypted && texts.length === 0) {
    const fallback = extractTextOperators(source);
    if (fallback) texts.push(fallback);
  }

  return {
    encrypted,
    text: texts.join('\n').trim(),
    uncompressedStreams,
    decompressedStreams,
    unsupportedStreams
  };
}

function inflateZlib(bytes, maxOutBytes) {
  if (!bytes || bytes.length < 6) {
    throw new Error('Truncated zlib stream');
  }
  const cmf = bytes[0];
  const flg = bytes[1];
  if ((cmf & 0x0f) !== 8 || ((cmf << 8) | flg) % 31 !== 0) {
    throw new Error('Invalid zlib header');
  }
  let pos = 2;
  if (flg & 0x20) pos += 4;
  return inflateRaw(bytes, pos, maxOutBytes);
}

function inflateRaw(bytes, startPos, maxOutBytes) {
  const bytesLen = bytes.length;
  let bytePos = startPos;
  let bitBuf = 0;
  let bitCount = 0;
  let out = new Uint8Array(Math.min(4096, Math.max(256, maxOutBytes)));
  let outLen = 0;

  function ensureCapacity(needed) {
    if (needed > maxOutBytes) {
      throw new Error('Decompressed PDF stream exceeds limit');
    }
    if (needed <= out.length) return;
    let nextCap = out.length;
    while (nextCap < needed) {
      nextCap = Math.min(maxOutBytes, nextCap * 2);
    }
    const resized = new Uint8Array(nextCap);
    resized.set(out.subarray(0, outLen), 0);
    out = resized;
  }

  function readBits(n) {
    while (bitCount < n) {
      if (bytePos >= bytesLen) throw new Error('Unexpected end of deflate stream');
      bitBuf |= bytes[bytePos++] << bitCount;
      bitCount += 8;
    }
    const val = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCount -= n;
    return val;
  }

  function decodeSym(tree) {
    if (tree.maxLen === 0) {
      throw new Error('Invalid Huffman symbol in deflate stream');
    }
    while (bitCount < tree.fastBits && bytePos < bytesLen) {
      bitBuf |= bytes[bytePos++] << bitCount;
      bitCount += 8;
    }
    if (tree.fastBits > 0) {
      const entry = tree.fast[bitBuf & tree.fastMask];
      if (entry >= 0) {
        const len = entry & 31;
        if (len <= bitCount) {
          bitBuf >>>= len;
          bitCount -= len;
          return entry >>> 5;
        }
      }
    }
    let code = 0;
    for (let len = 1; len <= tree.maxLen; len += 1) {
      if (bitCount === 0) {
        if (bytePos >= bytesLen) throw new Error('Unexpected end of deflate stream');
        bitBuf = bytes[bytePos++];
        bitCount = 8;
      }
      code = (code << 1) | (bitBuf & 1);
      bitBuf >>>= 1;
      bitCount -= 1;
      const count = tree.counts[len];
      const delta = code - tree.firstCode[len];
      if (delta >= 0 && delta < count) {
        return tree.symbols[tree.firstSym[len] + delta];
      }
    }
    throw new Error('Invalid Huffman symbol in deflate stream');
  }

  let bfinal = 0;
  do {
    bfinal = readBits(1);
    const btype = readBits(2);
    if (btype === 0) {
      bitBuf = 0;
      bitCount = 0;
      if (bytePos + 4 > bytesLen) throw new Error('Truncated stored block');
      const len = bytes[bytePos] | (bytes[bytePos + 1] << 8);
      const nlen = bytes[bytePos + 2] | (bytes[bytePos + 3] << 8);
      bytePos += 4;
      if ((len ^ 0xffff) !== nlen || bytePos + len > bytesLen) {
        throw new Error('Corrupt stored deflate block');
      }
      ensureCapacity(outLen + len);
      out.set(bytes.subarray(bytePos, bytePos + len), outLen);
      bytePos += len;
      outLen += len;
      continue;
    }

    let litTree = FIXED_LIT_TREE;
    let distTree = FIXED_DIST_TREE;
    if (btype === 2) {
      const hlit = readBits(5) + 257;
      const hdist = readBits(5) + 1;
      const hclen = readBits(4) + 4;
      const clLens = new Uint8Array(19);
      for (let i = 0; i < hclen; i += 1) clLens[CL_ORDER[i]] = readBits(3);
      const clTree = buildHuffmanTree(clLens);
      const totalLengths = hlit + hdist;
      const lengths = new Uint8Array(totalLengths);
      let idx = 0;
      while (idx < totalLengths) {
        const sym = decodeSym(clTree);
        if (sym < 16) {
          lengths[idx++] = sym;
        } else {
          const repeat = sym === 16 ? 3 + readBits(2) : sym === 17 ? 3 + readBits(3) : 11 + readBits(7);
          if (sym === 16 && idx === 0) {
            throw new Error('Corrupt deflate stream: repeat previous length on empty table');
          }
          if (idx + repeat > totalLengths) {
            throw new Error('Corrupt deflate stream: code length repeat exceeds symbol table');
          }
          const val = sym === 16 ? lengths[idx - 1] : 0;
          lengths.fill(val, idx, idx + repeat);
          idx += repeat;
        }
      }
      litTree = buildHuffmanTree(lengths.subarray(0, hlit));
      distTree = buildHuffmanTree(lengths.subarray(hlit));
    } else if (btype !== 1) {
      throw new Error('Unsupported deflate block type');
    }

    while (true) {
      const sym = decodeSym(litTree);
      if (sym < 256) {
        ensureCapacity(outLen + 1);
        out[outLen++] = sym;
      } else if (sym === 256) {
        break;
      } else {
        const lenIdx = sym - 257;
        if (lenIdx < 0 || lenIdx >= LEN_BASE.length) {
          throw new Error('Corrupt deflate stream: invalid length symbol');
        }
        const length = LEN_BASE[lenIdx] + (LEN_EXTRA[lenIdx] ? readBits(LEN_EXTRA[lenIdx]) : 0);
        const distIdx = decodeSym(distTree);
        if (distIdx < 0 || distIdx >= DIST_BASE.length) {
          throw new Error('Corrupt deflate stream: invalid distance symbol');
        }
        const distance = DIST_BASE[distIdx] + (DIST_EXTRA[distIdx] ? readBits(DIST_EXTRA[distIdx]) : 0);
        if (distance <= 0 || distance > outLen) {
          throw new Error('Corrupt deflate stream: invalid back-reference distance');
        }
        ensureCapacity(outLen + length);
        if (distance >= length) {
          out.copyWithin(outLen, outLen - distance, outLen - distance + length);
          outLen += length;
        } else {
          for (let i = 0; i < length; i += 1) {
            out[outLen] = out[outLen - distance];
            outLen += 1;
          }
        }
      }
    }
  } while (!bfinal);

  return out.subarray(0, outLen);
}

function extractTextOperators(content) {
  const blocks = [];
  const btPattern = /\bBT\b([\s\S]*?)\bET\b/g;
  let block;
  while ((block = btPattern.exec(content))) {
    const parts = [];
    const body = block[1];
    const tjPattern = /(\((?:\\.|[^\\)])*\)|<[^>]*>)\s*Tj/g;
    let tj;
    while ((tj = tjPattern.exec(body))) {
      parts.push(decodePdfString(tj[1]));
    }
    const tjArrayPattern = /\[([\s\S]*?)\]\s*TJ/g;
    let tjArray;
    while ((tjArray = tjArrayPattern.exec(body))) {
      const itemPattern = /(\((?:\\.|[^\\)])*\)|<[^>]*>)/g;
      let item;
      while ((item = itemPattern.exec(tjArray[1]))) {
        parts.push(decodePdfString(item[1]));
      }
    }
    const joined = parts.join('').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
    if (joined.trim()) blocks.push(joined);
  }
  return blocks.join('\n');
}

function extractInfoDictionary(source) {
  const info = {};
  const infoRef = source.match(/\/Info\s+(\d+)\s+(\d+)\s+R/);
  let haystack = source;
  if (infoRef) {
    const objectPattern = new RegExp(
      `${infoRef[1]}\\s+${infoRef[2]}\\s+obj\\s*(<<[\\s\\S]*?>>)`,
      'm'
    );
    const objectMatch = source.match(objectPattern);
    if (objectMatch) haystack = objectMatch[1];
  }
  for (let i = 0; i < INFO_KEY_PATTERNS.length; i += 1) {
    const entry = INFO_KEY_PATTERNS[i];
    const match = haystack.match(entry.regex);
    if (!match) continue;
    const value = decodePdfString(match[1]).trim();
    if (!value) continue;
    info[entry.outputKey] = entry.isDate ? parsePdfDate(value) : value;
  }
  return info;
}

function decodePdfString(token) {
  if (!token) return '';
  if (token.startsWith('<') && token.endsWith('>')) {
    const hex = token.slice(1, -1).replace(/\s+/g, '');
    const padded = hex.length % 2 === 0 ? hex : `${hex}0`;
    const bytes = [];
    for (let index = 0; index < padded.length; index += 2) {
      bytes.push(parseInt(padded.slice(index, index + 2), 16));
    }
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      let text = '';
      for (let index = 2; index + 1 < bytes.length; index += 2) {
        text += String.fromCharCode((bytes[index] << 8) | bytes[index + 1]);
      }
      return text;
    }
    return bytesToLatin1(bytes);
  }
  if (!(token.startsWith('(') && token.endsWith(')'))) return token;
  const inner = token.slice(1, -1);
  let output = '';
  for (let index = 0; index < inner.length; index += 1) {
    const current = inner[index];
    if (current !== '\\') {
      output += current;
      continue;
    }
    const next = inner[index + 1];
    if (next === 'n') {
      output += '\n';
      index += 1;
    } else if (next === 'r') {
      output += '\r';
      index += 1;
    } else if (next === 't') {
      output += '\t';
      index += 1;
    } else if (next === 'b') {
      output += '\b';
      index += 1;
    } else if (next === 'f') {
      output += '\f';
      index += 1;
    } else if (next === '\\' || next === '(' || next === ')') {
      output += next;
      index += 1;
    } else if (next >= '0' && next <= '7') {
      let octal = next;
      let consumed = 1;
      while (consumed < 3 && index + 1 + consumed < inner.length) {
        const digit = inner[index + 1 + consumed];
        if (digit < '0' || digit > '7') break;
        octal += digit;
        consumed += 1;
      }
      output += String.fromCharCode(parseInt(octal, 8));
      index += consumed;
    } else if (next === '\n' || next === '\r') {
      index += next === '\r' && inner[index + 2] === '\n' ? 2 : 1;
    } else if (next != null) {
      output += next;
      index += 1;
    }
  }
  if (output.charCodeAt(0) === 0xfe && output.charCodeAt(1) === 0xff) {
    let text = '';
    for (let index = 2; index + 1 < output.length; index += 2) {
      text += String.fromCharCode((output.charCodeAt(index) << 8) | output.charCodeAt(index + 1));
    }
    return text;
  }
  return output;
}

function parsePdfDate(value) {
  const clean = String(value).replace(/^D:/, '');
  const match = clean.match(/^(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?/);
  if (!match) return value;
  const [, year, month = '01', day = '01', hour = '00', minute = '00', second = '00'] = match;
  const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}Z`;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? value : date.toISOString();
}

function truncateText(text, maxLength) {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength).trimEnd()}…`;
}

function clampPositiveInt(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(number)));
}

function stringToBytes(value) {
  const len = value.length;
  const bytes = new Uint8Array(len);
  for (let index = 0; index < len; index += 1) {
    bytes[index] = value.charCodeAt(index) & 0xff;
  }
  return bytes;
}

function bytesToLatin1(bytes) {
  const len = bytes.length;
  if (len === 0) return '';
  const chunkSize = 0x8000;
  if (len <= chunkSize) {
    return String.fromCharCode.apply(null, bytes);
  }
  const parts = [];
  for (let offset = 0; offset < len; offset += chunkSize) {
    const end = Math.min(len, offset + chunkSize);
    const slice = bytes instanceof Uint8Array ? bytes.subarray(offset, end) : bytes.slice(offset, end);
    parts.push(String.fromCharCode.apply(null, slice));
  }
  return parts.join('');
}

function decodeBase64ToBytes(base64) {
  const clean = String(base64).replace(/\s+/g, '');
  const len = clean.length;
  if (!len || (len & 3) !== 0) {
    throw Object.assign(new Error('Invalid Base64 PDF payload'), { code: 'PDF_INVALID_BASE64' });
  }
  let pad = 0;
  if (clean.charCodeAt(len - 1) === 61) {
    pad = clean.charCodeAt(len - 2) === 61 ? 2 : 1;
  }
  const outLen = (len >>> 2) * 3 - pad;
  const out = new Uint8Array(outLen);
  let outIdx = 0;

  for (let index = 0; index < len; index += 4) {
    const c1 = clean.charCodeAt(index);
    const c2 = clean.charCodeAt(index + 1);
    const c3 = clean.charCodeAt(index + 2);
    const c4 = clean.charCodeAt(index + 3);
    const enc1 = c1 < 128 ? BASE64_LOOKUP[c1] : -1;
    const enc2 = c2 < 128 ? BASE64_LOOKUP[c2] : -1;
    const isLast = index + 4 === len;
    const enc3 = isLast && pad === 2 && c3 === 61 ? 0 : (c3 < 128 ? BASE64_LOOKUP[c3] : -1);
    const enc4 = isLast && pad >= 1 && c4 === 61 ? 0 : (c4 < 128 ? BASE64_LOOKUP[c4] : -1);
    if (enc1 < 0 || enc2 < 0 || enc3 < 0 || enc4 < 0) {
      throw Object.assign(new Error('Invalid Base64 PDF payload'), { code: 'PDF_INVALID_BASE64' });
    }
    const triple = (enc1 << 18) | (enc2 << 12) | (enc3 << 6) | enc4;
    out[outIdx++] = (triple >>> 16) & 0xff;
    if (outIdx < outLen) out[outIdx++] = (triple >>> 8) & 0xff;
    if (outIdx < outLen) out[outIdx++] = triple & 0xff;
  }
  return out;
}

if (typeof module !== 'undefined') {
  module.exports = { execute };
}
execute;
