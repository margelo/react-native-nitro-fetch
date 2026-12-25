import { NitroHeaders } from './Headers';
import { stringToUTF8, utf8ToString } from './utf8';
import { bytesToBlob } from './blob';
import type { NitroHeader } from './NitroFetch.nitro';

/** The kind of response. Responses from `fetch` are `'basic'`. */
export type ResponseType =
  | 'basic'
  | 'cors'
  | 'default'
  | 'error'
  | 'opaque'
  | 'opaqueredirect';

/** Everything a {@link NitroResponse} is built from, such as a mocked response in tests. */
export interface NitroResponseInit {
  url: string;
  status: number;
  statusText: string;
  /** Whether the request succeeded. Not worked out from `status`. */
  ok: boolean;
  redirected: boolean;
  headers: NitroHeader[] | NitroHeaders;
  /** Body as raw bytes. */
  bodyBytes?: ArrayBuffer;
  /** Body as a string. */
  bodyString?: string;
  /** Body as a stream. */
  body?: ReadableStream<Uint8Array<ArrayBuffer>>;
  /** Default `'basic'`. */
  type?: ResponseType;
}

function isNitroResponseInit(arg: any): arg is NitroResponseInit {
  return (
    arg != null &&
    typeof arg === 'object' &&
    'url' in arg &&
    'status' in arg &&
    'ok' in arg
  );
}

function decodeFormComponent(value: string): string {
  const spaced = value.replace(/\+/g, ' ');
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
}

export function parseFormData(
  text: string,
  contentType: string | null
): FormData {
  if (
    contentType?.split(';')[0]?.trim().toLowerCase() !==
    'application/x-www-form-urlencoded'
  ) {
    throw new TypeError(
      'formData() only supports application/x-www-form-urlencoded bodies'
    );
  }
  const form = new FormData();
  for (const pair of text.split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    form.append(
      decodeFormComponent(eq < 0 ? pair : pair.slice(0, eq)),
      decodeFormComponent(eq < 0 ? '' : pair.slice(eq + 1))
    );
  }
  return form;
}

/** The response `fetch` returns. Works like the standard `Response`. */
export class NitroResponse {
  /** Final URL after redirects. Empty for `new Response()`. */
  readonly url: string;
  /** `true` for a status from 200 to 299. */
  readonly ok: boolean;
  readonly status: number;
  readonly statusText: string;
  /** Whether the request was redirected. */
  readonly redirected: boolean;
  readonly headers: NitroHeaders;
  /** `'default'` for `new Response()`, `'error'` for `Response.error()`, otherwise `'basic'`. */
  readonly type: ResponseType;

  private _bodyBytes: ArrayBuffer | undefined;
  private _bodyString: string | undefined;
  private _bodyStream: ReadableStream<Uint8Array<ArrayBuffer>> | undefined;
  private _bodyUsed: boolean = false;

