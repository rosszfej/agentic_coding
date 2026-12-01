import { describe, expect, it } from "vitest";
import { isLoopbackHost, loadConfig } from "../src/config.js";

describe("config", () => {
  it("defaults to localhost:4310", () => {
    const c = loadConfig({});
    expect(c).toMatchObject({ host: "127.0.0.1", port: 4310 });
    expect(c.dbPath.endsWith("ac2-data/ac2.sqlite")).toBe(true);
  });

  it.each([
    ["127.0.0.1", true],
    ["127.1.2.3", true],
    ["localhost", true],
    ["::1", true],
    ["[::1]", true],
    ["0.0.0.0", false],
    ["192.168.1.10", false],
    ["::", false],
  ])("isLoopbackHost(%s) = %s", (host, expected) => {
    expect(isLoopbackHost(host)).toBe(expected);
  });
});
