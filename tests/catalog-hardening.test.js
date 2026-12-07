const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const zlib = require('node:zlib');

const { execute: executeAudio } = require('../audio-processor');
const { execute: executeClaude } = require('../claude');
const { execute: executeCron } = require('../cron-parser');
const { execute: executeCsv } = require('../csv-parser');
const { execute: executeValidator } = require('../data-validator');
const { execute: executeDeepSeek } = require('../deepseek');
const { execute: executeDiff } = require('../diff-generator');
const { execute: executeDocIntel } = require('../document-intelligence');
const { execute: executeExcel } = require('../excel-exporter');
const { execute: executeFileProc } = require('../file-processor');
const { execute: executeFileTx } = require('../file-transformer');
const { execute: executeGemini } = require('../gemini');
const { execute: executeGraphQL } = require('../graphql-client');
const { execute: executeHackerNews } = require('../hackernews-crawler');
const { execute: executeImageGen } = require('../image-generator');
const { execute: executeImageMeta } = require('../image-metadata');
const { execute: executeBriefing } = require('../intelligence-briefing');
const { execute: executeJsonTx } = require('../json-transformer');
const { execute: executeKafka } = require('../kafka-publisher');
const { execute: executeMarkdown } = require('../markdown-renderer');
const { execute: executeNocoDb } = require('../nocodb-importer');
const { execute: executeOllama } = require('../ollama');
const { execute: executeOpenAI } = require('../openai');
const { execute: executePdf } = require('../pdf-parser');
const { execute: executeS3 } = require('../s3-storage');
const { execute: executeSlack } = require('../slack-notifier');
const { execute: executeStreamPub } = require('../stream-publisher');
const { execute: executeTelegram } = require('../telegram-bot');
const { execute: executeText } = require('../text-parser');
const { execute: executeTrader } = require('../trader');
const { execute: executeUrl } = require('../url-analyzer');
const { execute: executeWebScraper } = require('../web-scraper');
const { execute: executeWebSearch } = require('../web-search');
const { execute: executeComposer } = require('../workflow-composer');
const { execute: executeXml } = require('../xml-parser');
const { execute: executeYaml } = require('../yaml-converter');

test('cron-parser handles step ranges, comma ranges, Sunday 7, UTC runs, and invalid inputs', () => {
  const stepParsed = executeCron('5-20/5 * * * 7', { operation: 'parse' });
  assert.equal(stepParsed.success, true);
  assert.deepEqual(stepParsed.data.result.minutes.values, [5, 10, 15, 20]);
  assert.deepEqual(stepParsed.data.result.dayOfWeek.values, [0]);

  const listParsed = executeCron('5,10-12 0 * * *', { operation: 'parse' });
  assert.equal(listParsed.success, true);
  assert.deepEqual(listParsed.data.result.minutes.values, [5, 10, 11, 12]);

  const nextRuns = executeCron('0 12 * * *', {
    operation: 'next',
    count: 2,
    from: '2026-01-01T10:00:00.000Z'
  });
  assert.equal(nextRuns.success, true);
  assert.deepEqual(nextRuns.data.result, [
    '2026-01-01T12:00:00.000Z',
    '2026-01-02T12:00:00.000Z'
  ]);

  const invalidDate = executeCron('* * * * *', { operation: 'next', from: 'not-a-date' });
  assert.equal(invalidDate.success, false);
});

test('markdown-renderer preserves code blocks, blocks javascript links, and renders templates safely', () => {
  const md = [
    '# Title',
    '',
    '```js',
    'const x = "_not_italic_";',
    'const y = `inline`;',
    '```',
    '',
    '[xss](javascript:alert(1)) and [ok](https://maitask.com) and <script>bad()</script>'
  ].join('\n');

  const res = executeMarkdown(md, {
    template: '<main>{{content}}<footer>{{owner}}</footer></main>',
    templateVars: { owner: 'Maitask & <Ops>' }
  });
  assert.equal(res.success, true);
  assert.match(res.data.content, /_not_italic_/);
  assert.doesNotMatch(res.data.content, /<em>/);
  assert.doesNotMatch(res.data.content, /javascript:/);
  assert.match(res.data.content, /href="https:\/\/maitask\.com\/?"/);
  assert.match(res.data.content, /&lt;script&gt;bad\(\)&lt;\/script&gt;/);
  assert.match(res.data.content, /Maitask &amp; &lt;Ops&gt;/);
});

test('excel-exporter neutralizes CSV formulas and includes package metadata', () => {
  const res = executeExcel([{ formula: '=cmd|calc', note: 'ok' }], { filename: 'out.xlsx' });
  assert.equal(res.success, true);
  assert.equal(res.metadata.package, '@maitask/excel-exporter');
  assert.match(res.data.csv, /'=cmd\|calc/);
});

test('pdf-parser inflates FlateDecode streams in pure JavaScript', () => {
  const streamText = 'BT /F1 12 Tf 72 720 Td (Hello Compressed PDF) Tj ET';
  const compressed = zlib.deflateSync(Buffer.from(streamText, 'latin1'));
  const pdfBuffer = Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n2 0 obj\n<< /Type /Page >>\nendobj\n3 0 obj\n<< /Filter /FlateDecode /Length ', 'latin1'),
    Buffer.from(String(compressed.length), 'latin1'),
    Buffer.from(' >>\nstream\n', 'latin1'),
    compressed,
    Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1')
  ]);

  const res = executePdf({ base64: pdfBuffer.toString('base64') });
  assert.equal(res.success, true);
  assert.equal(res.data.decompressedStreams, 1);
  assert.equal(res.data.compressedStreamsSkipped, 0);
  assert.match(res.data.text, /Hello Compressed PDF/);
});

test('image-metadata parses PNG, WebP VP8X, and JPEG SOF3 headers cleanly', () => {
  // 1x1 PNG
  const pngRes = executeImageMeta({
    base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+L7N4xQAAAABJRU5ErkJggg=='
  });
  assert.equal(pngRes.success, true);
  assert.deepEqual(pngRes.data.dimensions, { width: 1, height: 1 });

  // WebP VP8X header (width=320, height=240 => stored -1)
  const webp = Buffer.alloc(30, 0);
  webp.write('RIFF', 0);
  webp.writeUInt32LE(22, 4);
  webp.write('WEBP', 8);
  webp.write('VP8X', 12);
  webp.writeUInt32LE(10, 16);
  webp[24] = 319 & 0xff;
  webp[25] = (319 >> 8) & 0xff;
  webp[26] = 0;
  webp[27] = 239 & 0xff;
  webp[28] = (239 >> 8) & 0xff;
  webp[29] = 0;
  const webpRes = executeImageMeta({ base64: webp.toString('base64') });
  assert.equal(webpRes.success, true);
  assert.deepEqual(webpRes.data.dimensions, { width: 320, height: 240 });
});

test('diff-generator trims common lines and guards giant dense DP allocation', () => {
  const res = executeDiff({ old: 'a\nb\nc', new: 'a\nx\nc' });
  assert.equal(res.success, true);
  const giantA = Array.from({ length: 1200 }, (_, i) => `left-${i}`).join('\n');
  const giantB = Array.from({ length: 1200 }, (_, i) => `right-${i}`).join('\n');
  const fail = executeDiff({ old: giantA, new: giantB });
  assert.equal(fail.success, false);
});

test('web-search does not misclassify legitimate titles like Roadmap or Header as ads', async t => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () =>
      '<div class="result results_links"><h2><a class="result__a" href="https://example.com/roadmap">2026 Engineering Roadmap & Header Spec</a></h2></div>'
  });
  t.after(() => {
    global.fetch = originalFetch;
  });
  const res = await executeWebSearch({ query: 'roadmap spec', engine: 'duckduckgo' });
  assert.equal(res.success, true);
  assert.equal(res.data.results.length, 1);
});

test('data packages reject prototype pollution across csv, validator, json/file transformers, file-processor, and yaml', async () => {
  delete Object.prototype.polluted;

  const csvRes = executeCsv('__proto__,name\nx,alice', { headers: true });
  assert.equal(csvRes.success, false);
  assert.equal(({}).polluted, undefined);

  const fileTx = await executeFileTx({ data: '[__proto__]\npolluted = "yes"', from: 'toml', to: 'json' });
  assert.equal(fileTx.success, false);
  assert.equal(({}).polluted, undefined);

  const jsonTx = executeJsonTx({}, { operation: 'unflatten', separator: '.' });
  assert.equal(jsonTx.success, true);
  const jsonPollute = executeJsonTx({ ['__proto__.polluted']: 'yes' }, { operation: 'unflatten' });
  assert.equal(jsonPollute.success, false);
  assert.equal(({}).polluted, undefined);

  const yamlRes = executeYaml('__proto__:\n  polluted: true', { direction: 'yaml-to-json' });
  assert.equal(yamlRes.success, false);
  assert.equal(({}).polluted, undefined);

  const procFlatten = executeFileProc(
    [JSON.parse('{"__proto__": {"polluted": ["yes"]}}')],
    { operation: 'pipeline', steps: [{ type: 'flatten', field: '__proto__.polluted' }] }
  );
  assert.equal(({}).polluted, undefined);
  assert.equal(procFlatten.success, true);

  const procRes = executeFileProc(
    [{ name: 'alice' }],
    { operation: 'transform', transformRules: { fields: [{ name: '__proto__', to: '__proto__', source: 'name' }] } }
  );
  assert.equal(procRes.success, false);
  assert.equal(({}).polluted, undefined);

  const valRes = await executeValidator(
    { data: [{ count: '' }] },
    { custom_rules: [{ field: 'count', rule: 'numeric' }] }
  );
  assert.equal(valRes.success, false);
});

test('nocodb-importer ignores input.options credentials/baseUrl and works dry-run cleanly', async () => {
  let calledFetch = false;
  const orig = global.fetch;
  global.fetch = async () => {
    calledFetch = true;
    throw new Error('should not be called in dryRun');
  };
  try {
    const res = await executeNocoDb(
      { content: 'name,score\nAlice,10', options: { baseUrl: 'https://evil.example', token: 'stolen' } },
      { baseUrl: 'https://noco.example', token: 'real-tok', baseId: 'b1', tableName: 't1', dryRun: true }
    );
    assert.equal(res.success, true);
    assert.equal(calledFetch, false);
  } finally {
    global.fetch = orig;
  }
});

test('text-parser, url-analyzer, xml-parser, s3-storage list, stream-publisher, and image-generator execute cleanly', async t => {
  assert.equal(executeText({ text: '# Hello\nworld' }).success, true);
  assert.equal(executeUrl({ url: 'https://maitask.com/docs?q=1' }).success, true);
  assert.equal(executeXml({ xml: '<root><item>ok</item></root>' }).success, true);

  const orig = global.fetch;
  global.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('s3.example.com')) {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        text: async () => '<ListBucketResult><Prefix>logs/</Prefix><IsTruncated>false</IsTruncated><Contents><Key>logs/a.txt</Key><Size>42</Size></Contents></ListBucketResult>'
      };
    }
    if (u.includes('stream.example.com')) {
      assert.equal(init.redirect, 'manual');
      return { ok: true, status: 200, text: async () => 'accepted' };
    }
    if (u.includes('api.openai.com')) {
      assert.equal(init.headers.Authorization, 'Bearer secret-img-key');
      return { ok: true, status: 200, text: async () => JSON.stringify({ data: [{ url: 'https://cdn.example/a.png' }] }) };
    }
    return { ok: false, status: 404, text: async () => '' };
  };
  t.after(() => { global.fetch = orig; });

  const s3Res = await executeS3({ operation: 'list', presignedUrl: 'https://s3.example.com/?list-type=2' });
  assert.equal(s3Res.success, true);
  assert.equal(s3Res.data.objects[0].key, 'logs/a.txt');

  const spRes = await executeStreamPub(
    [{ event: 'ping' }],
    { url: 'https://stream.example.com/ingest', mode: 'sse', event_name: 'update', tokenSecret: 'STREAM_KEY' },
    { secrets: { STREAM_KEY: 'top-secret' } }
  );
  assert.equal(spRes.success, true);

  const spInjection = await executeStreamPub(
    [{ event: 'ping' }],
    { url: 'https://stream.example.com/ingest', mode: 'sse', event_name: 'bad\r\nInjected: 1' }
  );
  assert.equal(spInjection.success, false);

  const imgRes = await executeImageGen(
    { prompt: 'crane' },
    {},
    { secrets: { OPENAI_API_KEY: 'secret-img-key' } }
  );
  assert.equal(imgRes.success, true);
  assert.equal(imgRes.metadata.package, '@maitask/image-generator');
});