  constructor(body?: BodyInit | null, init?: ResponseInit);
  constructor(init: NitroResponseInit);
  constructor(
    bodyOrInit?: BodyInit | NitroResponseInit | null,
    init?: ResponseInit
  ) {
    if (isNitroResponseInit(bodyOrInit)) {
      // Internal constructor path
      const nitroInit = bodyOrInit;
      this.url = nitroInit.url;
      this.ok = nitroInit.ok;
      this.status = nitroInit.status;
      this.statusText = nitroInit.statusText;
      this.redirected = nitroInit.redirected;
      this.type = nitroInit.type ?? 'basic';

      if (nitroInit.headers instanceof NitroHeaders) {
        this.headers = nitroInit.headers;
      } else {
        this.headers = new NitroHeaders(nitroInit.headers);
      }

      this._bodyBytes = nitroInit.bodyBytes;
      this._bodyString = nitroInit.bodyString;
      this._bodyStream = nitroInit.body;
    } else {
      // Public constructor: new Response(body?, init?)
      const body = bodyOrInit as BodyInit | null | undefined;
      this.status = init?.status ?? 200;
      this.statusText = init?.statusText ?? '';
      this.ok = this.status >= 200 && this.status < 300;
      this.url = '';
      this.redirected = false;
      this.type = 'default';
      this.headers = new NitroHeaders(init?.headers as any);

      if (body == null) {
        // no body
      } else if (typeof body === 'string') {
        this._bodyString = body;
      } else if (body instanceof ArrayBuffer) {
        this._bodyBytes = body;
      } else if (ArrayBuffer.isView(body)) {
        const view = body as ArrayBufferView;
        this._bodyBytes = (view.buffer as ArrayBuffer).slice(
          view.byteOffset,
          view.byteOffset + view.byteLength
        );
      } else if (
        typeof ReadableStream !== 'undefined' &&
        body instanceof ReadableStream
      ) {
        this._bodyStream = body;
      } else if (
        typeof URLSearchParams !== 'undefined' &&
        body instanceof URLSearchParams
      ) {
        this._bodyString = body.toString();
        if (!this.headers.has('content-type')) {
          this.headers.set(
            'content-type',
            'application/x-www-form-urlencoded;charset=UTF-8'
          );
        }
      } else if (typeof Blob !== 'undefined' && body instanceof Blob) {
        // Store as string — RN Blobs are string-backed
        this._bodyString = '';
        this._bodyStream = body.stream?.() as
          | ReadableStream<Uint8Array<ArrayBuffer>>
          | undefined;
      }
    }
  }

  /** `true` once the body has been read. A body can only be read once. */
  get bodyUsed(): boolean {
    return this._bodyUsed;
  }

