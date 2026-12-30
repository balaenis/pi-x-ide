// ABOUTME: Frames Winc code-plugin JSON-RPC messages over stdio with LSP-style Content-Length headers.
// ABOUTME: Parses partial byte chunks and encodes UTF-8 payloads with exact byte lengths.

const HEADER_TERMINATOR = Buffer.from("\r\n\r\n", "ascii");
const MAX_HEADER_BYTES = 64 * 1024;

export interface WincFrameError {
  kind: "header" | "json";
  message: string;
}

export type WincFrameMessageHandler = (message: unknown) => void;
export type WincFrameErrorHandler = (error: WincFrameError) => void;

/**
 * Incremental parser for Winc's stdio framing: ASCII headers terminated by an
 * empty CRLF line, then a UTF-8 JSON body of `Content-Length` bytes.
 */
export class WincFrameParser {
  private parts: Buffer[] = [];
  private byteLength = 0;
  private bodyLength: number | undefined;

  constructor(
    private readonly onMessage: WincFrameMessageHandler,
    private readonly onError?: WincFrameErrorHandler,
  ) {}

  push(chunk: Buffer | Uint8Array | string): void {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
    if (buffer.length === 0) return;
    this.parts.push(buffer);
    this.byteLength += buffer.length;
    this.drain();
  }

  private drain(): void {
    while (true) {
      if (this.bodyLength === undefined) {
        if (this.byteLength < HEADER_TERMINATOR.length) return;
        if (this.byteLength > MAX_HEADER_BYTES && !this.all().includes(HEADER_TERMINATOR)) {
          this.fail("header", "Winc message header exceeds 64 KiB without a terminator");
          return;
        }
        const combined = this.all();
        const headerEnd = combined.indexOf(HEADER_TERMINATOR);
        if (headerEnd < 0) {
          if (combined.length > MAX_HEADER_BYTES) {
            this.fail("header", "Winc message header exceeds 64 KiB without a terminator");
          }
          return;
        }
        if (headerEnd > MAX_HEADER_BYTES) {
          this.fail("header", "Winc message header exceeds 64 KiB");
          return;
        }
        const header = combined.subarray(0, headerEnd).toString("ascii");
        const contentLength = parseContentLength(header);
        if (contentLength === undefined) {
          this.fail("header", "Winc message is missing a valid Content-Length header");
          return;
        }
        this.reset(combined.subarray(headerEnd + HEADER_TERMINATOR.length));
        this.bodyLength = contentLength;
      }

      if (this.byteLength < this.bodyLength) return;
      const combined = this.all();
      const body = combined.subarray(0, this.bodyLength);
      const remainder = combined.subarray(this.bodyLength);
      this.reset(remainder);
      this.bodyLength = undefined;

      let parsed: unknown;
      try {
        parsed = JSON.parse(body.toString("utf8"));
      } catch (error) {
        this.onError?.({
          kind: "json",
          message: `Winc message body is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
        });
        continue;
      }
      this.onMessage(parsed);
    }
  }

  private all(): Buffer {
    if (this.parts.length === 1) return this.parts[0];
    const combined = Buffer.concat(this.parts, this.byteLength);
    this.parts = combined.length > 0 ? [combined] : [];
    return combined;
  }

  private reset(remainder: Buffer): void {
    if (remainder.length > 0) {
      this.parts = [Buffer.from(remainder)];
      this.byteLength = remainder.length;
    } else {
      this.parts = [];
      this.byteLength = 0;
    }
  }

  private fail(kind: WincFrameError["kind"], message: string): void {
    this.parts = [];
    this.byteLength = 0;
    this.bodyLength = undefined;
    this.onError?.({ kind, message });
  }
}

export function parseContentLength(header: string): number | undefined {
  let value: number | undefined;
  for (const line of header.split("\r\n")) {
    const separator = line.indexOf(":");
    if (separator <= 0) continue;
    if (line.slice(0, separator).trim().toLowerCase() !== "content-length") continue;
    const raw = line.slice(separator + 1).trim();
    if (!/^\d+$/.test(raw)) return undefined;
    if (value !== undefined) return undefined;
    value = Number(raw);
    if (!Number.isSafeInteger(value)) return undefined;
  }
  return value;
}

export function encodeFrame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii");
  return Buffer.concat([header, body]);
}

export function writeFrame(stream: NodeJS.WritableStream, message: unknown): boolean {
  return stream.write(encodeFrame(message));
}
