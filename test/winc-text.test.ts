// ABOUTME: Tests Winc text indexing, incremental changes, and UTF-16 selection extraction.
// ABOUTME: Covers CRLF, trailing newlines, astral characters, reverse ranges, and multi-cursor selections.
import assert from "node:assert/strict";
import test from "node:test";
import { buildLineStarts, extractSelectionRanges, WincTextDocument, type WincSelection } from "../src/winc/text.js";

void test("indexes lines for LF, CRLF, CR, trailing newlines, and Unicode line breaks", () => {
  assert.deepEqual(buildLineStarts(""), [0]);
  assert.deepEqual(buildLineStarts("abc"), [0]);
  assert.deepEqual(buildLineStarts("a\nb\n"), [0, 2, 4]);
  assert.deepEqual(buildLineStarts("a\r\nb\rc"), [0, 3, 5]);
  assert.deepEqual(buildLineStarts("a\u2028b"), [0, 2]);
});

void test("converts Winc Unicode-scalar columns to UTF-16 positions and offsets", () => {
  const doc = new WincTextDocument('const emoji = "😀";\nsecond\n');
  assert.deepEqual(doc.toPiPosition({ line: 1, column: 1 }), { line: 0, character: 0 });
  assert.deepEqual(doc.toPiPosition({ line: 1, column: 16 }), { line: 0, character: 15 });
  assert.deepEqual(doc.toPiPosition({ line: 1, column: 17 }), { line: 0, character: 17 });
  assert.deepEqual(doc.toPiPosition({ line: 1, column: 19 }), { line: 0, character: 19 });
  assert.deepEqual(doc.toPiPosition({ line: 2, column: 7 }), { line: 1, character: 6 });
  assert.deepEqual(doc.toPiPosition({ line: 3, column: 1 }), { line: 2, character: 0 });
  assert.equal(doc.toPiPosition({ line: 1, column: 20 }), undefined);
  assert.equal(doc.toPiPosition({ line: 4, column: 1 }), undefined);
  assert.equal(doc.toPiPosition({ line: 0, column: 1 }), undefined);
  assert.equal(doc.toPiPosition({ line: 1, column: 0 }), undefined);

  const range = doc.resolveRange({ line: 1, column: 16 }, { line: 1, column: 17 });
  assert.equal(range?.text, "😀");
  assert.deepEqual(range?.start, { offset: 15, line: 0, character: 15 });
  assert.deepEqual(range?.end, { offset: 17, line: 0, character: 17 });
});

void test("keeps CRLF out of line content and includes it in multi-line selection text", () => {
  const doc = new WincTextDocument("one\r\ntwo\r\nthree");
  assert.equal(doc.lineCount, 3);
  assert.deepEqual(doc.toPiPosition({ line: 1, column: 4 }), { line: 0, character: 3 });
  assert.equal(doc.toPiPosition({ line: 1, column: 5 }), undefined);
  assert.deepEqual(doc.toPiPosition({ line: 2, column: 4 }), { line: 1, character: 3 });
  const range = doc.resolveRange({ line: 1, column: 2 }, { line: 2, column: 3 });
  assert.equal(range?.text, "ne\r\ntw");
  assert.deepEqual(range?.start, { offset: 1, line: 0, character: 1 });
  assert.deepEqual(range?.end, { offset: 7, line: 1, character: 2 });
});

void test("extracts non-empty Pi ranges in Winc order and skips cursors", () => {
  const doc = new WincTextDocument("alpha\nbeta\ngamma\n");
  const selections: WincSelection[] = [
    { start: { line: 2, column: 1 }, end: { line: 2, column: 5 } },
    { start: { line: 3, column: 2 }, end: { line: 3, column: 2 } },
    { start: { line: 1, column: 2 }, end: { line: 3, column: 4 }, reversed: true },
  ];
  assert.deepEqual(extractSelectionRanges(doc, selections), [
    {
      text: "beta",
      selection: { start: { line: 1, character: 0 }, end: { line: 1, character: 4 } },
    },
    {
      text: "lpha\nbeta\ngam",
      selection: { start: { line: 0, character: 1 }, end: { line: 2, character: 3 } },
    },
  ]);
  assert.deepEqual(extractSelectionRanges(doc, [{ start: { line: 1, column: 2 }, end: { line: 1, column: 2 } }]), []);
  assert.equal(
    extractSelectionRanges(doc, [{ start: { line: 9, column: 1 }, end: { line: 9, column: 2 } }]),
    undefined,
  );
});

void test("applies incremental changes and keeps the line index in sync", () => {
  const original = new WincTextDocument("abc\ndef\n");
  const changed = original.applyChanges([
    { start: { line: 1, column: 4 }, end: { line: 1, column: 4 }, text: "\nxyz" },
    { start: { line: 3, column: 1 }, end: { line: 3, column: 2 }, text: "D" },
    { start: { line: 4, column: 1 }, end: { line: 4, column: 1 }, text: "😀-" },
  ]);
  assert.ok(changed);
  assert.equal(changed.text, "abc\nxyz\nDef\n😀-");
  assert.deepEqual(changed.lineStarts, buildLineStarts(changed.text));

  const removed = changed.applyChanges([
    { start: { line: 2, column: 1 }, end: { line: 2, column: 4 }, text: "" },
    { start: { line: 3, column: 1 }, end: { line: 4, column: 3 }, text: "Z" },
  ]);
  assert.ok(removed);
  assert.equal(removed.text, "abc\n\nZ");
  assert.deepEqual(removed.lineStarts, buildLineStarts(removed.text));

  const crlf = new WincTextDocument("a\r\nb\r\nc");
  const crlfChanged = crlf.applyChanges([{ start: { line: 2, column: 1 }, end: { line: 2, column: 2 }, text: "B\n" }]);
  assert.ok(crlfChanged);
  assert.equal(crlfChanged.text, "a\r\nB\n\r\nc");
  assert.deepEqual(crlfChanged.lineStarts, buildLineStarts(crlfChanged.text));
  assert.equal(
    crlf.applyChanges([{ start: { line: 1, column: 1 }, end: { line: 9, column: 1 }, text: "x" }]),
    undefined,
  );
});

void test("handles changes that join or split CRLF at their boundaries", () => {
  const lf = new WincTextDocument("a\nb");
  const joined = lf.applyChange({ start: { line: 1, column: 2 }, end: { line: 1, column: 2 }, text: "\r" });
  assert.ok(joined);
  assert.equal(joined.text, "a\r\nb");
  assert.deepEqual(joined.lineStarts, [0, 3]);

  const mixed = new WincTextDocument("a\rx\nb");
  const repaired = mixed.applyChange({ start: { line: 2, column: 1 }, end: { line: 2, column: 2 }, text: "" });
  assert.ok(repaired);
  assert.equal(repaired.text, "a\r\nb");
  assert.deepEqual(repaired.lineStarts, [0, 3]);

  const doc = new WincTextDocument("a\r\nb");
  assert.equal(doc.applyChange({ start: { line: 1, column: 3 }, end: { line: 1, column: 3 }, text: "x" }), undefined);
});
