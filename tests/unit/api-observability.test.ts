import { GET as getHealth } from "@/app/api/health/route";
import { GET as getMetrics } from "@/app/api/metrics/route";
import { GET as getMonitorById } from "@/app/api/monitors/[id]/route";
import { GET as getOpenApi } from "@/app/api/openapi.json/route";
import { GET as getReady } from "@/app/api/ready/route";
import { getPublicStatusBySlug, probeMonitorById } from "@/core/service";
import { createPingPulseDb } from "@/db";
import { ensureSeeded } from "@/db/seed-data";
import { register } from "@/instrumentation";
import { validateEnv } from "@/lib/env";
import { TRANSLATIONS } from "@/lib/i18n";
import { problemResponse } from "@/lib/problem-details";
import { afterEach, describe, expect, it } from "vitest";

afterEach(() => {
  process.env.SKIP_ENV_VALIDATION = "";
});

describe("PingPulse Env, RFC 7807, SQLite persistence & Observability", () => {
  it("validates env and honors SKIP_ENV_VALIDATION=true", () => {
    expect(() =>
      validateEnv({
        NEXT_PUBLIC_APP_URL: "not-a-url",
      }),
    ).toThrow(/Invalid environment configuration/);

    const skipped = validateEnv({
      SKIP_ENV_VALIDATION: "true",
      NEXT_PUBLIC_APP_URL: "not-a-url",
    });
    expect(skipped.DATABASE_URL).toBe("file:./data/pingpulse.db");
  });

  it("returns RFC 7807 application/problem+json with x-request-id", async () => {
    const res = problemResponse({
      status: 400,
      title: "Bad Request",
      detail: "Invalid payload",
      requestId: "req-test-123",
    });
    expect(res.status).toBe(400);
    expect(res.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    expect(res.headers.get("x-request-id")).toBe("req-test-123");

    const notFoundRes = await getMonitorById(
      new Request("http://localhost:3007/api/monitors/non-existent", {
        headers: { "x-request-id": "req-404" },
      }),
      { params: Promise.resolve({ id: "non-existent" }) },
    );
    expect(notFoundRes.status).toBe(404);
    expect(notFoundRes.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    expect(notFoundRes.headers.get("x-request-id")).toBe("req-404");
  });

  it("persists 2-strike failure -> incident -> recovery cycle in SQLite", async () => {
    const { db, sqlite } = createPingPulseDb(":memory:");
    try {
      const seedRes = await ensureSeeded(db);
      expect(seedRes.seeded).toBe(true);

      const fail1 = await probeMonitorById(db, "mon-acme-api", {
        simulateFailure: true,
        sendWebhook: false,
      });
      expect(fail1?.transition.action).toBe("none");

      const fail2 = await probeMonitorById(db, "mon-acme-api", {
        simulateFailure: true,
        sendWebhook: false,
      });
      expect(fail2?.transition.action).toBe("opened");
      expect(fail2?.transition.incident?.status).toBe("open");

      const statusDuringOutage = await getPublicStatusBySlug(db, "public");
      expect(statusDuringOutage?.overallStatus).toBe("outage");

      const okFetch: typeof fetch = async () =>
        new Response("ok", { status: 200 });
      // Use a monitor with a public IP or mock DNS? Here we test recovery with a public IP monitor:
      await db.insert((await import("@/db/schema")).monitors).values({
        id: "mon-recovery-ip",
        slug: "recovery-ip",
        name: "Recovery IP",
        url: "https://93.184.216.34/health",
        method: "GET",
        expectedStatus: 200,
        intervalSeconds: 60,
        timeoutMs: 3000,
        webhookUrl: null,
        isActive: true,
        isPublic: true,
        createdAt: new Date().toISOString(),
      });

      await probeMonitorById(db, "mon-recovery-ip", {
        simulateFailure: true,
        sendWebhook: false,
      });
      await probeMonitorById(db, "mon-recovery-ip", {
        simulateFailure: true,
        sendWebhook: false,
      });
      const recovered = await probeMonitorById(db, "mon-recovery-ip", {
        fetcher: okFetch,
        sendWebhook: false,
      });
      expect(recovered?.transition.action).toBe("resolved");
    } finally {
      sqlite.close();
    }
  });

  it("returns healthy /api/health (pingpulse-uptime) and valid /api/openapi.json spec", async () => {
    const healthRes = await getHealth(
      new Request("http://localhost:3007/api/health"),
    );
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("x-request-id")).toBeTruthy();
    const healthJson = (await healthRes.json()) as {
      status: string;
      service: string;
    };
    expect(healthJson.status).toBe("ok");
    expect(healthJson.service).toBe("pingpulse-uptime");

    const openapiRes = await getOpenApi(
      new Request("http://localhost:3007/api/openapi.json"),
    );
    expect(openapiRes.status).toBe(200);
    const spec = (await openapiRes.json()) as {
      openapi: string;
      paths: Record<string, unknown>;
    };
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.paths["/api/monitors"]).toBeDefined();
    expect(spec.paths["/api/badge/{monitorId}"]).toBeDefined();
  });

  it("maintains full es/en dictionary parity in i18n", () => {
    const esKeys = Object.keys(TRANSLATIONS.es).sort();
    const enKeys = Object.keys(TRANSLATIONS.en).sort();
    expect(esKeys).toEqual(enKeys);
    expect(esKeys.length).toBeGreaterThan(20);
    for (const key of esKeys) {
      const k = key as keyof typeof TRANSLATIONS.es;
      expect(TRANSLATIONS.es[k].trim().length).toBeGreaterThan(0);
      expect(TRANSLATIONS.en[k].trim().length).toBeGreaterThan(0);
    }
    expect(TRANSLATIONS.es.statusOperational).toBe(
      "Todos los sistemas operativos",
    );
    expect(TRANSLATIONS.en.statusOperational).toBe("All systems operational");
  });

  it("rate-limits POST /api/monitors/probe-url and caches SVG badges for 60s", async () => {
    const { POST: postProbeUrl } = await import(
      "@/app/api/monitors/probe-url/route"
    );
    const { GET: getBadge } = await import("@/app/api/badge/[monitorId]/route");
    const { clearRateLimits } = await import("@/lib/rate-limit");

    clearRateLimits();
    for (let i = 0; i < 15; i += 1) {
      const res = await postProbeUrl(
        new Request("http://localhost:3007/api/monitors/probe-url", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-forwarded-for": "198.51.100.42",
          },
          body: JSON.stringify({ url: "http://127.0.0.1/blocked" }),
        }),
      );
      expect(res.status).toBe(400);
    }
    const limited = await postProbeUrl(
      new Request("http://localhost:3007/api/monitors/probe-url", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "198.51.100.42",
        },
        body: JSON.stringify({ url: "http://127.0.0.1/blocked" }),
      }),
    );
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBeTruthy();

    const badgeRes = await getBadge(
      new Request("http://localhost:3007/api/badge/mon-acme-api.svg"),
      { params: Promise.resolve({ monitorId: "mon-acme-api.svg" }) },
    );
    expect(badgeRes.status).toBe(200);
    expect(badgeRes.headers.get("Cache-Control")).toContain("max-age=60");
  });
});

