import { describe, expect, it } from "vitest";
import { pages } from "@/content/site-map";
import { nearestRoute } from "@/lib/nearest-route";

describe("nearestRoute", () => {
  it("finds every real page by its own path", () => {
    for (const { path } of Object.values(pages)) expect(nearestRoute(path)).toBe(path);
  });
  it.each([
    ["/checkout", "/pay"], ["/wallet-check", "/check"], ["/scan", "/readiness"], ["/api", "/docs/api"], ["/demo", "/playground#demo"], ["/pricing", "/#pricing"],
    ["/raediness", "/readiness"], ["/Stauts/", "/status"], ["/playgroud", "/playground"], ["/pay/dashbord", "/pay/dashboard"], ["/doc", "/docs"],
    ["/docs/quick/start", "/docs"], ["/wallet_check.html", "/check"], ["/verify?receipt=1", "/verify"],
  ])("%s means %s", (path, href) => expect(nearestRoute(path)).toBe(href));
  it.each(["/", "", "/token", "/tokens", "/network", "/networks", "/buybacks", "/buyback", "/xyzzy", "/wp-admin", "/%E0%A4%A", `/${"a".repeat(5000)}`])("suggests nothing for %.20s", (path) => expect(nearestRoute(path)).toBeNull());
});
