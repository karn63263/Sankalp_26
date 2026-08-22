import { Hono } from "npm:hono";
import { cors } from "npm:hono/cors";
import { logger } from "npm:hono/logger";
import * as kv from "./kv_store.tsx";

const app = new Hono();
const BASE = "/make-server-eb1c6f0f";

// Falls back to the original default so existing deployments keep working,
// but you should set a real secret via `supabase secrets set ADMIN_PASSWORD=...`
// for production/live events.
const ADMIN_PASSWORD = Deno.env.get("ADMIN_PASSWORD") ?? "sankalp2026";

app.use("*", logger(console.log));
app.use(
  "/*",
  cors({
    origin: "*",
    allowHeaders: ["Content-Type", "Authorization", "X-Admin-Name"],
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    exposeHeaders: ["Content-Length"],
    maxAge: 600,
  }),
);

function getToken(c: any): string | null {
  const header = c.req.header("Authorization") ?? "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1] : null;
}

// Admin-only guard for write endpoints that change shared configuration.
// Certificate records are intentionally NOT gated by this — participants on
// the public site need to be able to record their own generated certificate.
async function requireAdmin(c: any, next: () => Promise<void>) {
  const token = getToken(c);
  if (!token || token !== ADMIN_PASSWORD) {
    return c.json({ error: "Unauthorized. Admin login required." }, 401);
  }
  await next();
}

app.get(`${BASE}/health`, (c) => c.json({ status: "ok" }));

// ── Admin auth ──────────────────────────────────────────────────────────────
// The admin password itself doubles as the bearer token for subsequent writes.
// It is never returned by any GET endpoint.
app.post(`${BASE}/login`, async (c) => {
  let body: any;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid request body." }, 400);
  }
  if (typeof body?.password !== "string") {
    return c.json({ error: "Missing password." }, 400);
  }
  if (body.password !== ADMIN_PASSWORD) {
    return c.json({ ok: false, error: "Incorrect password." }, 401);
  }
  return c.json({ ok: true });
});

// ── Config (certificate templates + field positions) ──────────────────────────
app.get(`${BASE}/config`, async (c) => {
  try {
    const value = await kv.get("sankalp26:config");
    return c.json({ data: value ?? null });
  } catch (err) {
    console.error("GET /config failed:", err);
    return c.json({ error: "Failed to load configuration from the database." }, 500);
  }
});

app.post(`${BASE}/config`, requireAdmin, async (c) => {
  try {
    const body = await c.req.json();
    const updatedBy = c.req.header("X-Admin-Name") || "Admin";
    const value = { ...body, updatedAt: new Date().toISOString(), updatedBy };
    await kv.set("sankalp26:config", value);
    return c.json({ ok: true, data: value });
  } catch (err) {
    console.error("POST /config failed:", err);
    return c.json({ error: "Failed to save configuration to the database." }, 500);
  }
});

// ── Verify sheets (participant Excel data) ────────────────────────────────────
app.get(`${BASE}/sheets`, async (c) => {
  try {
    const value = await kv.get("sankalp26:sheets");
    return c.json({ data: value ?? [] });
  } catch (err) {
    console.error("GET /sheets failed:", err);
    return c.json({ error: "Failed to load participant data from the database." }, 500);
  }
});

app.post(`${BASE}/sheets`, requireAdmin, async (c) => {
  try {
    const body = await c.req.json();
    if (!Array.isArray(body)) {
      return c.json({ error: "Expected an array of sheets." }, 400);
    }
    await kv.set("sankalp26:sheets", body);
    await kv.set("sankalp26:sheets:meta", {
      updatedAt: new Date().toISOString(),
      updatedBy: c.req.header("X-Admin-Name") || "Admin",
    });
    return c.json({ ok: true });
  } catch (err) {
    console.error("POST /sheets failed:", err);
    return c.json({ error: "Failed to save participant data to the database." }, 500);
  }
});

// ── Certificate records ───────────────────────────────────────────────────────
// Intentionally public (no requireAdmin): participants generating/downloading
// their own certificate need to be able to write these records.
app.get(`${BASE}/certificates`, async (c) => {
  try {
    const value = await kv.get("sankalp26:certificates");
    return c.json({ data: value ?? [] });
  } catch (err) {
    console.error("GET /certificates failed:", err);
    return c.json({ error: "Failed to load certificate records from the database." }, 500);
  }
});

app.post(`${BASE}/certificates`, async (c) => {
  try {
    const body = await c.req.json();
    if (!Array.isArray(body)) {
      return c.json({ error: "Expected an array of certificate records." }, 400);
    }
    await kv.set("sankalp26:certificates", body);
    return c.json({ ok: true });
  } catch (err) {
    console.error("POST /certificates failed:", err);
    return c.json({ error: "Failed to save certificate records to the database." }, 500);
  }
});

// ── App settings (isPublished, eventDate, failedAttempts) ─────────────────────
app.get(`${BASE}/settings`, async (c) => {
  try {
    const value = await kv.get("sankalp26:settings");
    // Never expose the admin password even if an old client posted it — strip it.
    if (value && typeof value === "object" && "adminPassword" in value) {
      delete (value as any).adminPassword;
    }
    return c.json({ data: value ?? null });
  } catch (err) {
    console.error("GET /settings failed:", err);
    return c.json({ error: "Failed to load settings from the database." }, 500);
  }
});

app.post(`${BASE}/settings`, requireAdmin, async (c) => {
  try {
    const body = await c.req.json();
    delete body.adminPassword; // never persist the password remotely
    const updatedBy = c.req.header("X-Admin-Name") || "Admin";
    const value = { ...body, updatedAt: new Date().toISOString(), updatedBy };
    await kv.set("sankalp26:settings", value);
    return c.json({ ok: true, data: value });
  } catch (err) {
    console.error("POST /settings failed:", err);
    return c.json({ error: "Failed to save settings to the database." }, 500);
  }
});

// ── Reset (admin only) — wipes shared config back to defaults ─────────────────
app.post(`${BASE}/reset`, requireAdmin, async (c) => {
  try {
    await kv.del("sankalp26:config");
    return c.json({ ok: true });
  } catch (err) {
    console.error("POST /reset failed:", err);
    return c.json({ error: "Failed to reset configuration." }, 500);
  }
});

app.notFound((c) => c.json({ error: "Not found." }, 404));

Deno.serve(app.fetch);
