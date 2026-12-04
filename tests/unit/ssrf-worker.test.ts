import {
  probeTargetUrl,
  runWithConcurrency,
  validateSafeExternalUrl,
} from "@/core/worker";
import { describe, expect, it } from "vitest";

describe("PingPulse DNS Anti-SSRF & Redirect Hop Guard", () => {
  it("blocks private IPv4, loopback, link-local, IPv6 ::1/ULA, localhost, and non-http protocols", async () => {
    const blockedUrls = [
      "http://127.0.0.1/health",
      "http://10.0.0.5/internal",
      "http://172.16.4.12/metrics",
      "http://192.168.1.1/admin",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::1]:3000/",
      "http://[fc00::1]/secret",
      "http://localhost:3007/api/health",
      "file:///etc/passwd",
    ];

    for (const url of blockedUrls) {
      const res = await validateSafeExternalUrl(url);
      expect(res.allowed).toBe(false);
      expect(res.reason).toBeTruthy();
    }
  });

  it("blocks DNS resolution to private IP addresses", async () => {
    const fakeLookup = (async () => [
      { address: "10.12.0.8", family: 4 },
    ]) as unknown as NonNullable<
      Parameters<typeof validateSafeExternalUrl>[1]
    >["lookup"];

    const res = await validateSafeExternalUrl(
      "https://evil.example.com/health",
      {
        lookup: fakeLookup,
      },
    );
    expect(res.allowed).toBe(false);
    expect(res.reason).toContain("10.12.0.8");
  });

  it("blocks HTTP redirects pointing to private/loopback/metadata IPs", async () => {
    const redirectFetch: typeof fetch = async () =>
      new Response(null, {
        status: 302,
        headers: { Location: "http://169.254.169.254/latest/meta-data/" },
      });

    const res = await probeTargetUrl({
      url: "https://93.184.216.34/start",
      fetcher: redirectFetch,
    });

    expect(res.allowed).toBe(false);
    expect(res.status).toBe("down");
    expect(res.ssrfReason).toContain("169.254.169.254");
  });

  it("stops after 3 redirect hops", async () => {
    const loopFetch: typeof fetch = async () =>
      new Response(null, {
        status: 302,
        headers: { Location: "https://93.184.216.34/next" },
      });

    const res = await probeTargetUrl({
      url: "https://93.184.216.34/start",
      fetcher: loopFetch,
    });

    expect(res.allowed).toBe(false);
    expect(res.ssrfReason).toContain("3");
  });
});

describe("PingPulse bounded concurrency worker & AbortController timeout", () => {
  it("enforces max 5 concurrent tasks in runWithConcurrency and preserves output order", async () => {
    let active = 0;
    let maxObserved = 0;

    const tasks = Array.from({ length: 16 }, (_, idx) => async () => {
      active += 1;
      maxObserved = Math.max(maxObserved, active);
      await new Promise((r) => setTimeout(r, 10));
      active -= 1;
      return idx * 2;
    });

    const results = await runWithConcurrency(tasks, 5);
    expect(maxObserved).toBeLessThanOrEqual(5);
    expect(maxObserved).toBeGreaterThan(1);
    expect(results).toEqual(Array.from({ length: 16 }, (_, idx) => idx * 2));
  });

  it("handles AbortController timeout cleanly in probeTargetUrl", async () => {
    const slowFetch: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("The operation was aborted");
          err.name = "AbortError";
          reject(err);
        });
      });

    const res = await probeTargetUrl({
      url: "https://93.184.216.34/health",
      timeoutMs: 40,
      fetcher: slowFetch,
    });

    expect(res.allowed).toBe(true);
    expect(res.status).toBe("down");
    expect(res.errorMessage).toContain("Timeout tras 40ms");
  });
});
