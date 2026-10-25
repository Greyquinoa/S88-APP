import test from "node:test";
import assert from "node:assert/strict";
import { rectFrom, rectContains, rectCellCount, rectEdges, rectUnion, summarize, toNumber } from "../rangeModel.ts";
import { toTsv, parseTsv, buildValueLookup } from "../clipboardModel.ts";

test("rectFrom normalises any drag direction", () => {
  assert.deepEqual(rectFrom({ row: 5, col: 4 }, { row: 2, col: 1 }), { r1: 2, r2: 5, c1: 1, c2: 4 });
});
test("rect helpers", () => {
  const r = rectFrom({ row: 1, col: 1 }, { row: 3, col: 2 });
  assert.equal(rectCellCount(r), 6);
  assert.ok(rectContains(r, 2, 2));
  assert.ok(!rectContains(r, 4, 1));
  assert.deepEqual(rectEdges(r, 1, 2), { top: true, bottom: false, left: false, right: true });
  assert.deepEqual(rectUnion(r, null), r);
  assert.deepEqual(rectUnion(r, { r1: 0, r2: 1, c1: 5, c2: 6 }), { r1: 0, r2: 3, c1: 1, c2: 6 });
});
test("summarize ignores blanks and non-numbers", () => {
  const s = summarize([1000, "2000", "abc", "", null, "  5 "]);
  assert.equal(s.count, 4);
  assert.equal(s.numericCount, 3);
  assert.equal(s.sum, 3005);
  assert.equal(s.min, 5);
  assert.equal(s.max, 2000);
  assert.equal(summarize(["a"]).avg, null);
  assert.equal(toNumber("1e3"), null);
});
test("tsv round trip with tabs, quotes and newlines", () => {
  const rows = [["a", "b\tc", 'say "hi"'], ["line1\nline2", "", "z"]];
  assert.deepEqual(parseTsv(toTsv(rows)), rows);
});
test("parseTsv handles CRLF, trailing newline and empty input", () => {
  assert.deepEqual(parseTsv("a\tb\r\nc\td\r\n"), [["a", "b"], ["c", "d"]]);
  assert.deepEqual(parseTsv("x"), [["x"]]);
  assert.deepEqual(parseTsv(""), []);
  assert.deepEqual(parseTsv("a\t\tb"), [["a", "", "b"]]);
});
test("value lookup accepts raw id or label, case-insensitively", () => {
  const find = buildValueLookup(["7", "9"], (r) => ({ "7": "AS101", "9": "AS102" }[r] ?? ""));
  assert.equal(find("as101"), "7");
  assert.equal(find(" 9 "), "9");
  assert.equal(find("nope"), undefined);
});
