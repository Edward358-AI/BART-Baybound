import { describe, expect, it } from "vitest";

import { parseCsv } from "./csv";

describe("parseCsv", () => {
  it("parses plain rows into records keyed by header", () => {
    expect(parseCsv("a,b\n1,2\n3,4\n")).toEqual([
      { a: "1", b: "2" },
      { a: "3", b: "4" },
    ]);
  });

  it("handles quoted fields with commas, quotes, and newlines", () => {
    const text = 'id,name\n1,"Lake, Merritt"\n2,"He said ""hi"""\n3,"two\nlines"\n';
    expect(parseCsv(text)).toEqual([
      { id: "1", name: "Lake, Merritt" },
      { id: "2", name: 'He said "hi"' },
      { id: "3", name: "two\nlines" },
    ]);
  });

  it("handles CRLF, BOM, quoted headers, and a missing final newline", () => {
    const text = '﻿"a","b"\r\n"1","2"\r\n3,4';
    expect(parseCsv(text)).toEqual([
      { a: "1", b: "2" },
      { a: "3", b: "4" },
    ]);
  });

  it("keeps empty fields", () => {
    expect(parseCsv("a,b,c\n1,,3\n")).toEqual([{ a: "1", b: "", c: "3" }]);
  });

  it("throws on ragged rows", () => {
    expect(() => parseCsv("a,b\n1,2,3\n")).toThrow(/row 2/);
  });

  it("throws on an unterminated quote", () => {
    expect(() => parseCsv('a\n"oops\n')).toThrow(/quoted field/);
  });
});