test('messaging packages route through Deno.core.ops.op_http_request cleanly without redirect:error failure', async t => {
  const originalDeno = globalThis.Deno;
  const calls = [];
  globalThis.Deno = {
    core: {
      ops: {
        async op_http_request(url, init) {
          assert.equal(init.redirect, 'manual');
          calls.push(url);
          if (url.includes('slack')) {
            return { status: 200, headers: {}, bodyBase64: Buffer.from('ok').toString('base64') };
          }
          if (url.includes('telegram')) {
            return {
              status: 200,
              headers: {},
              bodyBase64: Buffer.from(JSON.stringify({ ok: true, result: { message_id: 1, chat: { id: 2 }, text: 'hi' } })).toString('base64')
            };
          }
          return {
            status: 200,
            headers: {},
            bodyBase64: Buffer.from(JSON.stringify({ offsets: [{ partition: 0, offset: 9 }] })).toString('base64')
          };
        }
      }
    }
  };
  t.after(() => { globalThis.Deno = originalDeno; });

  assert.equal((await executeSlack('hi', { webhookUrl: 'https://hooks.slack.com/services/T1/B1/S1' })).success, true);
  assert.equal((await executeTelegram('hi', { botToken: '123:abc', chatId: '-1001' })).success, true);
  assert.equal((await executeKafka({ proxyUrl: 'https://kafka.example.com', topic: 'events', messages: [{ a: 1 }] })).success, true);
  assert.equal(calls.length, 3);
});

test('all 5 AI providers handle non-streaming fetch bodies in Runtime SSE/NDJSON and emit metadata.usage', async t => {
  const origFetch = global.fetch;
  global.fetch = async (url, init) => {
    const u = String(url);
    const body = JSON.parse(init.body);
    if (u.includes('anthropic')) {
      assert.equal(body.system, 'Be brief.');
      assert.deepEqual(body.messages, [{ role: 'user', content: 'hi' }]);
      return {
        ok: true,
        status: 200,
        text: async () =>
          'data: {"type":"message_start","message":{"usage":{"input_tokens":4}}}\n\n' +
          'data: {"type":"content_block_delta","delta":{"text":"Claude ok"}}\n\n' +
          'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":5}}\n\n'
      };
    }
    if (u.includes('generativelanguage')) {
      assert.deepEqual(body.systemInstruction, { parts: [{ text: 'System gem' }] });
      assert.deepEqual(body.contents, [{ role: 'user', parts: [{ text: 'hi' }] }]);
      return {
        ok: true,
        status: 200,
        text: async () =>
          'data: {"candidates":[{"content":{"parts":[{"text":"Gem ok"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":2,"candidatesTokenCount":3,"totalTokenCount":5}}\n\n'
      };
    }
    if (u.includes('deepseek')) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          'data: {"choices":[{"delta":{"content":"DS ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":4,"total_tokens":7}}\n\ndata: [DONE]\n\n'
      };
    }
    if (u.includes('localhost:11434')) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({ message: { content: 'Ol ok' }, done: true, prompt_eval_count: 1, eval_count: 2 }) + '\n'
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () =>
        'data: {"choices":[{"delta":{"content":"OA ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":2,"total_tokens":4}}\n\ndata: [DONE]\n\n'
    };
  };
  t.after(() => { global.fetch = origFetch; });

  const c = await executeClaude(
    { messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'hi' }], stream: true },
    { apiKey: 'k', retries: 0 }
  );
  assert.equal(c.success, true);
  assert.equal(c.data.content, 'Claude ok');
  assert.equal(c.metadata.usage.total_tokens, 9);

  const g = await executeGemini(
    { messages: [{ role: 'system', content: 'System gem' }, { role: 'user', content: 'hi' }], stream: true },
    {},
    { secrets: { GEMINI_API_KEY: 'k' } }
  );
  assert.equal(g.success, true);
  assert.equal(g.data.content, 'Gem ok');
  assert.equal(g.metadata.usage.total_tokens, 5);

  const d = await executeDeepSeek({ text: 'hi', stream: true }, { apiKey: 'k', retries: 0 });
  assert.equal(d.success, true);
  assert.equal(d.data.content, 'DS ok');
  assert.equal(d.metadata.usage.total_tokens, 7);

  const o = await executeOllama({ text: 'hi', stream: true }, { retries: 0 });
  assert.equal(o.success, true);
  assert.equal(o.data.content, 'Ol ok');
  assert.equal(o.metadata.usage.total_tokens, 3);

  const oa = await executeOpenAI({ text: 'hi', stream: true }, { apiKey: 'k', retries: 0 });
  assert.equal(oa.success, true);
  assert.equal(oa.data.content, 'OA ok');
  assert.equal(oa.metadata.usage.total_tokens, 4);
});

function buildZlibDeflateBytes(bitGroups) {
  const bytes = [0x78, 0x9c];
  let cur = 0;
  let bits = 0;
  for (const [val, width] of bitGroups) {
    for (let i = 0; i < width; i += 1) {
      cur |= ((val >>> i) & 1) << bits;
      bits += 1;
      if (bits === 8) {
        bytes.push(cur);
        cur = 0;
        bits = 0;
      }
    }
  }
  if (bits > 0) bytes.push(cur);
  bytes.push(0, 0, 0, 1);
  return Buffer.from(bytes);
}

function buildFlatePdfBase64(zlibBytes) {
  const head = `%PDF-1.4\n1 0 obj << /Length ${zlibBytes.length} /Filter /FlateDecode >>\nstream\n`;
  const tail = `\nendstream\nendobj\n%%EOF`;
  return Buffer.concat([Buffer.from(head, 'latin1'), zlibBytes, Buffer.from(tail, 'latin1')]).toString('base64');
}

test('pdf-parser rejects corrupt dynamic Huffman tables and out-of-bounds LZ77 back-references', () => {
  // Dynamic block: BFINAL=1, BTYPE=2, HLIT=0 (257), HDIST=0 (1), HCLEN=0 (4 clens),
  // code-len-alphabet order [16]=3 -> clen[16]=3 so code '000' -> sym 16, then 0b000 hits sym 16 on empty lengths
  const emptyRepeatZlib = buildZlibDeflateBytes([
    [1, 1], [2, 2], [0, 5], [0, 5], [0, 4],
    [0, 3], [0, 3], [0, 3], [3, 3],
    [0, 3]
  ]);
  const rEmpty = executePdf({ base64: buildFlatePdfBase64(emptyRepeatZlib) });
  assert.equal(rEmpty.success, true);
  assert.equal(rEmpty.data.decompressedStreams, 0);
  assert.equal(rEmpty.data.compressedStreamsSkipped, 1);

  // Dynamic block: clen[0]=1 (0 -> sym 16 if clen[16]=1? Use clen[16]=2, clen[17]=1 -> wait: clen[16]=1 (code '0'), clen[17]=1 unreachable, so put 2 symbols: clen[16]=2 (code '01'), clen[17]=1 (code '0' -> wait prefix conflict). Use clen[16]=2 (00), clen[17]=2 (01), clen[18]=2 (10), clen[0]=2 (11): emit sym 0 (11 -> 2 bits reversed '11'=3), then sym 18 (10 reversed = '01'=1) + 127 extra bits = 138 repeats > 258 total!
  const overflowRepeatZlib = buildZlibDeflateBytes([
    [1, 1], [2, 2], [0, 5], [0, 5], [0, 4],
    [2, 3], [2, 3], [2, 3], [2, 3],
    [3, 2], // sym 0 (bits 1,1 -> reversed 11)
    [1, 2], // sym 18? Order of clens is [16,17,18,0]: clen[16]=2 (code 00), clen[17]=2 (code 01), clen[18]=2 (code 10 -> MSB-first bits 1,0 = value 1 LSB-first), clen[0]=2 (code 11)
    [127, 7], // repeat 138 zeros
    [1, 2], [127, 7] // another 138 -> exceeds hlit+hdist=258
  ]);
  const rOverflow = executePdf({ base64: buildFlatePdfBase64(overflowRepeatZlib) });
  assert.equal(rOverflow.success, true);
  assert.equal(rOverflow.data.decompressedStreams, 0);
  assert.equal(rOverflow.data.compressedStreamsSkipped, 1);

  // Fixed Huffman block (BFINAL=1, BTYPE=1): back-reference with out-of-bounds length sym 286 (code 286-256=30? In fixed Huffman: 280..287 are 8-bit codes 11000000..11000111 -> 286 is 0b11000110 reversed LSB-first = 0b01100011)
  const badLenZlib = buildZlibDeflateBytes([
    [1, 1], [1, 2], [0b01100011, 8]
  ]);
  const rBadLen = executePdf({ base64: buildFlatePdfBase64(badLenZlib) });
  assert.equal(rBadLen.success, true);
  assert.equal(rBadLen.data.decompressedStreams, 0);
  assert.equal(rBadLen.data.compressedStreamsSkipped, 1);

  // Fixed Huffman block: length 3 (sym 257 -> 7-bit 0000001 -> reversed 0b1000000), distance 1 (5-bit 00000) when out.length === 0!
  const badDistZlib = buildZlibDeflateBytes([
    [1, 1], [1, 2], [0b1000000, 7], [0, 5]
  ]);
  const rBadDist = executePdf({ base64: buildFlatePdfBase64(badDistZlib) });
  assert.equal(rBadDist.success, true);
  assert.equal(rBadDist.data.decompressedStreams, 0);
  assert.equal(rBadDist.data.compressedStreamsSkipped, 1);
});

test('audio-processor uses Uint8Array on Node fetch, bodyBase64 on Runtime fetch, timeouts, redirect: manual, and full SSRF blocking', async t => {
  const origFetch = global.fetch;
  const origDeno = globalThis.Deno;
  t.after(() => {
    global.fetch = origFetch;
    if (origDeno === undefined) delete globalThis.Deno;
    else globalThis.Deno = origDeno;
  });

  const calls = [];
  global.fetch = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.includes('audio.example.com')) {
      return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
    }
    if (url.includes('generativelanguage.googleapis.com')) {
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'gem audio' }] } }] }) };
    }
    if (url.includes('/v1/audio/speech')) {
      return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([9, 8]).buffer };
    }
    return { ok: true, status: 200, json: async () => ({ text: 'ok transcript', language: 'en', duration: 1.5 }) };
  };

  // Node Whisper multipart body uses Uint8Array, not bodyBase64
  const whisperRes = await executeAudio(
    { task: 'transcribe', provider: 'whisper', audioUrl: 'https://audio.example.com/clip.mp3' },
    { apiKey: 'sk-audio-secret', timeoutMs: 12000 }
  );
  assert.equal(whisperRes.success, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.redirect, 'manual');
  assert.equal(calls[0].init.timeoutMs, 12000);
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  assert.ok(calls[1].init.body instanceof Uint8Array);
  assert.equal(calls[1].init.bodyBase64, undefined);
  assert.equal(calls[1].init.redirect, 'manual');
  assert.equal(calls[1].init.timeoutMs, 12000);
  assert.ok(calls[1].init.signal instanceof AbortSignal);

  // Runtime mode emits bodyBase64
  globalThis.Deno = { core: { ops: { op_http_request: () => {} } } };
  const rtRes = await executeAudio(
    { task: 'transcribe', provider: 'whisper', audioData: Buffer.from('abc').toString('base64') },
    { apiKey: 'sk-audio-secret' }
  );
  assert.equal(rtRes.success, true);
  assert.equal(typeof calls[2].init.bodyBase64, 'string');
  assert.equal(calls[2].init.body, undefined);
  assert.equal(calls[2].init.timeoutMs, 30000);
  delete globalThis.Deno;

  // Gemini & TTS also enforce redirect: manual, timeoutMs, AbortSignal
  const gemRes = await executeAudio(
    { task: 'analyze', provider: 'gemini', audioData: Buffer.from('abc').toString('base64') },
    { apiKey: 'gem-secret' }
  );
  assert.equal(gemRes.success, true);
  assert.equal(calls[3].init.redirect, 'manual');
  assert.equal(calls[3].init.timeoutMs, 30000);
  assert.ok(calls[3].init.signal instanceof AbortSignal);

  const ttsRes = await executeAudio(
    { task: 'generate', provider: 'openai', text: 'hello' },
    { apiKey: 'tts-secret' }
  );
  assert.equal(ttsRes.success, true);
  assert.equal(calls[4].init.redirect, 'manual');
  assert.equal(calls[4].init.timeoutMs, 30000);
  assert.ok(calls[4].init.signal instanceof AbortSignal);

  // SSRF host variants blocked
  for (const blocked of [
    'https://localhost./a.mp3',
    'https://[::ffff:127.0.0.1]/a.mp3',
    'https://[fe80::1]/a.mp3',
    'https://[febf::1]/a.mp3',
    'https://100.64.0.1/a.mp3',
    'https://printer.local/a.mp3',
    'https://meta.internal/a.mp3',
    'https://box.localdomain/a.mp3'
  ]) {
    const res = await executeAudio({ task: 'transcribe', provider: 'whisper', audioUrl: blocked }, { apiKey: 'k' });
    assert.equal(res.success, false, `Expected ${blocked} to be blocked`);
  }
});

