// src/auth/xmlSafety.js — guard for untrusted XML before it reaches the parser.
//
// The importers use xml2js (built on sax), which does not fetch external entities
// or expand DTD-defined entities, so classic XXE and "billion laughs" do not work
// against it. This guard is defence in depth that does not depend on that library
// detail: PCS7 / SimaticML exports never contain a DTD, so any <!DOCTYPE ...> with
// an internal subset, or any <!ENTITY>, is refused outright. Also caps nesting depth
// so a deeply nested document cannot exhaust the stack in the recursive walkers.
'use strict';

const MAX_DEPTH = 500;

class UnsafeXmlError extends Error {
  constructor(msg) { super(msg); this.name = 'UnsafeXmlError'; this.status = 400; }
}

function assertSafeXml(input) {
  const text = Buffer.isBuffer(input) ? input.toString('utf8') : String(input);

  if (/<!ENTITY/i.test(text)) throw new UnsafeXmlError('XML rejected: entity declarations are not allowed.');
  if (/<!DOCTYPE[^>]*\[/i.test(text) || /<!DOCTYPE[^>]*\b(SYSTEM|PUBLIC)\b/i.test(text)) {
    throw new UnsafeXmlError('XML rejected: DOCTYPE declarations are not allowed.');
  }

  // Cheap nesting check: count open vs close tags as we scan.
  let depth = 0;
  const tag = /<(\/?)([A-Za-z_][^\s>/]*)[^>]*?(\/?)>/g;
  for (let m; (m = tag.exec(text)); ) {
    if (m[3]) continue;                       // self-closing
    if (m[1]) depth = Math.max(0, depth - 1); else if (++depth > MAX_DEPTH) {
      throw new UnsafeXmlError('XML rejected: nesting too deep.');
    }
  }
  return text;
}

module.exports = { assertSafeXml, UnsafeXmlError };
