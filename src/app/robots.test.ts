import { describe, expect, it } from "vitest";
import { metadata } from "./admin/reports/layout";
import robots from "./robots";

describe("robots.txt", () => {
  it("keeps crawlers out of the admin area and the API, and lets them into the rest", () => {
    const rules = [robots().rules].flat();
    const all = rules.find((rule) => rule.userAgent === "*");
    expect(all).toBeDefined();
    expect([all!.disallow].flat()).toEqual(expect.arrayContaining(["/admin/", "/api/"]));
    expect([all!.allow].flat()).toContain("/");
  });
});

describe("admin reports page metadata", () => {
  it("asks search engines not to index or follow it", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });
});