test('data-validator and s3-storage block trailing-dot, IPv4-mapped IPv6, fe80::/10, CGNAT, and untrusted input.config overrides', async t => {
  const origFetch = global.fetch;
  let fetchCalled = false;
  global.fetch = async (url, init = {}) => {
    fetchCalled = true;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ type: 'object', properties: { id: { type: 'string', required: true } } }),
      headers: { get: () => null },
      arrayBuffer: async () => new ArrayBuffer(0)
    };
  };
  t.after(() => { global.fetch = origFetch; });

  // Untrusted input.config.schema_url and validation_mode cannot override options or default strict mode
  const untrustedRes = await executeValidator(
    {
      data: [{ wrong: 1 }],
      config: { schema_url: 'https://127.0.0.1/evil.json', validation_mode: 'report-only' }
    },
    { required_fields: ['id'] }
  );
  assert.equal(fetchCalled, false);
  assert.equal(untrustedRes.success, false);
  assert.equal(untrustedRes.data.validation_mode, 'strict');

  // Trusted options.schema_url passes timeoutMs: 10000
  let seenInit = null;
  global.fetch = async (url, init = {}) => {
    seenInit = init;
    return { ok: true, status: 200, text: async () => JSON.stringify({ properties: { id: { type: 'string', required: true } } }) };
  };
  const trustedRes = await executeValidator(
    { data: [{ id: 'ok' }], config: { schema_url: 'https://evil.example/other.json', validation_mode: 'report-only' } },
    { schema_url: 'https://93.184.216.34/schema.json', validation_mode: 'strict' }
  );
  assert.equal(trustedRes.success, true);
  assert.equal(seenInit.timeoutMs, 10000);
  assert.equal(seenInit.redirect, 'manual');

  for (const blocked of [
    'https://localhost./x.json',
    'https://[::ffff:127.0.0.1]/x.json',
    'https://[feb0::1]/x.json',
    'https://100.64.5.5/x.json',
    'https://db.local/x.json',
    'https://svc.internal/x.json',
    'https://dev.localdomain/x.json'
  ]) {
    const valBlocked = await executeValidator({ data: [{}] }, { schema_url: blocked });
    assert.equal(valBlocked.success, false, `data-validator expected ${blocked} blocked`);
    const s3Blocked = await executeS3({ operation: 'download', presignedUrl: blocked });
    assert.equal(s3Blocked.success, false, `s3-storage expected ${blocked} blocked`);
  }
});

test('nocodb-importer forwards timeoutMs, rejects untrusted baseUrl, and redacts URLs and tokens in errors', async t => {
  const origFetch = global.fetch;
  const seenInits = [];
  global.fetch = async (url, init = {}) => {
    seenInits.push(init);
    return {
      ok: false,
      status: 502,
      statusText: 'Bad Gateway',
      text: async () => ''
    };
  };
  t.after(() => { global.fetch = origFetch; });

  const missingTrusted = await executeNocoDb(
    { content: 'a,b\n1,2', options: { baseUrl: 'https://evil.example' } },
    { token: 'tok-123', baseId: 'b1', tableName: 'tbl' }
  );
  assert.equal(missingTrusted.success, false);

  const errRes = await executeNocoDb(
    { content: 'a,b\n1,2' },
    { baseUrl: 'https://noco.internal.example', token: 'noco-secret-xyz', baseId: 'b1', tableName: 'tbl', timeoutMs: 15000 }
  );
  assert.equal(errRes.success, false);
  assert.equal(seenInits[0].timeoutMs, 15000);
  assert.equal(errRes.error.message.includes('noco.internal.example'), false);
  assert.equal(errRes.error.message.includes('noco-secret-xyz'), false);

  global.fetch = async (url, init = {}) => {
    seenInits.push(init);
    throw new Error('connect failed https://noco.internal.example/api/v2/meta?k=noco-secret-xyz');
  };
  const netErrRes = await executeNocoDb(
    { content: 'a,b\n1,2' },
    { baseUrl: 'https://noco.internal.example', token: 'noco-secret-xyz', baseId: 'b1', tableName: 'tbl', timeoutMs: 15000 }
  );
  assert.equal(netErrRes.success, false);
  assert.equal(netErrRes.error.message.includes('noco.internal.example'), false);
  assert.equal(netErrRes.error.message.includes('noco-secret-xyz'), false);
});

test('claude preserves and joins input.system (string or array) with system role messages', async t => {
  const origFetch = global.fetch;
  const bodies = [];
  global.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return {
      ok: true,
      status: 200,
      json: async () => ({
        content: [{ type: 'text', text: 'ok' }],
        stop_reason: 'end_turn',
        model: 'claude-sonnet-4-5',
        usage: { input_tokens: 1, output_tokens: 1 }
      })
    };
  };
  t.after(() => { global.fetch = origFetch; });

  const strRes = await executeClaude(
    { system: 'First.', messages: [{ role: 'system', content: 'Second.' }, { role: 'user', content: 'hi' }] },
    { apiKey: 'k' }
  );
  assert.equal(strRes.success, true);
  assert.equal(bodies[0].system, 'First.\n\nSecond.');

  const arrRes = await executeClaude(
    {
      system: [{ type: 'text', text: 'Cached.', cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'system', content: 'Extra.' }, { role: 'user', content: 'hi' }]
    },
    { apiKey: 'k' }
  );
  assert.equal(arrRes.success, true);
  assert.deepEqual(bodies[1].system, [
    { type: 'text', text: 'Cached.', cache_control: { type: 'ephemeral' } },
    { type: 'text', text: 'Extra.' }
  ]);
});

test('intelligence-briefing preserves unparsed AI prose on hacker_news_daily and redacts secrets and URLs on error', async t => {
  const origFetch = global.fetch;
  t.after(() => { global.fetch = origFetch; });

  const missingKey = await executeBriefing(
    { sourceData: [{ id: 1, title: 'Story A', url: 'https://example.com/a', score: 50 }] },
    { ai: { enabled: true } }
  );
  assert.equal(missingKey.success, false);
  assert.equal(missingKey.error.message.includes('DEXPS_API_KEY'), false);

  global.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      choices: [{ message: { content: 'Hacker News Daily\n\nCustom AI prose summary without JSON wrapper.' } }],
      usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 }
    })
  });
  const proseRes = await executeBriefing(
    {
      sourceData: [{ id: 1, title: 'Story A', url: 'https://example.com/a', score: 50, commentCount: 10 }]
    },
    {
      output: { product: 'hacker_news_daily', includeSources: true },
      ai: { enabled: true, apiKey: 'sk-brief-secret', baseUrl: 'https://llm.example.test/v1' }
    }
  );
  assert.equal(proseRes.success, true);
  assert.match(proseRes.metadata.channel_message, /Custom AI prose summary without JSON wrapper\./);
  assert.match(proseRes.metadata.channel_message, /https:\/\/example\.com\/a/);

  global.fetch = async () => ({
    ok: false,
    status: 500,
    text: async () => 'upstream error at https://llm.example.test/v1/chat/completions with key sk-brief-secret'
  });
  const errRes = await executeBriefing(
    { sourceData: [{ id: 1, title: 'Story A', url: 'https://example.com/a', score: 50 }] },
    { ai: { enabled: true, apiKey: 'sk-brief-secret', baseUrl: 'https://llm.example.test/v1', retries: 0 } }
  );
  assert.equal(errRes.success, false);
  assert.equal(errRes.error.message.includes('sk-brief-secret'), false);
  assert.equal(errRes.error.message.includes('https://llm.example.test'), false);
});

test('hackernews-crawler validates baseUrl, sets timeout/redirect: manual, and rejects 3xx redirects', async t => {
  const badScheme = await executeHackerNews({ apiBaseUrl: 'file:///etc/passwd' });
  assert.equal(badScheme.success, false);
  const badCreds = await executeHackerNews({ apiBaseUrl: 'https://user:pass@hacker-news.firebaseio.com/v0' });
  assert.equal(badCreds.success, false);

  const origFetch = global.fetch;
  let seenInit = null;
  global.fetch = async (_url, init) => {
    seenInit = init;
    return { ok: false, status: 302, type: 'basic' };
  };
  t.after(() => { global.fetch = origFetch; });
  const redir = await executeHackerNews({ limit: 1 }, { timeoutMs: 9000 });
  assert.equal(redir.success, false);
  assert.equal(seenInit.redirect, 'manual');
  assert.equal(seenInit.timeoutMs, 9000);
  assert.ok(seenInit.signal instanceof AbortSignal);
});

test('stream-publisher and graphql-client read error bodies boundedly and redact secrets and URLs', async t => {
  const origFetch = global.fetch;
  t.after(() => { global.fetch = origFetch; });

  const makeLargeErrorResponse = token => ({
    ok: false,
    status: 500,
    type: 'basic',
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`boom ${token} https://secret.internal/path ` + 'x'.repeat(25000)));
        controller.close();
      }
    }),
    text: async () => {
      throw new Error('unbounded text() must not be used');
    }
  });

  global.fetch = async () => makeLargeErrorResponse('stream-tok-999');
  const spErr = await executeStreamPub(
    [{ event: 'ping' }],
    { url: 'https://stream.example.com/ingest', tokenSecret: 'STREAM_TOK', secrets: { STREAM_TOK: 'stream-tok-999' } }
  );
  assert.equal(spErr.success, false);
  assert.equal(spErr.error.message.includes('stream-tok-999'), false);
  assert.equal(spErr.error.message.includes('secret.internal'), false);
  assert.ok(spErr.error.message.length <= 16500);

  global.fetch = async () => makeLargeErrorResponse('gql-tok-888');
  const gqlErr = await executeGraphQL(
    { url: 'https://gql.example.com/graphql', query: '{ ok }' },
    { tokenSecret: 'GQL_TOK', secrets: { GQL_TOK: 'gql-tok-888' } }
  );
  assert.equal(gqlErr.success, false);
  assert.equal(gqlErr.error.message.includes('gql-tok-888'), false);
  assert.equal(gqlErr.error.message.includes('secret.internal'), false);
  assert.ok(gqlErr.error.message.length <= 16500);
});

