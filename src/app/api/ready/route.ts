import { db } from "@/db";
import { getRequestId } from "@/lib/logger";
import { jsonResponse, problemResponse } from "@/lib/problem-details";
import { sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const requestId = getRequestId(request);
  const start = performance.now();
  try {
    await db.run(sql`SELECT 1`);
    return jsonResponse(
      {
        ready: true,
        service: "pingpulse-uptime",
        dbLatencyMs: Number((performance.now() - start).toFixed(2)),
        timestamp: new Date().toISOString(),
      },
      { requestId },
    );
  } catch {
    return problemResponse({
      status: 503,
      title: "Not Ready",
      detail: "SQLite readiness probe failed",
      requestId,
    });
  }
}
