import { NitroResponse } from '../Response';

// Helpers
function makeResponse(
  init: Partial<{
    bodyString: string;
    bodyBytes: ArrayBuffer;
    status: number;
  }>
): NitroResponse {
  return new NitroResponse({
    url: 'https://example.com',
    status: init.status ?? 200,
    statusText: 'OK',
    ok: true,
    redirected: false,
    headers: [],
    bodyString: init.bodyString,
    bodyBytes: init.bodyBytes,
  });
}

// Returns a standalone ArrayBuffer holding exactly `bytes` — mirrors what the
// native side now bridges directly into `bodyBytes` (no base64 round-trip).
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength
  ) as ArrayBuffer;
}

// Arbitrary binary payload with every byte value represented (definitely not valid UTF-8)
const BINARY_BYTES = new Uint8Array([
  0x00, 0x01, 0x7f, 0x80, 0x9f, 0xa0, 0xc0, 0xfe, 0xff, 0xd0, 0xb1,
]);

describe('NitroResponse — standard Fetch identity', () => {
  it('identifies as a standard Response via Symbol.toStringTag', () => {
    expect(Object.prototype.toString.call(NitroResponse.prototype)).toBe(
      '[object Response]'
    );
  });
});

describe('NitroResponse — text body', () => {
  it('arrayBuffer() returns UTF-8 encoded bytes for a text body', async () => {
    const res = makeResponse({ bodyString: 'hello' });
    const buf = await res.arrayBuffer();
    expect(new Uint8Array(buf)).toEqual(new TextEncoder().encode('hello'));
  });

  it('text() returns the original string', async () => {
    const res = makeResponse({ bodyString: '{"ok":true}' });
    expect(await res.text()).toBe('{"ok":true}');
  });

  it('json() parses a JSON string body', async () => {
    const res = makeResponse({ bodyString: '{"value":42}' });
    expect(await res.json()).toEqual({ value: 42 });
  });
});

describe('NitroResponse — binary body via ArrayBuffer bodyBytes (native fix)', () => {
  it('arrayBuffer() returns the raw bytes from bodyBytes', async () => {
    const res = makeResponse({ bodyBytes: toArrayBuffer(BINARY_BYTES) });
    const buf = await res.arrayBuffer();
    expect(new Uint8Array(buf)).toEqual(BINARY_BYTES);
  });

  it('bytes() returns the raw bytes from bodyBytes', async () => {
    const res = makeResponse({ bodyBytes: toArrayBuffer(BINARY_BYTES) });
    const bytes = await res.bytes();
    expect(bytes).toEqual(BINARY_BYTES);
  });

  it('arrayBuffer() and bytes() agree on the same binary payload', async () => {
    const res1 = makeResponse({ bodyBytes: toArrayBuffer(BINARY_BYTES) });
    const res2 = makeResponse({ bodyBytes: toArrayBuffer(BINARY_BYTES) });
    const fromArrayBuffer = new Uint8Array(await res1.arrayBuffer());
    const fromBytes = await res2.bytes();
    expect(fromArrayBuffer).toEqual(fromBytes);
  });

  it('byte length matches the original binary data exactly', async () => {
    const res = makeResponse({ bodyBytes: toArrayBuffer(BINARY_BYTES) });
    const buf = await res.arrayBuffer();
    expect(buf.byteLength).toBe(BINARY_BYTES.byteLength);
  });

  it('preserves every individual byte value including 0x00 and 0xff', async () => {
    const allBytes = new Uint8Array(256);
    for (let i = 0; i < 256; i++) allBytes[i] = i;
    const res = makeResponse({ bodyBytes: toArrayBuffer(allBytes) });
    const result = new Uint8Array(await res.arrayBuffer());
    expect(result).toEqual(allBytes);
  });

  it('clone() preserves binary body', async () => {
    const res = makeResponse({ bodyBytes: toArrayBuffer(BINARY_BYTES) });
    const cloned = res.clone();
    const buf = await cloned.arrayBuffer();
    expect(new Uint8Array(buf)).toEqual(BINARY_BYTES);
  });
});

describe('NitroResponse — streamed body', () => {
  function streamedResponse(...chunks: Uint8Array[]) {
    return new NitroResponse(
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        },
      })
    );
  }

  it('json() parses a body split across chunks and consumes it once', async () => {
    const encoder = new TextEncoder();
    const res = streamedResponse(
      encoder.encode('{"value":'),
      encoder.encode('42}')
    );

    expect(await res.json()).toEqual({ value: 42 });
    expect(res.bodyUsed).toBe(true);
    await expect(res.text()).rejects.toThrow(TypeError);
  });

  it('json() rejects when the stream fails', async () => {
    const error = new Error('Stream failed');
    const res = new NitroResponse(
      new ReadableStream({
        start(controller) {
          controller.error(error);
        },
      })
    );

    await expect(res.json()).rejects.toBe(error);
  });

  it('bytes() preserves binary data across chunks', async () => {
    const res = streamedResponse(
      BINARY_BYTES.subarray(0, 3),
      BINARY_BYTES.subarray(3)
    );
    expect(await res.bytes()).toEqual(BINARY_BYTES);
  });

  it('reading the clone as JSON leaves the original body readable', async () => {
    const res = streamedResponse(new TextEncoder().encode('{"value":42}'));
    expect(await res.clone().json()).toEqual({ value: 42 });
    expect(await res.text()).toBe('{"value":42}');
  });
});

describe('NitroResponse — empty body', () => {
  it('arrayBuffer() returns empty buffer when no body is set', async () => {
    const res = makeResponse({});
    const buf = await res.arrayBuffer();
    expect(buf.byteLength).toBe(0);
  });
});

describe('NitroResponse.redirect', () => {
  it('sets the location header from a string', () => {
    const res = NitroResponse.redirect('https://example.com/next', 301);
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('https://example.com/next');
  });

  it('sets the location header from a URL', () => {
    const res = NitroResponse.redirect(new URL('https://example.com/next'));
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://example.com/next');
  });
});