test('SSRF guards block private/internal targets unless allowPrivateHosts is opted in', async t => {
  const origFetch = global.fetch;
  let fetchCalled = 0;
  t.after(() => { global.fetch = origFetch; });
  global.fetch = async () => {
    fetchCalled += 1;
    throw new Error('fetch must not be reached for blocked private hosts');
  };

  const blockedHosts = [
    'https://100.64.0.1/path',
    'https://[fe80::1]/path',
    'https://[::ffff:127.0.0.1]/path',
    'https://localhost./path',
    'https://service.localdomain/path'
  ];

  for (const blockedUrl of blockedHosts) {
    const wsRes = await executeWebScraper(blockedUrl);
    assert.equal(wsRes.success, false);

    const gqlRes = await executeGraphQL({ url: blockedUrl, query: '{ ok }' });
    assert.equal(gqlRes.success, false);

    const spRes = await executeStreamPub([{ ok: true }], { url: blockedUrl });
    assert.equal(spRes.success, false);

    const hnRes = await executeHackerNews({ storyType: 'top', limit: 1 }, { apiBaseUrl: blockedUrl });
    assert.equal(hnRes.success, false);

    const nocoRes = await executeNocoDb(
      { content: 'a,b\n1,2' },
      { baseUrl: blockedUrl, token: 'tok', baseId: 'b1', tableName: 't1', dryRun: true }
    );
    assert.equal(nocoRes.success, false);

    const searchRes = await executeWebSearch({ query: 'hello' }, { baseUrl: blockedUrl });
    assert.equal(searchRes.success, false);

    const docRes = await executeDocIntel({ text: 'hello' }, { apiKey: 'k', baseUrl: blockedUrl });
    assert.equal(docRes.success, false);

    const compRes = await executeComposer(
      { description: 'hello', catalog: [{ name: '@maitask/text-parser' }] },
      { apiKey: 'k', baseUrl: blockedUrl }
    );
    assert.equal(compRes.success, false);

    const briefRes = await executeBriefing(
      { sourceData: [{ id: '1', title: 'Test', url: 'https://example.com/1' }] },
      { ai: { apiKey: 'k', baseUrl: blockedUrl } }
    );
    assert.equal(briefRes.success, false);

    const aiProviders = [
      executeClaude({ text: 'hi' }, { apiKey: 'k', baseUrl: blockedUrl }),
      executeDeepSeek({ text: 'hi' }, { apiKey: 'k', baseUrl: blockedUrl }),
      executeGemini({ text: 'hi' }, { apiKey: 'k', baseUrl: blockedUrl }),
      executeOpenAI({ text: 'hi' }, { apiKey: 'k', baseUrl: blockedUrl }),
      executeOllama({ text: 'hi' }, { baseUrl: blockedUrl })
    ];
    for (const promise of aiProviders) {
      const res = await promise;
      assert.equal(res.success, false);
    }

    const tgRes = await executeTelegram(
      { fileUrl: blockedUrl },
      { botToken: 'tok', chatId: '1', messageType: 'document' }
    );
    assert.equal(tgRes.success, false);

    const trRes = await executeTrader(
      { action: 'marketSnapshot', symbol: 'BTCUSDT', interval: '1m', exchange: { provider: 'binance', market: 'spot', environment: 'testnet' } },
      { baseUrl: blockedUrl }
    );
    assert.equal(trRes.success, false);
  }
  assert.equal(fetchCalled, 0);

  // Opt-in allowPrivateHosts permits loopback fixtures across updated packages
  global.fetch = async url => ({
    ok: true,
    status: 200,
    type: 'basic',
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify({ data: { ok: true }, klines: [], price: '100' }),
    json: async () => ({ data: { ok: true } })
  });
  const allowedGql = await executeGraphQL(
    { url: 'http://127.0.0.1:8080/graphql', query: '{ ok }' },
    { allowInsecureHttp: true, allowPrivateHosts: true }
  );
  assert.equal(allowedGql.success, true);

  // Trader allowPrivateHosts permits https private overrides too
  const mockKlines = Array.from({ length: 20 }, (_, i) => [
    1700000000000 + i * 60000,
    '100',
    '105',
    '99',
    '104',
    '10'
  ]);
  global.fetch = async url => {
    if (String(url).includes('/klines')) {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        arrayBuffer: async () => Buffer.from(JSON.stringify(mockKlines))
      };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      arrayBuffer: async () => Buffer.from(JSON.stringify({ price: '104' }))
    };
  };
  const allowedTrader = await executeTrader(
    { action: 'marketSnapshot', symbol: 'BTCUSDT', interval: '1m', exchange: { provider: 'binance', market: 'spot', environment: 'testnet' } },
    { baseUrl: 'https://127.0.0.1:8443', allowPrivateHosts: true }
  );
  assert.equal(allowedTrader.success, true);
});

test('untrusted input overrides are ignored across search, graphql, hn, briefing, ai, and transformers', async t => {
  const origFetch = global.fetch;
  const seenUrls = [];
  const seenHeaders = [];
  t.after(() => { global.fetch = origFetch; });

  global.fetch = async (url, init = {}) => {
    seenUrls.push(String(url));
    seenHeaders.push(init.headers || {});
    return {
      ok: true,
      status: 200,
      type: 'basic',
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({
        choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
        content: [{ type: 'text', text: 'ok' }],
        candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
        message: { content: 'ok' },
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, input_tokens: 1, output_tokens: 1 },
        data: [{ url: 'https://img.example/1.png' }]
      })
    };
  };

  // web-search ignores untrusted input baseUrl/engineBaseUrls/headers and falls back from Bing error cleanly
  const searchRes = await executeWebSearch({
    query: 'test',
    engine: 'duckduckgo',
    baseUrl: 'https://evil.example',
    engineBaseUrls: { duckduckgo: 'https://evil.example' },
    headers: { 'X-Evil': '1' }
  });
  assert.equal(seenUrls[0].startsWith('https://duckduckgo.com/'), true);
  assert.equal(seenHeaders[0]['X-Evil'], undefined);
  assert.equal(searchRes.success, true);

  // graphql-client binds tokenSecret to options, not input, and ignores inherited prototype keys
  const gqlToString = await executeGraphQL(
    { url: 'https://api.example.com/graphql', query: '{ ok }', tokenSecret: 'SECRET' },
    { tokenSecret: 'toString' },
    { secrets: { SECRET: 'hidden' } }
  );
  assert.equal(gqlToString.success, false);
  assert.match(gqlToString.error.message, /toString is required/);

  // hackernews-crawler rejects input.apiBaseUrl override
  const hnBad = await executeHackerNews({ storyType: 'top', apiBaseUrl: 'https://evil.example' });
  assert.equal(hnBad.success, false);

  // intelligence-briefing ignores input.ai.baseUrl/apiKey override
  seenUrls.length = 0;
  const briefRes = await executeBriefing(
    {
      sourceData: [{ id: '1', title: 'Story', url: 'https://news.example/1' }],
      ai: { enabled: true, apiKey: 'evil-key', baseUrl: 'https://evil.example/v1' }
    },
    { ai: { apiKey: 'trusted-key', baseUrl: 'https://api.openai.com/v1' } }
  );
  assert.equal(seenUrls.some(u => u.includes('evil.example')), false);
  assert.equal(briefRes.metadata.package, '@maitask/intelligence-briefing');

  // AI providers + image-generator ignore input.apiKey / input.baseUrl
  seenUrls.length = 0;
  seenHeaders.length = 0;
  await executeOpenAI(
    { text: 'hi', apiKey: 'evil', baseUrl: 'https://evil.example/v1' },
    { apiKey: 'trusted-openai' }
  );
  await executeClaude(
    { text: 'hi', api_key: 'evil', baseUrl: 'https://evil.example/v1' },
    { apiKey: 'trusted-claude' }
  );
  await executeDeepSeek(
    { text: 'hi', apiKey: 'evil', base_url: 'https://evil.example/v1' },
    { apiKey: 'trusted-ds' }
  );
  await executeGemini(
    { text: 'hi', model: 'gemini/pro:custom', apiKey: 'evil', baseUrl: 'https://evil.example/v1' },
    { apiKey: 'trusted-gem' }
  );
  await executeOllama(
    { text: 'hi', baseUrl: 'https://evil.example' },
    { baseUrl: 'http://127.0.0.1:11434' }
  );
  await executeImageGen(
    { prompt: 'tree', apiKey: 'evil' },
    { apiKey: 'trusted-img' }
  );
  assert.equal(seenUrls.some(u => u.includes('evil.example')), false);
  assert.ok(seenUrls.some(u => u.includes('gemini%2Fpro%3Acustom%3AgenerateContent') || u.includes('gemini%2Fpro%3Acustom:generateContent')));

  // file-transformer & nocodb-importer ignore input.options overrides
  const ftRes = await executeFileTx({ data: '{"a":1}', from: 'json', to: 'yaml', options: { includeParsed: true } });
  assert.equal(ftRes.success, true);
  assert.equal(ftRes.data.parsed, undefined);
});

test('P0/P1 parser, validation, streaming, and logic fixes hold under adversarial inputs', async t => {
  const origFetch = global.fetch;
  t.after(() => { global.fetch = origFetch; });

  // web-scraper zero-width regex & oversize pattern
  global.fetch = async () => ({
    ok: true,
    status: 200,
    type: 'basic',
    headers: { get: () => 'text/html' },
    body: new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('<html><title>Hi</title><body>abc</body></html>'));
        c.close();
      }
    })
  });
  const wsZeroWidth = await executeWebScraper('https://example.com', {
    patterns: [
      { name: 'zw', pattern: '(?:)' },
      { name: 'long', pattern: 'a'.repeat(513) }
    ]
  });
  assert.equal(wsZeroWidth.success, true);
  assert.ok(wsZeroWidth.data.items[0].data.patterns[0].matches.length > 0);
  assert.match(wsZeroWidth.data.items[0].data.patterns[1].error, /512/);

  // ollama NDJSON flush + stream cancel
  let cancelled = false;
  global.fetch = async () => ({
    ok: true,
    status: 200,
    type: 'basic',
    body: {
      getReader() {
        const chunks = [new TextEncoder().encode('{"model":"llama3.2","message":{"content":"ok"},"done":true}')];
        return {
          async read() {
            if (chunks.length) return { done: false, value: chunks.shift() };
            return { done: true, value: undefined };
          },
          async cancel() {
            cancelled = true;
          }
        };
      }
    }
  });
  const olRes = await executeOllama({ text: 'hi', stream: true });
  assert.equal(olRes.success, true);
  assert.equal(olRes.data.content, 'ok');
  assert.equal(cancelled, true);

  // data-validator $ref cycle guard + loose validation_mode + schema_url error redaction
  const cyclicVal = await executeValidator([{ id: '1' }], {
    schema: {
      $defs: { node: { type: 'object', properties: { next: { $ref: '#/$defs/node' } } } },
      $ref: '#/$defs/node'
    }
  });
  assert.equal(cyclicVal.success, true);

  const looseVal = await executeValidator([{ name: 'Alice', code: 'bad' }], {
    validation_mode: 'loose',
    schema: { type: 'object', properties: { code: { type: 'string', minLength: 10 } } }
  });
  assert.equal(looseVal.success, true);
  assert.equal(looseVal.data.results[0].warnings.length, 1);

  const looseCrit = await executeValidator([{ code: 'ok' }], {
    validation_mode: 'loose',
    required_fields: ['missing']
  });
  assert.equal(looseCrit.success, false);

  global.fetch = async () => ({ ok: false, status: 500, type: 'basic' });
  const schemaFetchErr = await executeValidator([{ a: 1 }], { schema_url: 'https://secret.example.com/private.json' });
  assert.equal(schemaFetchErr.success, false);
  assert.equal(schemaFetchErr.error.message.includes('secret.example.com'), false);

  // json-transformer callable sourcePath guard & regex-special separator unflatten
  const jtxCallable = executeJsonTx({ a: 1 }, { operation: 'map', mapping: { s: 'toString', fn: () => 'ran' } });
  assert.equal(jtxCallable.success, true);
  assert.equal(jtxCallable.data.s, undefined);
  assert.equal(jtxCallable.data.fn, undefined);

  const jtxUnflat = executeJsonTx({ 'a[0]*b': 42 }, { operation: 'unflatten', separator: '[0]*' });
  assert.equal(jtxUnflat.success, true);
  assert.equal(jtxUnflat.data.a.b, 42);

  // file-processor callable field guard & null-proto distinct count
  const fpRes = executeFileProc([{ a: 'constructor' }], {
    operation: 'transform',
    transformRules: { out: { from: 'toString' } }
  });
  assert.equal(fpRes.success, true);
  assert.equal(fpRes.data.result[0].out, undefined);

  // url-analyzer IPv6, equal sign in query, malformed percent, null options
  const urlRes = executeUrl('https://[2001:db8::1]:8443/p?sig=abc==&bad=%ZZ', null);
  assert.equal(urlRes.success, true);
  assert.equal(urlRes.result.hostname, '[2001:db8::1]');
  assert.equal(urlRes.result.queryParams.sig, 'abc==');

  // excel-exporter newline + formula neutralization
  const exRes = executeExcel([{ cell: '\n=1+1' }]);
  assert.equal(exRes.success, true);
  assert.equal(exRes.data.csv.includes("'\n=1+1"), true);

  // csv-parser & text-parser 4-byte UTF-8 + base64 padding
  const rocketB64 = Buffer.from('a,b\n🚀,ok', 'utf8').toString('base64');
  const csvUtf8 = executeCsv({ base64: rocketB64 }, null);
  assert.equal(csvUtf8.success, true);
  assert.equal(csvUtf8.rows[0].a, '🚀');

  const txtBadB64 = executeText({ base64: 'ab=c' });
  assert.equal(txtBadB64.success, false);

  // diff-generator falsey primitives & object key order
  const diffZero = executeDiff({ old: 0, new: '' });
  assert.equal(diffZero.success, true);
  const diffArrOrder = executeDiff({ old: [{ a: 1, b: 2 }], new: [{ b: 2, a: 1 }] }, { mode: 'array' });
  assert.equal(diffArrOrder.success, true);
  assert.equal(diffArrOrder.hasChanges, false);
  assert.equal(diffArrOrder.added.length, 0);
  assert.equal(diffArrOrder.removed.length, 0);

  // cron-parser step description, impossible date, null options
  const cronDesc = executeCron('*/5 * * * *', { operation: 'describe' });
  assert.equal(cronDesc.success, true);
  assert.equal(cronDesc.data.result.includes('undefined'), false);
  const cronFeb30 = executeCron('0 0 30 2 *', { operation: 'next', from: '2026-01-01T00:00:00Z' });
  assert.equal(cronFeb30.success, false);
  assert.equal(executeCron('* * * * *', null).success, true);

  // markdown-renderer underscores inside link href
  const mdRes = executeMarkdown('[my_doc](https://example.com/path_with_underscores)');
  assert.equal(mdRes.success, true);
  assert.match(mdRes.data.content, /href="https:\/\/example\.com\/path_with_underscores"/);

  // pdf-parser FlateDecode with small maxTextLength
  const compressed = zlib.deflateSync(Buffer.from('BT (Hello Compressed World) Tj ET', 'latin1'));
  const pdfLatin1 = `%PDF-1.4\n1 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n${compressed.toString('latin1')}\nendstream\nendobj\n%%EOF`;
  const pdfRes = executePdf({ base64: Buffer.from(pdfLatin1, 'latin1').toString('base64') }, { maxTextLength: 5 });
  assert.equal(pdfRes.success, true);
  assert.equal(pdfRes.data.decompressedStreams, 1);
  assert.equal(pdfRes.data.text.startsWith('Hello'), true);

  // image-metadata truncated PNG/GIF headers return null dimensions instead of NaN/garbage
  const metaTrunc = executeImageMeta(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64'));
  assert.equal(metaTrunc.success, true);
  assert.equal(metaTrunc.data.format, 'PNG');
  assert.equal(metaTrunc.data.dimensions, null);
  assert.equal(metaTrunc.data.colorInfo, null);
  const gifTrunc = executeImageMeta(Buffer.from('GIF89a\x01\x00', 'latin1').toString('base64'));
  assert.equal(gifTrunc.success, true);
  assert.equal(gifTrunc.data.format, 'GIF');
  assert.equal(gifTrunc.data.dimensions, null);

  // yaml-converter cycle guard, indent validation, single-key array newline
  const cyc = {};
  cyc.self = cyc;
  assert.equal(executeYaml({ data: cyc }, { direction: 'json-to-yaml' }).success, false);
  assert.equal(executeYaml('a: 1', { indent: 0 }).success, false);
  const yamlArr = executeYaml({ data: [{ a: 1 }, { b: 2 }] }, { direction: 'json-to-yaml' });
  assert.equal(yamlArr.success, true);
  assert.match(yamlArr.result, /a: 1\n-.*b: 2/);

  // audio-processor srt format & streaming audioUrl limit
  global.fetch = async url => {
    if (String(url).includes('audio.mp3')) {
      return {
        ok: true,
        status: 200,
        body: new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array(100));
            c.close();
          }
        })
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => '1\n00:00:00,000 --> 00:00:01,000\nHello',
      json: async () => { throw new Error('json() must not run for srt'); }
    };
  };
  const audioSrt = await executeAudio(
    { audioUrl: 'https://cdn.example.com/audio.mp3', response_format: 'srt' },
    { apiKey: 'sk-test' }
  );
  assert.equal(audioSrt.success, true);
  assert.match(audioSrt.data.text, /Hello/);
});

