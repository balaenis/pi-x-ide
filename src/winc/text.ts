// ABOUTME: Converts Winc document text and 1-based Unicode-scalar positions into Pi's 0-based UTF-16 selections.
// ABOUTME: Maintains a UTF-16 line index so incremental document changes stay cheap.
import type { Position, SelectionRange } from "../shared/protocol.js";

export interface WincPoint {
  line: number;
  column: number;
}

export interface WincSelection {
  start: WincPoint;
  end: WincPoint;
  reversed?: boolean;
}

export interface WincTextChange {
  start: WincPoint;
  end: WincPoint;
  text: string;
}

export interface ResolvedWincPosition {
  offset: number;
  line: number;
  character: number;
}

export interface ResolvedWincRange {
  start: ResolvedWincPosition;
  end: ResolvedWincPosition;
  text: string;
}

const CR = 0x0d;
const LF = 0x0a;

function isLineBreakCodeUnit(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  return (
    code === LF || code === CR || code === 0x0b || code === 0x0c || code === 0x85 || code === 0x2028 || code === 0x2029
  );
}

/** UTF-16 offsets where each line starts, matching Winc's rope line breaks. */
export function buildLineStarts(text: string): number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === CR) {
      if (text.charCodeAt(index + 1) === LF) index += 1;
      starts.push(index + 1);
    } else if (isLineBreakCodeUnit(text, index)) {
      starts.push(index + 1);
    }
  }
  return starts;
}

/**
 * UTF-16 text with a line-start index that understands Winc's 1-based,
 * Unicode-scalar columns (LSP-style UTF-16 columns are what Pi expects).
 */
export class WincTextDocument {
  readonly text: string;
  readonly lineStarts: readonly number[];

  constructor(text: string, lineStarts?: readonly number[]) {
    this.text = text;
    this.lineStarts = lineStarts ?? buildLineStarts(text);
  }

  get lineCount(): number {
    return this.lineStarts.length;
  }

  /** Convert a Winc 1-based position to a UTF-16 offset, or undefined when out of range. */
  resolvePoint(point: WincPoint): ResolvedWincPosition | undefined {
    if (!Number.isInteger(point.line) || !Number.isInteger(point.column)) return undefined;
    if (point.line < 1 || point.line > this.lineStarts.length || point.column < 1) return undefined;
    const lineIndex = point.line - 1;
    const lineStart = this.lineStarts[lineIndex];
    const lineEnd = this.lineContentEnd(lineIndex);
    const wanted = point.column - 1;
    const offset = advanceCodePoints(this.text, lineStart, lineEnd, wanted);
    if (offset === undefined) return undefined;
    return { offset, line: lineIndex, character: offset - lineStart };
  }

  offsetAt(point: WincPoint): number | undefined {
    return this.resolvePoint(point)?.offset;
  }

  /** Convert a Winc position to Pi's 0-based line and UTF-16 character. */
  toPiPosition(point: WincPoint): Position | undefined {
    const resolved = this.resolvePoint(point);
    return resolved ? { line: resolved.line, character: resolved.character } : undefined;
  }

  resolveRange(start: WincPoint, end: WincPoint): ResolvedWincRange | undefined {
    const from = this.resolvePoint(start);
    const to = this.resolvePoint(end);
    if (!from || !to || to.offset < from.offset) return undefined;
    return {
      start: from,
      end: to,
      text: this.text.slice(from.offset, to.offset),
    };
  }

  /**
   * Apply one incremental change whose positions refer to this document's
   * text. Returns undefined when a position is outside the text.
   */
  applyChange(change: WincTextChange): WincTextDocument | undefined {
    const from = this.resolvePoint(change.start);
    const to = this.resolvePoint(change.end);
    if (!from || !to || to.offset < from.offset) return undefined;
    const startOffset = from.offset;
    const endOffset = to.offset;
    const inserted = change.text;
    if (startOffset === endOffset && inserted.length === 0) return this;

    const text = this.text.slice(0, startOffset) + inserted + this.text.slice(endOffset);
    if (splitsCrLf(this.text, startOffset, endOffset, inserted)) {
      return new WincTextDocument(text);
    }

    const delta = inserted.length - (endOffset - startOffset);
    const starts = this.lineStarts;
    const nextStarts: number[] = [];
    let index = 0;
    while (index < starts.length && starts[index] <= startOffset) {
      nextStarts.push(starts[index]);
      index += 1;
    }
    if (inserted.length > 0) {
      const insertedStarts = buildLineStarts(inserted);
      for (const relative of insertedStarts) {
        if (relative > 0) nextStarts.push(startOffset + relative);
      }
    }
    while (index < starts.length && starts[index] <= endOffset) index += 1;
    for (; index < starts.length; index += 1) {
      nextStarts.push(starts[index] + delta);
    }
    return new WincTextDocument(text, nextStarts);
  }

  applyChanges(changes: readonly WincTextChange[]): WincTextDocument | undefined {
    let current = new WincTextDocument(this.text, this.lineStarts);
    for (const change of changes) {
      const next = current.applyChange(change);
      if (!next) return undefined;
      current = next;
    }
    return current;
  }

  /** UTF-16 offset where the line content ends (before its \r\n, \r, or \n ending). */
  private lineContentEnd(lineIndex: number): number {
    const lineStart = this.lineStarts[lineIndex];
    const nextStart = lineIndex + 1 < this.lineStarts.length ? this.lineStarts[lineIndex + 1] : this.text.length;
    let end = nextStart;
    if (end > lineStart && this.text.charCodeAt(end - 1) === LF) {
      end -= 1;
      if (end > lineStart && this.text.charCodeAt(end - 1) === CR) end -= 1;
    } else if (end > lineStart && this.text.charCodeAt(end - 1) === CR) {
      end -= 1;
    }
    return end;
  }
}

/** Convert Winc selections into Pi ranges, skipping empty cursors. */
export function extractSelectionRanges(
  document: WincTextDocument,
  selections: readonly WincSelection[],
): SelectionRange[] | undefined {
  const ranges: SelectionRange[] = [];
  for (const selection of selections) {
    const resolved = document.resolveRange(selection.start, selection.end);
    if (!resolved) return undefined;
    if (resolved.end.offset === resolved.start.offset) continue;
    ranges.push({
      text: resolved.text,
      selection: {
        start: { line: resolved.start.line, character: resolved.start.character },
        end: { line: resolved.end.line, character: resolved.end.character },
      },
    });
  }
  return ranges;
}

function advanceCodePoints(text: string, start: number, end: number, count: number): number | undefined {
  let offset = start;
  let seen = 0;
  while (seen < count) {
    if (offset >= end) return undefined;
    const codePoint = text.codePointAt(offset)!;
    offset += codePoint > 0xffff ? 2 : 1;
    seen += 1;
  }
  if (offset > end) return undefined;
  return offset;
}

function splitsCrLf(text: string, startOffset: number, endOffset: number, inserted: string): boolean {
  const before = startOffset > 0 ? text.charCodeAt(startOffset - 1) : -1;
  const after = endOffset < text.length ? text.charCodeAt(endOffset) : -1;
  if (inserted.length === 0) {
    // Removing a \r directly before an untouched \n joins a CRLF boundary.
    return before === CR && after === LF;
  }
  const firstInserted = inserted.charCodeAt(0);
  const lastInserted = inserted.charCodeAt(inserted.length - 1);
  if (lastInserted === CR && after === LF) return true;
  if (before === CR && firstInserted === LF) return true;
  if (inserted.includes("\r") && (before === CR || after === LF)) return true;
  return false;
}
