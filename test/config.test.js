import assert from "node:assert/strict";
import test from "node:test";
import { parseHosts } from "../server/config.js";

test("parseHosts accepts comma-separated hosts", () => {
  assert.deepEqual(parseHosts("192.168.177.6,100.66.0.6"), [
    "192.168.177.6",
    "100.66.0.6"
  ]);
});

test("parseHosts trims whitespace and removes duplicates", () => {
  assert.deepEqual(parseHosts(" 192.168.177.6, 100.66.0.6,192.168.177.6 "), [
    "192.168.177.6",
    "100.66.0.6"
  ]);
});

test("parseHosts rejects an empty list", () => {
  assert.throws(() => parseHosts(" , "), /at least one host/);
});

test("parseHosts rejects wildcard and specific address combinations", () => {
  assert.throws(() => parseHosts("0.0.0.0,192.168.177.6"), /wildcard address/);
});