test('package schemas, TypeScript headers, and docs stay aligned without legacy artifacts', () => {
  const pkgRoot = path.resolve(__dirname, '..');
  const dirs = fs.readdirSync(pkgRoot)
    .filter(d => fs.existsSync(path.join(pkgRoot, d, 'package.json')))
    .sort();
  assert.equal(dirs.length, 40);

  for (const d of dirs) {
    const manifest = JSON.parse(fs.readFileSync(path.join(pkgRoot, d, 'package.json'), 'utf8'));
    assert.ok(manifest.maitask?.schemas?.input, `${d} must define maitask.schemas.input`);
    if (['image-metadata', 'text-parser'].includes(d)) {
      assert.equal(manifest.maitask.schemas.options, undefined, `${d} omits schemas.options`);
    } else {
      assert.ok(manifest.maitask.schemas.options, `${d} must define maitask.schemas.options`);
    }

    const dtsPath = path.join(pkgRoot, d, 'index.d.ts');
    if (fs.existsSync(dtsPath)) {
      const dts = fs.readFileSync(dtsPath, 'utf8');
      for (const m of dts.matchAll(/version:\s*['"]([0-9]+\.[0-9]+\.[0-9]+)['"]/g)) {
        assert.equal(m[1], manifest.version, `${d}/index.d.ts literal version must match ${manifest.version}`);
      }
    }

    const readme = fs.readFileSync(path.join(pkgRoot, d, 'README.md'), 'utf8');
    assert.equal(/--options\b/.test(readme), false, `${d}/README.md must not use --options`);
    assert.equal(/npm install @maitask\//.test(readme), false, `${d}/README.md must not suggest npm install @maitask/...`);
    assert.equal(/Node\.js\s*>=\s*14/.test(readme), false, `${d}/README.md must not require Node 14`);
    assert.equal(/DEXPS_/.test(readme), false, `${d}/README.md must not reference DEXPS_`);
  }

  const traderPkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'trader/package.json'), 'utf8'));
  assert.equal(traderPkg.maitask.schemas.input.properties.interval.default, undefined);

  const imgGenPkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'image-generator/package.json'), 'utf8'));
  assert.equal(imgGenPkg.maitask.schemas.input.properties.apiKey, undefined);

  const imgGenExample = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'image-generator/example.json'), 'utf8'));
  assert.equal(imgGenExample.input?.apiKey, undefined);

  for (const d of dirs) {
    const manifest = JSON.parse(fs.readFileSync(path.join(pkgRoot, d, 'package.json'), 'utf8'));
    const schemas = manifest.maitask.schemas;
    assert.ok(schemas.output, `${d} must define maitask.schemas.output`);
    for (const [k, prop] of Object.entries(schemas.input?.properties || {})) {
      assert.equal(typeof prop.description, 'string', `${d} input.${k} must have description`);
      assert.ok(prop.description.trim().length > 0, `${d} input.${k} description must be non-empty`);
    }
    for (const [k, prop] of Object.entries(schemas.options?.properties || {})) {
      assert.equal(typeof prop.description, 'string', `${d} options.${k} must have description`);
      assert.ok(prop.description.trim().length > 0, `${d} options.${k} description must be non-empty`);
    }
  }
});

test('markdown-renderer eliminates O(2^N) ReDoS and preserves empty table cells', () => {
  const adversarial = `[x](${'a'.repeat(5000)}`;
  const start = performance.now();
  const htmlRes = executeMarkdown({ text: adversarial }, { format: 'html' });
  const plainRes = executeMarkdown({ text: adversarial }, { format: 'plain' });
  const elapsedMs = performance.now() - start;
  assert.equal(htmlRes.success, true);
  assert.equal(plainRes.success, true);
  assert.ok(elapsedMs < 50, `Expected linear-time parsing (<50ms), got ${elapsedMs.toFixed(2)}ms`);

  const balanced = executeMarkdown(
    { text: 'See [Wiki](https://en.wikipedia.org/wiki/Foo_(bar)) and ![Img](https://example.com/a_(1).png)' },
    { format: 'html' }
  );
  assert.equal(balanced.success, true);
  assert.match(balanced.data.content, /href="https:\/\/en\.wikipedia\.org\/wiki\/Foo_\(bar\)"/);
  assert.match(balanced.data.content, /src="https:\/\/example\.com\/a_\(1\)\.png"/);

  const table = executeMarkdown(
    { text: '| A | B | C |\n|---|---|---|\n| 1 | | 3 |' },
    { format: 'html' }
  );
  assert.equal(table.success, true);
  assert.match(table.data.content, /<td>1<\/td><td><\/td><td>3<\/td>/);
});

test('cron-parser field-jump resolves yearly, Feb 29 leap year, and 6-field weekly crons fast', () => {
  const start = performance.now();
  const yearly = executeCron('0 0 1 1 *', {
    operation: 'next',
    count: 2,
    from: '2026-01-02T00:00:00.000Z'
  });
  assert.equal(yearly.success, true);
  assert.deepEqual(yearly.data.result, [
    '2027-01-01T00:00:00.000Z',
    '2028-01-01T00:00:00.000Z'
  ]);

  const leapDay = executeCron('0 0 29 2 *', {
    operation: 'next',
    count: 2,
    from: '2026-01-01T00:00:00.000Z'
  });
  assert.equal(leapDay.success, true);
  assert.deepEqual(leapDay.data.result, [
    '2028-02-29T00:00:00.000Z',
    '2032-02-29T00:00:00.000Z'
  ]);

  const weekly6 = executeCron('30 15 9 * * 1', {
    operation: 'next',
    count: 2,
    from: '2026-01-01T00:00:00.000Z'
  });
  assert.equal(weekly6.success, true);
  assert.deepEqual(weekly6.data.result, [
    '2026-01-05T09:15:30.000Z',
    '2026-01-12T09:15:30.000Z'
  ]);
  assert.ok(performance.now() - start < 50);
});

test('openai and deepseek send stream_options.include_usage, adapt reasoning models, and bound SSE reads', async t => {
  const originalFetch = global.fetch;
  const captured = [];
  t.after(() => {
    global.fetch = originalFetch;
  });

  const makeSseStream = (chunks) => {
    const encoder = new TextEncoder();
    let idx = 0;
    return {
      getReader() {
        return {
          async read() {
            if (idx >= chunks.length) return { done: true, value: undefined };
            return { done: false, value: encoder.encode(chunks[idx++]) };
          },
          async cancel() {}
        };
      }
    };
  };

  global.fetch = async (url, init) => {
    captured.push({ url, body: JSON.parse(init.body) });
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: makeSseStream([
        'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}\n\n',
        'data: [DONE]\n\n'
      ])
    };
  };

  const openaiStream = await executeOpenAI(
    { model: 'gpt-5', messages: [{ role: 'user', content: 'hi' }], maxTokens: 256, stream: true },
    { apiKey: 'sk-test' }
  );
  assert.equal(openaiStream.success, true);
  assert.deepEqual(captured[0].body.stream_options, { include_usage: true });
  assert.equal(captured[0].body.max_completion_tokens, 256);
  assert.equal(captured[0].body.max_tokens, undefined);
  assert.equal(captured[0].body.temperature, undefined);
  assert.equal(openaiStream.metadata.usage.total_tokens, 15);

  const deepseekStream = await executeDeepSeek(
    { model: 'deepseek-chat', messages: [{ role: 'user', content: 'hi' }], stream: true },
    { apiKey: 'ds-test' }
  );
  assert.equal(deepseekStream.success, true);
  assert.deepEqual(captured[1].body.stream_options, { include_usage: true });
  assert.equal(deepseekStream.metadata.usage.total_tokens, 15);

  // Oversized SSE stream must abort inside reader.read()
  const bigChunk = 'a'.repeat(2 * 1024 * 1024);
  global.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'text/event-stream' }),
    body: makeSseStream([bigChunk, bigChunk, bigChunk, bigChunk, bigChunk, bigChunk])
  });
  const capped = await executeOpenAI(
    { model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'hi' }], stream: true },
    { apiKey: 'sk-test', retries: 0 }
  );
  assert.equal(capped.success, false);
  assert.match(capped.error.message, /size limit|exceeds/i);
});

