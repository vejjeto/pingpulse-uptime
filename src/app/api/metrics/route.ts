import { db } from "@/db";
import { incidents, monitors } from "@/db/schema";
import { ensureSeeded } from "@/db/seed-data";
import { getRequestId } from "@/lib/logger";
import { count, eq } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const requestId = getRequestId(request);
  const start = performance.now();
  let dbReady = 0;
  let monitorsTotal = 0;
  let openIncidents = 0;

  try {
    await ensureSeeded(db);
    const [mRow] = await db.select({ total: count() }).from(monitors);
    const [iRow] = await db
      .select({ total: count() })
      .from(incidents)
      .where(eq(incidents.status, "open"));
    dbReady = 1;
    monitorsTotal = Number(mRow?.total ?? 0);
    openIncidents = Number(iRow?.total ?? 0);
  } catch {
    dbReady = 0;
  }

  const dbPingMs = Number((performance.now() - start).toFixed(2));
  const mem = process.memoryUsage();
  const lines = [
    "# HELP pingpulse_db_ready SQLite readiness status (1 = ready, 0 = down)",
    "# TYPE pingpulse_db_ready gauge",
    `pingpulse_db_ready ${dbReady}`,
    "# HELP pingpulse_db_ping_ms SQLite probe latency in milliseconds",
    "# TYPE pingpulse_db_ping_ms gauge",
    `pingpulse_db_ping_ms ${dbPingMs}`,
    "# HELP pingpulse_monitors_total Total configured HTTP monitors",
    "# TYPE pingpulse_monitors_total gauge",
    `pingpulse_monitors_total ${monitorsTotal}`,
    "# HELP pingpulse_open_incidents_total Currently open incidents",
    "# TYPE pingpulse_open_incidents_total gauge",
    `pingpulse_open_incidents_total ${openIncidents}`,
    "# HELP process_uptime_seconds Process uptime in seconds",
    "# TYPE process_uptime_seconds gauge",
    `process_uptime_seconds ${Math.round(process.uptime())}`,
    "# HELP process_resident_memory_bytes Resident set size in bytes",
    "# TYPE process_resident_memory_bytes gauge",
    `process_resident_memory_bytes ${mem.rss}`,
    "",
  ];

  return new Response(lines.join("\n"), {
    status: 200,
    headers: {
      "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
      "Cache-Control": "no-store",
      "x-request-id": requestId,
    },
  });
}
