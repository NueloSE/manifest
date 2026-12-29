import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { bytesToHex, canonicalJson, sha256 } from "../src/index.ts";

describe("canonicalJson", () => {
  it("sorts keys at every level and leaves out whitespace", () => {
    const value = { b: 1, a: { d: [3, { z: true, y: null }], c: "x" } };
    expect(canonicalJson(value)).toBe('{"a":{"c":"x","d":[3,{"y":null,"z":true}]},"b":1}');
  });

  it("sorts keys by UTF-16 code unit, as RFC 8785 section 3.2.3 does", () => {
    const value: Record<string, string> = {
      "\u20ac": "Euro Sign",
      "\r": "Carriage Return",
      "\ufb33": "Hebrew Letter Dalet With Dagesh",
      "1": "One",
      "\ud83d\ude00": "Emoji: Grinning Face",
      "\u0080": "Control",
      "\u00f6": "Latin Small Letter O With Diaeresis",
    };
    const order = ["\r", "1", "\u0080", "\u00f6", "\u20ac", "\ud83d\ude00", "\ufb33"];
    const expected = `{${order.map((key) => `${JSON.stringify(key)}:${JSON.stringify(value[key])}`).join(",")}}`;
    expect(canonicalJson(value)).toBe(expected);
  });

  it("writes numbers as JavaScript does, which RFC 8785 adopts", () => {
    expect(canonicalJson([1e21, 1e-7, -0, 0.5, 1500])).toBe("[1e+21,1e-7,0,0.5,1500]");
  });

  it("leaves out properties set to undefined, as a JSON round trip would", () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
    expect(canonicalJson({ a: 1, b: undefined })).toBe(canonicalJson(JSON.parse('{"a":1}')));
  });

  it("refuses values JSON can't carry exactly", () => {
    for (const bad of [Number.NaN, Infinity, 1n, [undefined], new Date(0), new Uint8Array(2), () => 1, Symbol("s"), undefined]) {
      expect(() => canonicalJson(bad)).toThrow(TypeError);
    }
    expect(() => canonicalJson({ nested: { at: new Map() } })).toThrow(/\$\.nested\.at/);
  });
});

describe("sha256", () => {
  it("matches the standard test vector", () => {
    expect(bytesToHex(sha256("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("hashes a string's UTF-8 bytes", () => {
    const text = "€1,500 → Ana";
    expect(bytesToHex(sha256(text))).toBe(createHash("sha256").update(text, "utf8").digest("hex"));
    expect(sha256(text)).toEqual(sha256(new TextEncoder().encode(text)));
  });
});
