import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { canonicalRepository, isScanId } from "../../src/modules/scans/index.js";

it.each([
  "HTTPS://GITHUB.COM/Foo/ABC.def-1_2.GIT/",
  "https://github.com/foo/abc.def-1_2/",
  "https://github.com/foo/abc.def-1_2",
])("canonicalizes %s", (url) => {
  expect(canonicalRepository(url)).toBe("foo/abc.def-1_2");
});
it.each([
  "http://github.com/o/r",
  "https://github.com.evil/o/r",
  "https://user@github.com/o/r",
  "https://github.com:443/o/r",
  "https://github.com/o/r/tree/main",
  "https://github.com/o/r#",
  "https://github.com/o/r?",
  "https://github.com/o/r%2Fx",
  "https://github.com/o/r/../r",
  "https://github.com/o/.git",
  "https://github.com/o/..",
  "https://github.com/o/r.git.git",
  "https://github.com/o/r\\",
  "https://github.com/-o/r",
  "https://github.com/o/r\n",
])("rejects %s", (url) => expect(canonicalRepository(url)).toBeUndefined());
it("accepts only canonical UUIDv4 identifiers", () => {
  const id = "abcd1234-4abc-4abc-8abc-abcdef012345";
  expect(isScanId(randomUUID())).toBe(true);
  expect(isScanId(id)).toBe(true);
  for (const value of [
    "",
    `${id}x`,
    id.toUpperCase(),
    `${id.slice(0, 14)}0${id.slice(15)}`,
    `${id.slice(0, 19)}0${id.slice(20)}`,
    "00000000-0000-0000-0000-000000000000",
  ])
    expect(isScanId(value)).toBe(false);
});