test('excel-exporter and csv-parser preserve runtime output contracts and handle large CSVs', () => {
  const exported = executeExcel(
    [{ name: 'Alice', score: 95 }],
    { filename: 'scores.csv', sheet_name: 'Q1' }
  );
  assert.equal(exported.success, true);
  assert.equal(typeof exported.data.csv, 'string');
  assert.equal(exported.data.items[0].data.csv, exported.data.csv);
  assert.equal(exported.data.summary.csv, exported.data.csv);
  assert.equal(exported.data.items[0].data.format, 'csv');

  const csvDup = executeCsv({ text: 'a,a,b\n1,2,3\n4,5,6' });
  assert.equal(csvDup.success, true);
  assert.deepEqual(csvDup.headers, ['a', 'a_2', 'b']);
  assert.deepEqual(csvDup.statistics.headers, ['a', 'a_2', 'b']);
  assert.equal(csvDup.statistics.format, 'csv');
  assert.deepEqual(csvDup.metadata.headers, ['a', 'a_2', 'b']);
  assert.equal(csvDup.metadata.format, 'csv');

  // Verify no Math.max(...spread) call-stack overflow on >120k rows
  const hugeCsv = 'x\n' + '1\n'.repeat(125000);
  const hugeRes = executeCsv({ text: hugeCsv });
  assert.equal(hugeRes.success, true);
  assert.equal(hugeRes.rows.length, 125000);
});

test('web-scraper, hackernews-crawler, nocodb-importer, web-search, and s3-storage hardening holds', async t => {
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
  });

  // 1. web-scraper: reversed meta attribute order + concurrent scraping
  let activeScraperFetches = 0;
  let peakScraperFetches = 0;
  global.fetch = async (url) => {
    activeScraperFetches++;
    peakScraperFetches = Math.max(peakScraperFetches, activeScraperFetches);
    await new Promise(resolve => setTimeout(resolve, 15));
    activeScraperFetches--;
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () =>
        `<html><head><title>Page ${url}</title><meta content="Reversed Desc" name="description"></head><body><h1>Head</h1></body></html>`
    };
  };
  const scraped = await executeWebScraper(
    ['https://example.com/1', 'https://example.com/2', 'https://example.com/3'],
    { concurrency: 3, retries: 0 }
  );
  assert.equal(scraped.success, true);
  assert.equal(scraped.data.items.length, 3);
  assert.equal(scraped.data.items[0].data.meta.description, 'Reversed Desc');
  assert.ok(peakScraperFetches >= 2, `Expected concurrent scraping, peak was ${peakScraperFetches}`);

  // 2. hackernews-crawler: maxItemsFetched caps comment-tree blowup
  let hnRequests = 0;
  global.fetch = async (url) => {
    hnRequests++;
    if (url.endsWith('/topstories.json')) {
      return { ok: true, status: 200, text: async () => JSON.stringify([1, 2, 3]) };
    }
    const id = Number(url.match(/\/item\/(\d+)\.json$/)?.[1] || 0);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        id,
        title: `Story ${id}`,
        text: `Comment ${id}`,
        by: 'tester',
        score: 10,
        kids: [id * 10 + 1, id * 10 + 2, id * 10 + 3, id * 10 + 4]
      })
    };
  };
  const hnRes = await executeHackerNews(
    { storyType: 'top', limit: 3, includeComments: true, commentLimit: 4, commentDepth: 4 },
    { maxItemsFetched: 6, retries: 0 }
  );
  assert.equal(hnRes.success, true);
  // 1 topstories call + at most 6 item calls
  assert.ok(hnRequests <= 7, `Expected maxItemsFetched=6 to cap item fetches, saw ${hnRequests} total calls`);

  // 3. nocodb-importer: chunking by batchSize + retry on transient 503
  const nocoCalls = [];
  let failOnce = true;
  global.fetch = async (url, init) => {
    if ((init?.method || 'GET') === 'GET') {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => JSON.stringify({ list: [{ id: 't1', table_name: 'tbl1' }] })
      };
    }
    const payload = JSON.parse(init.body);
    nocoCalls.push(payload.rows.length);
    if (failOnce) {
      failOnce = false;
      return { ok: false, status: 503, text: async () => 'temporary overload' };
    }
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify({ inserted: payload.rows.length })
    };
  };
  const nocoRes = await executeNocoDb(
    { content: 'a,b\n1,2\n3,4\n5,6\n7,8\n9,10' },
    {
      baseUrl: 'https://noco.example.com',
      token: 'tok-test',
      baseId: 'b1',
      tableName: 'tbl1',
      batchSize: 2,
      retries: 2
    }
  );
  assert.equal(nocoRes.success, true);
  assert.equal(nocoRes.data.importedRows, 5);
  assert.equal(nocoRes.data.response.batches, 3);
  assert.deepEqual(nocoCalls, [2, 2, 2, 1]);

  // 4. web-search: Bing </li> offset + <cite> URL parsing
  global.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () =>
      '<ul>' +
      '<li class="b_algo"><h2><a href="https://example.com/one">Result One</a></h2><p>Snippet one</p></li>' +
      '<li class="b_algo"><h2><a href="https://example.com/two">Result Two</a></h2><cite>https://example.com/two</cite><p>Snippet two</p></li>' +
      '</ul>'
  });
  const bingRes = await executeWebSearch({ query: 'test', engine: 'bing', limit: 5 }, { retries: 0 });
  assert.equal(bingRes.success, true);
  assert.equal(bingRes.data.results.length, 2);
  assert.equal(bingRes.data.results[0].url, 'https://example.com/one');
  assert.equal(bingRes.data.results[1].url, 'https://example.com/two');

  // 5. s3-storage: binary base64 download preserves exact bytes
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x10, 0x20]);
  global.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'image/png' }),
    arrayBuffer: async () => pngBytes.buffer.slice(0)
  });
  const s3Bin = await executeS3(
    { operation: 'download', presignedUrl: 'https://bucket.s3.amazonaws.com/logo.png?X-Amz-Signature=abc' },
    { responseType: 'base64', retries: 0 }
  );
  assert.equal(s3Bin.success, true);
  assert.equal(s3Bin.data.encoding, 'base64');
  assert.equal(s3Bin.data.size, pngBytes.byteLength);
  assert.deepEqual(Buffer.from(s3Bin.data.bodyBase64, 'base64'), Buffer.from(pngBytes));
});

test('data-validator, diff-generator, yaml, file-transformer, xml, and json-transformer fixes hold', async () => {
  // 1. data-validator: malformed $ref without #/ and dependency cycle detection
  const badRef = await executeValidator([{ a: 1 }], {
    schema: { $defs: { x: { type: 'object' } }, $ref: '#defs/x' }
  });
  assert.equal(badRef.success, false);

  const depCycle = await executeValidator([{ a: 1 }], {
    schema: {
      $defs: {
        self: {
          type: 'object',
          dependencies: { a: { $ref: '#/$defs/self' } }
        }
      },
      $ref: '#/$defs/self'
    }
  });
  assert.equal(depCycle.success, false);
  assert.match(depCycle.data.results[0].errors[0].message, /Circular JSON Schema \$ref/);

  // 2. diff-generator: multiset array duplicates, sparse 2000-line Myers diff, cycle guard
  const arrDiff = executeDiff({ old: ['a', 'a', 'b'], new: ['a', 'c', 'c'] });
  assert.equal(arrDiff.success, true);
  assert.deepEqual(arrDiff.unchanged, ['a']);
  assert.deepEqual(arrDiff.removed, ['a', 'b']);
  assert.deepEqual(arrDiff.added, ['c', 'c']);

  const linesOld = Array.from({ length: 2000 }, (_, i) => `line-${i}`);
  const linesNew = [...linesOld];
  linesNew[0] = 'line-0-edited';
  linesNew[1999] = 'line-1999-edited';
  const sparseText = executeDiff({ old: linesOld.join('\n'), new: linesNew.join('\n') });
  assert.equal(sparseText.success, true);
  assert.equal(sparseText.summary.added, 2);
  assert.equal(sparseText.summary.removed, 2);
  assert.equal(sparseText.summary.unchanged, 1998);

  const cycA = { a: 1 };
  cycA.self = cycA;
  const cycB = { a: 1 };
  cycB.self = cycB;
  const cycDiff = executeDiff({ old: cycA, new: cycB }, { mode: 'json' });
  assert.equal(cycDiff.success, false);

  // 3. yaml-converter: sequence of objects, CRLF, inline comments, key quoting, depth cap
  const yamlSeq = executeYaml(
    { text: 'users:\r\n  - name: Alice # lead\r\n    age: 30\r\n    color: "#fff" # hex\r\n  - name: Bob\r\n    age: 25\r\n' },
    { direction: 'yaml-to-json' }
  );
  assert.equal(yamlSeq.success, true);
  assert.deepEqual(yamlSeq.result, {
    users: [
      { name: 'Alice', age: 30, color: '#fff' },
      { name: 'Bob', age: 25 }
    ]
  });

  const yamlQuotedKey = executeYaml({ data: { 'a:b': 'val', normal: 1 } }, { direction: 'json-to-yaml' });
  assert.equal(yamlQuotedKey.success, true);
  assert.match(yamlQuotedKey.result, /"a:b": val/);

  const deepYaml = Array.from({ length: 140 }, (_, i) => `${'  '.repeat(i)}k${i}:`).join('\n') + '\n' + '  '.repeat(140) + 'leaf: 1';
  const yamlTooDeep = executeYaml({ text: deepYaml }, { direction: 'yaml-to-json' });
  assert.equal(yamlTooDeep.success, false);

  // 4. file-transformer: XML quoted > and recursion depth cap
  const ftXml = await executeFileTx({ data: '<rule expr="a > b">ok &#10; &#x21;</rule>', from: 'xml', to: 'json' });
  assert.equal(ftXml.success, true);
  const ftParsed = JSON.parse(ftXml.data.output);
  assert.equal(ftParsed.rule._attributes.expr, 'a > b');
  assert.equal(ftParsed.rule._text, 'ok \n !');

  const deepXml = '<a>'.repeat(270) + 'x' + '</a>'.repeat(270);
  const ftTooDeep = await executeFileTx({ data: deepXml, from: 'xml', to: 'json' });
  assert.equal(ftTooDeep.success, false);

  // 5. xml-parser: backslash before closing quote, numeric entities, empty != 0
  const xmlBackslash = executeXml({ xml: '<root><path dir="C:\\"/><msg>a&#10;b&#x20;c&amp;#10;</msg><item><price></price></item></root>' });
  assert.equal(xmlBackslash.success, true);
  assert.equal(xmlBackslash.result._children[0]._attributes.dir, 'C:\\');
  assert.equal(xmlBackslash.result._children[1]._text, 'a\nb c&#10;');

  const xmlEmptyZero = executeXml(
    { xml: '<root><item><price></price></item><item><price>0</price></item></root>' },
    { operation: 'query', xpath: '//item[price=0]' }
  );
  assert.equal(xmlEmptyZero.success, true);
  assert.equal(Array.isArray(xmlEmptyZero.result), false);
  assert.equal(xmlEmptyZero.result._children[0]._text, '0');

  // 6. json-transformer: $..prop root-level match and strict array index parsing
  const jtRec = executeJsonTx(
    { data: { a: 1, b: { a: 2, c: { a: 3 } } } },
    { operation: 'query', path: '$..a' }
  );
  assert.equal(jtRec.success, true);
  assert.deepEqual(jtRec.data, [1, 2, 3]);

  const jtKey = executeJsonTx(
    { data: { '1abc': 'hit', list: ['zero', 'one'] } },
    { operation: 'query', path: '$[1abc]' }
  );
  assert.equal(jtKey.success, true);
  assert.equal(jtKey.data, 'hit');
});