describe("PingPulse Readiness, Prometheus Metrics & OTel Instrumentation", () => {
  it("serves GET /api/ready and GET /api/metrics in Prometheus format", async () => {
    const readyRes = await getReady(
      new Request("http://localhost:3007/api/ready", {
        headers: { "x-request-id": "req-pp-ready" },
      }),
    );
    expect(readyRes.status).toBe(200);
    expect(readyRes.headers.get("x-request-id")).toBe("req-pp-ready");
    const readyBody = (await readyRes.json()) as {
      ready: boolean;
      service: string;
    };
    expect(readyBody.ready).toBe(true);
    expect(readyBody.service).toBe("pingpulse-uptime");

    const metricsRes = await getMetrics(
      new Request("http://localhost:3007/api/metrics"),
    );
    expect(metricsRes.status).toBe(200);
    expect(metricsRes.headers.get("content-type")).toContain(
      "text/plain; version=0.0.4",
    );
    const text = await metricsRes.text();
    expect(text).toContain("pingpulse_db_ready 1");
    expect(text).toContain("pingpulse_monitors_total");
    expect(text).toContain("process_uptime_seconds");

    const prev = process.env.NEXT_RUNTIME;
    process.env.NEXT_RUNTIME = "nodejs";
    await expect(register()).resolves.toBeUndefined();
    process.env.NEXT_RUNTIME = prev ?? "";
  });
});
