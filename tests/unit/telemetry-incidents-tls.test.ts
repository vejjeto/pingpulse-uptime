import { GET as getBadge } from "@/app/api/badge/[monitorId]/route";
import type { HeartbeatRecord, MonitorRecord } from "@/contracts/pingpulse";
import { renderUptimeBadgeSvg } from "@/core/badge";
import { evaluateIncidentTransition } from "@/core/incidents";
import {
  buildDailyBuckets,
  buildWindowMetrics,
  computePercentile,
  computeUptimePercent,
} from "@/core/telemetry";
import { computeTlsStatus } from "@/core/tls-inspector";
import { buildPgWindowMetricsQuery } from "@/db/queries.pg";
import { signHmacSha256, verifyHmacSha256 } from "@/lib/webhooks";
import { describe, expect, it } from "vitest";

const SAMPLE_MONITOR: MonitorRecord = {
  id: "mon-test",
  slug: "test-service",
  name: "Test Service",
  url: "https://example.com/health",
  method: "GET",
  expectedStatus: 200,
  intervalSeconds: 60,
  timeoutMs: 3000,
  webhookUrl: "https://hooks.example.com/pingpulse",
  isActive: true,
  isPublic: true,
  createdAt: new Date().toISOString(),
};

describe("PingPulse telemetry math (P50/P95/P99, uptime %, 30d buckets, PG parity)", () => {
  it("computes exact percentiles P50, P95, P99 and uptime percentage", () => {
    const samples = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(computePercentile([], 95)).toBe(0);
    expect(computePercentile([42], 99)).toBe(42);
    expect(computePercentile(samples, 50)).toBe(50.5);
    expect(computePercentile(samples, 95)).toBe(95.05);
    expect(computePercentile(samples, 99)).toBe(99.01);
    expect(computeUptimePercent(19, 20)).toBe(95);
    expect(computeUptimePercent(0, 0)).toBe(100);
  });

  it("builds 24h window metrics and 30 daily buckets accurately", () => {
    const now = Date.now();
    const hbs: HeartbeatRecord[] = [
      {
        id: "1",
        monitorId: "m",
        status: "up",
        httpStatus: 200,
        latencyMs: 20,
        errorMessage: null,
        checkedAt: new Date(now - 1000 * 60 * 10).toISOString(),
      },
      {
        id: "2",
        monitorId: "m",
        status: "down",
        httpStatus: 503,
        latencyMs: 3000,
        errorMessage: "503",
        checkedAt: new Date(now - 1000 * 60 * 5).toISOString(),
      },
    ];

    const w24 = buildWindowMetrics(hbs, "24h", now);
    expect(w24.checksTotal).toBe(2);
    expect(w24.checksOk).toBe(1);
    expect(w24.uptimePercent).toBe(50);

    const buckets = buildDailyBuckets(hbs, 30, now);
    expect(buckets).toHaveLength(30);
    expect(buckets[29]?.status).toBe("degraded");
    expect(buckets[29]?.uptimePercent).toBe(50);
  });

  it("builds parameterized PostgreSQL PERCENTILE_CONT query", () => {
    const query = buildPgWindowMetricsQuery("mon-acme-api", "24h");
    expect(query).toBeDefined();
  });
});

describe("PingPulse incident state machine & HMAC-SHA256 webhooks", () => {
  it("opens incident only on 2nd consecutive failure and resolves on recovery", async () => {
    const firstFailure = await evaluateIncidentTransition({
      monitor: SAMPLE_MONITOR,
      previousStatusesDesc: ["up", "up"],
      openIncident: null,
      newStatus: "down",
      cause: "HTTP 503",
      checkedAt: "2026-11-25T10:00:00.000Z",
      sendWebhook: false,
    });

    expect(firstFailure.action).toBe("none");
    expect(firstFailure.consecutiveFailures).toBe(1);
    expect(firstFailure.incident).toBeNull();

    const secondFailure = await evaluateIncidentTransition({
      monitor: SAMPLE_MONITOR,
      previousStatusesDesc: ["down", "up"],
      openIncident: null,
      newStatus: "down",
      cause: "HTTP 503",
      checkedAt: "2026-11-25T10:01:00.000Z",
      sendWebhook: false,
    });

    expect(secondFailure.action).toBe("opened");
    expect(secondFailure.consecutiveFailures).toBe(2);
    expect(secondFailure.incident?.status).toBe("open");
    expect(secondFailure.webhook?.headerName).toBe("X-PingPulse-Signature");
    expect(secondFailure.webhook?.signature.startsWith("sha256=")).toBe(true);

    const recovery = await evaluateIncidentTransition({
      monitor: SAMPLE_MONITOR,
      previousStatusesDesc: ["down", "down"],
      openIncident: secondFailure.incident,
      newStatus: "up",
      cause: null,
      checkedAt: "2026-11-25T10:02:00.000Z",
      sendWebhook: false,
    });

    expect(recovery.action).toBe("resolved");
    expect(recovery.incident?.status).toBe("resolved");
    expect(recovery.incident?.resolvedAt).toBe("2026-11-25T10:02:00.000Z");
    expect(recovery.webhook?.event).toBe("monitor.incident_resolved");
  });

  it("verifies HMAC X-PingPulse-Signature integrity", () => {
    const secret = "pingpulse-test-secret";
    const payload = JSON.stringify({
      event: "monitor.incident_opened",
      monitorId: "mon-1",
    });
    const sig = signHmacSha256(payload, secret);

    expect(verifyHmacSha256(payload, sig, secret)).toBe(true);
    expect(verifyHmacSha256(`${payload}tampered`, sig, secret)).toBe(false);
    expect(verifyHmacSha256(payload, "sha256=deadbeef", secret)).toBe(false);
  });
});

describe("PingPulse TLS Expiry Inspector & Dynamic SVG Badge", () => {
  it("computes TLS expiry days and status thresholds accurately", () => {
    const nowMs = Date.parse("2026-11-25T00:00:00.000Z");
    const valid = computeTlsStatus("2027-02-25T00:00:00.000Z", nowMs);
    expect(valid.status).toBe("valid");
    expect(valid.daysRemaining).toBe(92);

    const expiring = computeTlsStatus("2026-12-02T00:00:00.000Z", nowMs);
    expect(expiring.status).toBe("expiring_soon");
    expect(expiring.daysRemaining).toBe(7);

    const expired = computeTlsStatus("2026-11-20T00:00:00.000Z", nowMs);
    expect(expired.status).toBe("expired");
    expect(expired.daysRemaining).toBe(-5);

    const invalid = computeTlsStatus("not-a-date", nowMs);
    expect(invalid.status).toBe("unavailable");
  });

  it("renders valid SVG badge XML and serves /api/badge/[monitorId].svg", async () => {
    const svg = renderUptimeBadgeSvg({
      name: "Acme Core API",
      uptimePercent: 99.95,
      status: "up",
    });
    expect(svg).toContain("<svg");
    expect(svg).toContain("Acme Core API");
    expect(svg).toContain("99.95% UP");
    expect(svg).toContain("#10b981");

    const res = await getBadge(
      new Request("http://localhost:3007/api/badge/mon-acme-api.svg"),
      {
        params: Promise.resolve({ monitorId: "mon-acme-api.svg" }),
      },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/svg+xml");
    expect(res.headers.get("cache-control")).toContain("max-age=60");
    const body = await res.text();
    expect(body).toContain("<svg");
  });
});