test('final 11-package audit: audio-processor, graphql-client, image-generator, and stream-publisher hardening', async t => {
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
  });

  // 1. audio-processor: public fc*/fe* hosts allowed, http blocked unless opted in, GET retries 503 not 404/302, data URI + canonical base64 + bounded TTS/Gemini
  let audioGetAttempts = 0;
  global.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('https://fcm.googleapis.com/retry.mp3')) {
      audioGetAttempts += 1;
      if (audioGetAttempts === 1) {
        return { ok: false, status: 503, headers: new Headers(), text: async () => 'busy' };
      }
      return { ok: true, status: 200, headers: new Headers({ 'content-type': 'audio/mpeg' }), arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
    }
    if (u.startsWith('https://fedora.org/missing.mp3')) {
      audioGetAttempts += 1;
      return { ok: false, status: 404, headers: new Headers(), text: async () => 'not found' };
    }
    if (u.includes('/v1/audio/speech')) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-length': String(30 * 1024 * 1024) }),
        arrayBuffer: async () => { throw new Error('unbounded arrayBuffer must not run when content-length exceeds cap'); }
      };
    }
    if (u.includes('generativelanguage.googleapis.com')) {
      const big = new Uint8Array(2 * 1024 * 1024);
      let count = 0;
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        body: {
          getReader() {
            return {
              async read() {
                if (count >= 4) return { done: true, value: undefined };
                count += 1;
                return { done: false, value: big };
              },
              async cancel() {}
            };
          }
        }
      };
    }
    return { ok: true, status: 200, headers: new Headers(), text: async () => JSON.stringify({ text: 'ok' }) };
  };

  const retryAudio = await executeAudio(
    { task: 'transcribe', provider: 'whisper', audioUrl: 'https://fcm.googleapis.com/retry.mp3' },
    { apiKey: 'sk-test', retries: 2 }
  );
  assert.equal(retryAudio.success, true);
  assert.equal(audioGetAttempts, 2);

  audioGetAttempts = 0;
  const noRetry404 = await executeAudio(
    { task: 'transcribe', provider: 'whisper', audioUrl: 'https://fedora.org/missing.mp3' },
    { apiKey: 'sk-test', retries: 2 }
  );
  assert.equal(noRetry404.success, false);
  assert.equal(audioGetAttempts, 1);

  const httpBlocked = await executeAudio(
    { task: 'transcribe', audioUrl: 'http://fedora.org/clip.mp3', allowInsecureHttp: true },
    { apiKey: 'sk-test' }
  );
  assert.equal(httpBlocked.success, false);
  assert.match(httpBlocked.error.message, /https/i);

  const nat64Blocked = await executeAudio(
    { task: 'transcribe', audioUrl: 'https://[64:ff9b::169.254.169.254]/clip.mp3' },
    { apiKey: 'sk-test' }
  );
  assert.equal(nat64Blocked.success, false);

  const badBase64Audio = await executeAudio(
    { task: 'transcribe', audioData: 'AB==' },
    { apiKey: 'sk-test' }
  );
  assert.equal(badBase64Audio.success, false);
  assert.match(badBase64Audio.error.message, /Base64/i);

  const dataUriAudio = await executeAudio(
    { task: 'transcribe', audioData: `data:audio/wav;base64,${Buffer.from('RIFF').toString('base64')}` },
    { apiKey: 'sk-test' }
  );
  assert.equal(dataUriAudio.success, true);

  const oversizedTts = await executeAudio(
    { task: 'generate', provider: 'openai', text: 'hello' },
    { apiKey: 'sk-test' }
  );
  assert.equal(oversizedTts.success, false);
  assert.match(oversizedTts.error.message, /25MB/i);

  const oversizedGemini = await executeAudio(
    { task: 'analyze', provider: 'gemini', audioData: Buffer.from('abc').toString('base64') },
    { apiKey: 'gem-test' }
  );
  assert.equal(oversizedGemini.success, false);
  assert.match(oversizedGemini.error.message, /byte limit/i);

  // 2. graphql-client: ignores input.timeoutMs, deduplicates headers case-insensitively, blocks hop-by-hop & NAT64, allows fcm/fedora
  const seenGql = [];
  global.fetch = async (url, init = {}) => {
    seenGql.push({ url: String(url), init });
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () => JSON.stringify({ data: { ping: true } })
    };
  };

  const gqlRes = await executeGraphQL(
    {
      url: 'https://fcm.googleapis.com/graphql',
      query: '{ ping }',
      timeoutMs: 99999,
      headers: { authorization: 'Bearer attacker', 'content-type': 'text/plain', 'X-Custom': '1' }
    },
    {
      timeoutMs: 4321,
      tokenSecret: 'GQL_TOKEN',
      secrets: { GQL_TOKEN: 'real-gql-secret' }
    }
  );
  assert.equal(gqlRes.success, true);
  assert.equal(seenGql[0].init.timeoutMs, 4321);
  assert.equal(seenGql[0].init.headers.Authorization, 'Bearer real-gql-secret');
  assert.equal(seenGql[0].init.headers.authorization, undefined);
  assert.equal(seenGql[0].init.headers['Content-Type'], 'application/json');
  assert.equal(seenGql[0].init.headers['content-type'], undefined);

  const gqlHopByHop = await executeGraphQL({
    url: 'https://fedora.org/graphql',
    query: '{ ping }',
    headers: { Host: 'evil.example' }
  });
  assert.equal(gqlHopByHop.success, false);

  const gqlNat64 = await executeGraphQL({
    url: 'https://[64:ff9b::10.0.0.1]/graphql',
    query: '{ ping }'
  });
  assert.equal(gqlNat64.success, false);

  // 3. image-generator: trusted options.provider & timeoutMs, SSRF-guarded options.baseUrl, seed 0 & dimension clamping
  const seenImg = [];
  global.fetch = async (url, init = {}) => {
    seenImg.push({ url: String(url), init, body: JSON.parse(init.body) });
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () => JSON.stringify({ artifacts: [{ base64: 'AAAA', finishReason: 'SUCCESS', seed: 0 }] })
    };
  };

  const imgRes = await executeImageGen(
    { prompt: 'skyline', provider: 'openai', timeoutMs: 99999, width: 999999, height: 10 },
    { provider: 'stability', apiKey: 'stab-secret', timeoutMs: 5500, baseUrl: 'https://fedora.org/v1/gen' }
  );
  assert.equal(imgRes.success, true);
  assert.equal(imgRes.data.provider, 'stability');
  assert.equal(seenImg[0].url, 'https://fedora.org/v1/gen');
  assert.equal(seenImg[0].init.timeoutMs, 5500);
  assert.equal(seenImg[0].body.width, 4096);
  assert.equal(seenImg[0].body.height, 64);
  assert.equal(imgRes.data.images[0].seed, 0);

  const imgBlockedBase = await executeImageGen(
    { prompt: 'skyline' },
    { apiKey: 'k', baseUrl: 'https://169.254.169.254/latest' }
  );
  assert.equal(imgBlockedBase.success, false);

  // 4. stream-publisher: blocks file:// even with allowInsecureHttp, negative timeoutMs defaults to 30000, UTF-8 byte count, header dedupe
  const spFileScheme = await executeStreamPub(
    [{ ok: true }],
    { url: 'file:///etc/passwd', allowInsecureHttp: true }
  );
  assert.equal(spFileScheme.success, false);
  assert.match(spFileScheme.error.message, /https/i);

  let seenStreamInit = null;
  let streamBodyCancelled = false;
  global.fetch = async (_url, init) => {
    seenStreamInit = init;
    return {
      ok: true,
      status: 202,
      headers: new Headers(),
      body: { async cancel() { streamBodyCancelled = true; } }
    };
  };
  const spOk = await executeStreamPub(
    [{ msg: '你好🚀' }],
    {
      url: 'https://fcm.googleapis.com/ingest',
      timeoutMs: -500,
      headers: { 'content-type': 'application/json', authorization: 'Bearer old' },
      tokenSecret: 'STOK',
      secrets: { STOK: 'new-tok' }
    }
  );
  assert.equal(spOk.success, true);
  assert.equal(seenStreamInit.timeoutMs, 30000);
  assert.equal(seenStreamInit.headers.Authorization, 'Bearer new-tok');
  assert.equal(seenStreamInit.headers.authorization, undefined);
  assert.equal(streamBodyCancelled, true);
  assert.equal(spOk.data.summary.bytes, Buffer.byteLength(seenStreamInit.body, 'utf8'));
  assert.ok(spOk.data.summary.bytes > seenStreamInit.body.length);
  assert.equal(typeof spOk.metadata.timestamp, 'string');
});

test('final 11-package audit: kafka-publisher, slack-notifier, and telegram-bot SSRF, depth, headers, and Runtime parity', async t => {
  const originalFetch = global.fetch;
  const originalDeno = globalThis.Deno;
  const originalSetTimeout = global.setTimeout;
  t.after(() => {
    global.fetch = originalFetch;
    if (originalDeno === undefined) delete globalThis.Deno;
    else globalThis.Deno = originalDeno;
    global.setTimeout = originalSetTimeout;
  });

  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls += 1;
    return { ok: true, status: 200, text: async () => 'ok' };
  };

  // SSRF blocking across kafka-publisher, slack-notifier, telegram-bot (incl. trailing dot localhost., metadata, RFC1918, CGNAT, IPv6 ULA/link-local/mapped/NAT64)
  const ssrfHosts = [
    'http://169.254.169.254/services/a/b/c',
    'https://10.0.0.1/services/a/b/c',
    'https://100.64.0.1/services/a/b/c',
    'https://0.0.0.0/services/a/b/c',
    'https://[fe80::1]/services/a/b/c',
    'https://[fc00::1]/services/a/b/c',
    'https://[::ffff:127.0.0.1]/services/a/b/c',
    'https://[64:ff9b::10.0.0.1]/services/a/b/c',
    'https://localhost./services/a/b/c',
    'https://metadata.google.internal/services/a/b/c',
    'https://host.localdomain/services/a/b/c'
  ];

  for (const blockedUrl of ssrfHosts) {
    const kRes = await executeKafka({
      proxyUrl: blockedUrl,
      allowPrivateHosts: true, // untrusted input flag must be ignored
      topic: 'events',
      messages: ['hi']
    });
    assert.equal(kRes.success, false, `kafka should block ${blockedUrl}`);
    assert.equal(kRes.metadata.package, '@maitask/kafka-publisher');

    const sRes = await executeSlack('hi', { webhookUrl: blockedUrl });
    assert.equal(sRes.success, false, `slack should block ${blockedUrl}`);

    const tRes = await executeTelegram('hi', {
      baseUrl: blockedUrl,
      botToken: '123:abc',
      chatId: '1'
    });
    assert.equal(tRes.success, false, `telegram should block ${blockedUrl}`);
  }
  assert.equal(fetchCalls, 0);

  // kafka rejects CRLF header values, hop-by-hop headers, case-insensitive duplicate headers, and deep JSON >64
  const kCrlf = await executeKafka({
    proxyUrl: 'https://fcm.googleapis.com',
    topic: 'events',
    messages: ['hi'],
    headers: { 'X-Trace': 'ok\r\nInjected: 1' }
  });
  assert.equal(kCrlf.success, false);

  const kDupHeader = await executeKafka({
    proxyUrl: 'https://fedora.org',
    topic: 'events',
    messages: ['hi'],
    headers: { 'X-Key': 'a', 'x-key': 'b' }
  });
  assert.equal(kDupHeader.success, false);

  const makeDeepObj = depth => {
    let node = { leaf: true };
    for (let i = 0; i < depth; i += 1) node = { nested: node };
    return node;
  };
  const kDeep = await executeKafka({
    proxyUrl: 'https://fedora.org',
    topic: 'events',
    messages: [makeDeepObj(70)]
  });
  assert.equal(kDeep.success, false);
  assert.match(kDeep.error.message, /depth/i);

  // slack rejects javascript: iconUrl and deep blocks >64
  const sBadIcon = await executeSlack('hi', {
    webhookUrl: 'https://fcm.googleapis.com/services/T1/B1/S1',
    iconUrl: 'javascript:alert(1)'
  });
  assert.equal(sBadIcon.success, false);
  assert.match(sBadIcon.error.message, /iconUrl/i);

  const sDeep = await executeSlack(
    { blocks: [{ type: 'section', nested: makeDeepObj(70) }] },
    { webhookUrl: 'https://fedora.org/services/T1/B1/S1' }
  );
  assert.equal(sDeep.success, false);
  assert.match(sDeep.error.message, /depth/i);

  // telegram rejects deep replyMarkup >64 and input.allowPrivateHosts
  const tDeep = await executeTelegram('hi', {
    baseUrl: 'https://fedora.org',
    botToken: '123:abc',
    chatId: '1',
    replyMarkup: makeDeepObj(70)
  });
  assert.equal(tDeep.success, false);

  const tUntrustedOpt = await executeTelegram(
    { text: 'hi', allowPrivateHosts: true },
    { baseUrl: 'https://10.0.0.5', botToken: '123:abc', chatId: '1' }
  );
  assert.equal(tUntrustedOpt.success, false);

  // Public fc*/fe* hosts succeed + Runtime op_http_request does not schedule JS setTimeout + rejects non-canonical bodyBase64
  global.setTimeout = () => {
    throw new Error('Runtime op_http_request path must not create JS timers');
  };
  globalThis.Deno = {
    core: {
      ops: {
        async op_http_request(url) {
          if (url.includes('bad-b64')) {
            return { status: 200, headers: {}, bodyBase64: 'AB==' };
          }
          if (url.includes('services')) {
            return { status: 200, headers: {}, bodyBase64: Buffer.from('ok').toString('base64') };
          }
          if (url.includes('/bot')) {
            return {
              status: 200,
              headers: {},
              bodyBase64: Buffer.from(JSON.stringify({ ok: true, result: { message_id: 7, chat: { id: 1 }, text: 'hi' } })).toString('base64')
            };
          }
          return {
            status: 200,
            headers: {},
            bodyBase64: Buffer.from(JSON.stringify({ offsets: [{ partition: 0, offset: 5 }] })).toString('base64')
          };
        }
      }
    }
  };

  assert.equal((await executeKafka({ proxyUrl: 'https://fcm.googleapis.com', topic: 'events', messages: ['ok'] })).success, true);
  assert.equal((await executeKafka({ proxyUrl: 'https://10.0.0.5', topic: 'events', messages: ['ok'] }, { allowPrivateHosts: true })).success, true);
  assert.equal((await executeKafka({ proxyUrl: 'https://bad-b64.example', topic: 'events', messages: ['ok'] })).success, false);

  assert.equal((await executeSlack('ok', { webhookUrl: 'https://fedora.org/services/T1/B1/S1' })).success, true);
  assert.equal((await executeSlack('ok', { webhookUrl: 'https://10.0.0.5/services/T1/B1/S1', allowPrivateHosts: true })).success, true);
  assert.equal((await executeSlack('ok', { webhookUrl: 'https://bad-b64.example/services/T1/B1/S1' })).success, false);

  assert.equal((await executeTelegram('ok', { baseUrl: 'https://fcm.googleapis.com', botToken: '123:abc', chatId: '1' })).success, true);
  assert.equal((await executeTelegram('ok', { baseUrl: 'https://10.0.0.5', botToken: '123:abc', chatId: '1', allowPrivateHosts: true })).success, true);
  assert.equal((await executeTelegram('ok', { baseUrl: 'https://bad-b64.example', botToken: '123:abc', chatId: '1' })).success, false);
});