  /** The body as a stream, or `null` if there is none. */
  get body(): ReadableStream<Uint8Array<ArrayBuffer>> | null {
    if (this._bodyStream) return this._bodyStream;
    const bytes = this._getBodyBytes();
    if (!bytes) return null;
    return new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        controller.enqueue(new Uint8Array(bytes));
        controller.close();
      },
    });
  }

  private _throwIfBodyUsed(): void {
    if (this._bodyUsed) {
      throw new TypeError('Body has already been consumed.');
    }
  }

  private _getBodyBytes(): ArrayBuffer | undefined {
    // TODO: copy buffer to avoid clone being modifying res
    if (this._bodyBytes != null) return this._bodyBytes;
    if (this._bodyString != null) {
      const encoded = stringToUTF8(this._bodyString);
      return (encoded.buffer as ArrayBuffer).slice(
        encoded.byteOffset,
        encoded.byteOffset + encoded.byteLength
      );
    }
    return undefined;
  }

  private _getBodyString(): string {
    if (this._bodyString != null) return this._bodyString;
    if (this._bodyBytes) {
      return utf8ToString(new Uint8Array(this._bodyBytes));
    }
    return '';
  }

  /** Reads the body as text. */
  async text(): Promise<string> {
    this._throwIfBodyUsed();
    this._bodyUsed = true;
    if (this._bodyStream && !this._bodyBytes && this._bodyString == null) {
      const reader = this._bodyStream.getReader();
      const chunks: Uint8Array[] = [];
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) chunks.push(value);
      }
      // Concatenate chunks
      let totalLen = 0;
      for (const c of chunks) totalLen += c.byteLength;
      const merged = new Uint8Array(totalLen);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.byteLength;
      }
      return utf8ToString(merged);
    }

    return this._getBodyString();
  }

  /** Reads the body as JSON. An empty body gives `{}`. */
  async json(): Promise<any> {
    const text = await this.text();
    return JSON.parse(text || '{}');
  }

  /** Reads the body as raw bytes. */
  async arrayBuffer(): Promise<ArrayBuffer> {
    this._throwIfBodyUsed();
    this._bodyUsed = true;
    if (this._bodyStream && !this._bodyBytes && this._bodyString == null) {
      const reader = this._bodyStream.getReader();
      const chunks: Uint8Array[] = [];
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) chunks.push(value);
      }
      let totalLen = 0;
      for (const c of chunks) totalLen += c.byteLength;
      const merged = new Uint8Array(totalLen);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.byteLength;
      }
      return merged.buffer.slice(
        merged.byteOffset,
        merged.byteOffset + merged.byteLength
      );
    }

    return this._getBodyBytes() ?? new ArrayBuffer(0);
  }

  // Same merge as arrayBuffer(); used by blob() and bytes().
  private async _drainStream(): Promise<ArrayBuffer> {
    const reader = this._bodyStream!.getReader();
    const chunks: Uint8Array[] = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) chunks.push(value);
    }
    let totalLen = 0;
    for (const c of chunks) totalLen += c.byteLength;
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    return merged.buffer.slice(
      merged.byteOffset,
      merged.byteOffset + merged.byteLength
    );
  }

  /** Reads the body as a `Blob`. */
  async blob(): Promise<Blob> {
    this._throwIfBodyUsed();
    this._bodyUsed = true;
    const contentType = this.headers.get('content-type') ?? '';
    if (this._bodyStream && !this._bodyBytes && this._bodyString == null) {
      return bytesToBlob(await this._drainStream(), contentType);
    }
    // Prefer raw bytes: _bodyString is empty/lossy for non-UTF-8 bodies.
    if (this._bodyBytes != null) {
      return bytesToBlob(this._bodyBytes, contentType);
    }
    return new Blob([this._getBodyString()], { type: contentType });
  }

  /** Reads the body as a `Uint8Array`. */
  async bytes(): Promise<Uint8Array<ArrayBuffer>> {
    this._throwIfBodyUsed();
    this._bodyUsed = true;
    if (this._bodyStream && !this._bodyBytes && this._bodyString == null) {
      return new Uint8Array(await this._drainStream());
    }
    const buffer = this._getBodyBytes() ?? new ArrayBuffer(0);
    return new Uint8Array(buffer);
  }

  /** Makes a copy. Throws if the body has already been read. */
  clone(): NitroResponse {
    if (this._bodyUsed) {
      throw new TypeError('Cannot clone a Response whose body has been used.');
    }
    let body: NitroResponseInit['body'];
    if (this._bodyStream) {
      [this._bodyStream, body] = this._bodyStream.tee();
    }
    return new NitroResponse({
      url: this.url,
      status: this.status,
      statusText: this.statusText,
      ok: this.ok,
      redirected: this.redirected,
      headers: this.headers,
      body,
      bodyBytes: this._bodyBytes,
      bodyString: this._bodyString,
      type: this.type,
    });
  }

  /** Reads a URL-encoded form body. Other body types throw. */
  async formData(): Promise<FormData> {
    return parseFormData(await this.text(), this.headers.get('content-type'));
  }

  // --- Static methods ---

  /** Makes a network error response, with status `0`. */
  static error(): NitroResponse {
    return new NitroResponse({
      url: '',
      status: 0,
      statusText: '',
      ok: false,
      redirected: false,
      headers: [],
      type: 'error',
    });
  }

  /** Makes a response with `data` as its JSON body. */
  static json(
    data: unknown,
    init?: {
      status?: number;
      statusText?: string;
      headers?: Record<string, string> | [string, string][];
    }
  ): NitroResponse {
    const body = JSON.stringify(data);
    const headers = new NitroHeaders(init?.headers as any);
    if (!headers.has('content-type')) {
      headers.set('content-type', 'application/json');
    }
    return new NitroResponse({
      url: '',
      status: init?.status ?? 200,
      statusText: init?.statusText ?? '',
      ok: (init?.status ?? 200) >= 200 && (init?.status ?? 200) < 300,
      redirected: false,
      headers,
      bodyString: body,
    });
  }

  /** Makes a redirect response to `url`. `status` must be 301, 302, 303, 307 or 308. */
  static redirect(url: string | URL, status: number = 302): NitroResponse {
    const validStatuses = [301, 302, 303, 307, 308];
    if (!validStatuses.includes(status)) {
      throw new RangeError(
        `Invalid redirect status: ${status}. Must be one of ${validStatuses.join(', ')}`
      );
    }
    const headers = new NitroHeaders();
    headers.set('location', String(url));
    return new NitroResponse({
      url: '',
      status,
      statusText: '',
      ok: false,
      redirected: false,
      headers,
    });
  }
}

Object.defineProperty(NitroResponse.prototype, Symbol.toStringTag, {
  value: 'Response',
  configurable: true,
});