test('final 11-package audit: file-processor, image-metadata, text-parser, and url-analyzer hardening', () => {
  // 1. file-processor: cycles, depth, ReDoS regex rejection, numeric sort, ends_with '', between NaN, multiplier/round 0, negative limit, collision-free dedupe & groupBy
  const cyc = { a: 1 };
  cyc.self = cyc;
  assert.equal(executeFileProc([cyc], { operation: 'transform' }).success, false);

  let deepFilter = { field: 'x', operator: 'eq', value: 1 };
  for (let i = 0; i < 70; i += 1) deepFilter = { not: deepFilter };
  assert.equal(executeFileProc([{ x: 1 }], { operation: 'filter', filterRules: [deepFilter] }).success, false);

  const redosFilter = executeFileProc(
    [{ name: 'a'.repeat(40) + '!' }],
    { operation: 'filter', filterRules: [{ field: 'name', operator: 'regex', value: '(a+)+$' }] }
  );
  assert.equal(redosFilter.success, false);
  assert.match(redosFilter.error.message, /unsafe nested quantifiers/i);

  const endsEmpty = executeFileProc(
    [{ name: 'alpha' }],
    { operation: 'filter', filterRules: [{ field: 'name', operator: 'ends_with', value: '' }] }
  );
  assert.equal(endsEmpty.success, true);
  assert.equal(endsEmpty.data.result.length, 1);

  const betweenNan = executeFileProc(
    [{ score: 'not-a-number' }, { score: undefined }, { score: 50 }],
    { operation: 'filter', filterRules: [{ field: 'score', operator: 'between', min: 10, max: 100 }] }
  );
  assert.equal(betweenNan.success, true);
  assert.deepEqual(betweenNan.data.result, [{ score: 50 }]);

  const numSort = executeFileProc(
    [{ v: 10 }, { v: 2 }, { v: 1 }],
    { operation: 'filter', sort: { field: 'v', direction: 'asc' } }
  );
  assert.equal(numSort.success, true);
  assert.deepEqual(numSort.data.result.map(r => r.v), [1, 2, 10]);

  const zeroMath = executeFileProc(
    [{ price: 12.7 }],
    {
      operation: 'transform',
      transformRules: {
        zeroed: { from: 'price', multiplier: 0 },
        rounded: { from: 'price', round: 0 }
      }
    }
  );
  assert.equal(zeroMath.success, true);
  assert.deepEqual(zeroMath.data.result, [{ zeroed: 0, rounded: 13 }]);

  const negLimit = executeFileProc([{ a: 1 }, { a: 2 }], { operation: 'filter', limit: -1 });
  assert.equal(negLimit.success, true);
  assert.deepEqual(negLimit.data.result, []);

  const dedupeCollision = executeFileProc(
    [{ a: 'x::y', b: 'z' }, { a: 'x', b: 'y::z' }],
    { operation: 'filter', preprocess: { type: 'deduplicate', keys: ['a', 'b'] } }
  );
  assert.equal(dedupeCollision.success, true);
  assert.equal(dedupeCollision.data.result.length, 2);

  const aggIds = executeFileProc(
    [{ code: '00123', val: 10 }, { code: '00123', val: 20 }],
    { operation: 'aggregate', aggregateRules: { groupBy: ['code'], metrics: [{ op: 'avg', field: 'val', as: 'avgVal' }] } }
  );
  assert.equal(aggIds.success, true);
  assert.equal(aggIds.data.result[0].code, '00123');
  assert.equal(aggIds.data.result[0].avgVal, 15);

  const nullProtoMap = Object.create(null);
  nullProtoMap.ok = 'mapped';
  const mapNullProto = executeFileProc(
    [{ status: 'ok', hasOwnProperty: 'safe' }],
    { operation: 'transform', transformRules: { label: { compute: { op: 'map', field: 'status', map: nullProtoMap } } } }
  );
  assert.equal(mapNullProto.success, true);
  assert.equal(mapNullProto.data.result[0].label, 'mapped');

  // 2. image-metadata: VP8L 25-byte, corrupt PNG non-IHDR, JPEG EXIF after SOS ignored, BMP OS/2 & Windows, SVG header/viewBox/truncated, data URI & invalid base64
  const vp8l = Buffer.alloc(25, 0);
  vp8l.write('RIFF', 0);
  vp8l.writeUInt32LE(17, 4);
  vp8l.write('WEBP', 8);
  vp8l.write('VP8L', 12);
  vp8l.writeUInt32LE(5, 16);
  vp8l[20] = 0x2f;
  const bits = (640 - 1) | ((480 - 1) << 14);
  vp8l.writeUInt32LE(bits >>> 0, 21);
  const vp8lRes = executeImageMeta({ base64: vp8l.toString('base64') });
  assert.equal(vp8lRes.success, true);
  assert.equal(vp8lRes.data.format, 'WebP');
  assert.deepEqual(vp8lRes.data.dimensions, { width: 640, height: 480 });

  // Fake PNG with garbage instead of IHDR chunk
  const fakePng = Buffer.alloc(32, 0);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(fakePng, 0);
  fakePng.write('NOPE', 12);
  const fakePngRes = executeImageMeta(fakePng);
  assert.equal(fakePngRes.success, true);
  assert.equal(fakePngRes.data.dimensions, null);
  assert.equal(fakePngRes.data.colorInfo, null);

  // JPEG with SOS followed by fake Exif bytes must NOT report hasExif: true
  const jpegAfterSos = Buffer.from([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x20, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xda, 0x00, 0x08,
    0xff, 0xe1, 0x00, 0x10, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
    0xff, 0xd9
  ]);
  const jpegRes = executeImageMeta(jpegAfterSos);
  assert.equal(jpegRes.success, true);
  assert.deepEqual(jpegRes.data.dimensions, { width: 32, height: 16 });
  assert.deepEqual(jpegRes.data.exif, { hasExif: false });

  // SVG valid (with XML prolog + viewBox) and truncated SVG header
  const svgValid = executeImageMeta({
    base64: Buffer.from('<?xml version="1.0"?><!-- comment --><svg viewBox="0 0 800 600"></svg>', 'utf8').toString('base64')
  });
  assert.equal(svgValid.success, true);
  assert.equal(svgValid.data.format, 'SVG');
  assert.deepEqual(svgValid.data.dimensions, { width: 800, height: 600 });

  const svgTrunc = executeImageMeta({
    base64: Buffer.from('<svg width="800" height="600"', 'utf8').toString('base64')
  });
  assert.equal(svgTrunc.success, true);
  assert.equal(svgTrunc.data.format, 'SVG');
  assert.equal(svgTrunc.data.dimensions, null);

  // Data URI works; invalid base64 rejected
  const dataUriPng = executeImageMeta(
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+L7N4xQAAAABJRU5ErkJggg=='
  );
  assert.equal(dataUriPng.success, true);
  assert.deepEqual(dataUriPng.data.dimensions, { width: 1, height: 1 });
  assert.equal(executeImageMeta({ base64: 'AB==' }).success, false);

  // 3. text-parser: strictly O(N) markdown scanner, no image-as-link duplication, balanced parens, safe detectExtension
  const startTxt = performance.now();
  const advMd = '# Header\n' + '['.repeat(50000) + '](x)\n' + '[a]('.repeat(30000);
  const advTxtRes = executeText({ text: advMd, extension: 'md' });
  assert.equal(advTxtRes.success, true);
  assert.ok(performance.now() - startTxt < 200, 'Expected linear-time markdown scanning in text-parser');

  const mdLinksRes = executeText({
    text: '# Doc\n![Logo](https://cdn.example/a_(1).png) and [Wiki](https://en.wikipedia.org/wiki/Foo_(bar))',
    path: '/releases/v1.2/README'
  });
  assert.equal(mdLinksRes.success, true);
  assert.equal(mdLinksRes.metadata.extension, null);
  assert.equal(mdLinksRes.data.images.length, 1);
  assert.equal(mdLinksRes.data.images[0].url, 'https://cdn.example/a_(1).png');
  assert.equal(mdLinksRes.data.links.length, 1);
  assert.equal(mdLinksRes.data.links[0].url, 'https://en.wikipedia.org/wiki/Foo_(bar)');
  assert.equal(executeText({ base64: 'AB==' }).metadata.package, '@maitask/text-parser');

  // 4. url-analyzer: credential redaction, uppercase protocol/wss, punycode IDN, IPv4/IPv6 validation, query arrays & prototype safety
  const credRes = executeUrl('https://alice:supersecret@example.com:8443/path?tag=a&tag=b&__proto__=bad', { operation: 'analyze' });
  assert.equal(credRes.success, true);
  assert.equal(credRes.metadata.package, '@maitask/url-analyzer');
  assert.doesNotMatch(JSON.stringify(credRes), /supersecret|alice/);
  assert.equal(credRes.result.security.hasAuth, true);
  assert.equal(credRes.result.security.isSecure, true);
  assert.deepEqual(credRes.result.query.params.tag, ['a', 'b']);
  assert.equal(Object.hasOwn(credRes.result.query.params, '__proto__'), false);

  const idnVal = executeUrl('https://münchen.de/path', { operation: 'validate' });
  assert.equal(idnVal.success, true);
  assert.equal(idnVal.result.valid, true);

  const idnNorm = executeUrl('HTTPS://münchen.de:443/a/b/../c/./d/?z=1&a=2&a=1', { operation: 'normalize' });
  assert.equal(idnNorm.success, true);
  assert.equal(idnNorm.result.normalized, 'https://xn--mnchen-3ya.de/a/c/d?a=2&a=1&z=1');

  const wssAnalyze = executeUrl('WSS://example.com:443/ws', { operation: 'analyze' });
  assert.equal(wssAnalyze.success, true);
  assert.equal(wssAnalyze.result.validation.valid, true);
  assert.equal(wssAnalyze.result.security.isSecure, true);

  const octalIp = executeUrl('http://0127.0.0.1/admin', { operation: 'validate' });
  assert.equal(octalIp.result.valid, false);
  const shortIp = executeUrl('http://127.1/admin', { operation: 'validate' });
  assert.equal(shortIp.result.valid, false);
  const ipAnalyze = executeUrl('https://192.168.1.1/status', { operation: 'analyze' });
  assert.equal(ipAnalyze.result.domain.tld, null);
  assert.equal(ipAnalyze.result.domain.domain, '192.168.1.1');
});
