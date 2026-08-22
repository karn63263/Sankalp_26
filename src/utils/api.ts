import { projectId, publicAnonKey } from "../../utils/supabase/info";
import type { AppState, CertificateTemplate, VerifySheet, CertificateRecord } from "../store/store";

const BASE = `https://${projectId}.supabase.co/functions/v1/make-server-eb1c6f0f`;

// ── Admin session token ──────────────────────────────────────────────────────
// The admin password doubles as the bearer token for authenticated writes.
// Kept in memory only (not persisted) so a fresh page load always requires
// logging in again, matching the app's existing "log in every session" model.
let adminToken: string | null = null;
let adminName: string | null = null;

export function hasAdminToken(): boolean {
  return !!adminToken;
}

export function setAdminName(name: string) {
  adminName = name.trim() || null;
}

export function clearAdminSession() {
  adminToken = null;
}

export class ApiError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function apiFetch(path: string, opts?: RequestInit & { auth?: boolean }) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${publicAnonKey}`,
    ...(opts?.headers as Record<string, string> | undefined),
  };
  if (opts?.auth) {
    if (!adminToken) throw new ApiError("Not logged in as admin.", 401);
    headers.Authorization = `Bearer ${adminToken}`;
    if (adminName) headers["X-Admin-Name"] = adminName;
  }

  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, { ...opts, headers });
  } catch {
    throw new ApiError("Could not reach the server. Check your internet connection.");
  }

  let body: any = null;
  try {
    body = await res.json();
  } catch {
    // no/invalid JSON body
  }

  if (!res.ok) {
    const message = body?.error || `Request to ${path} failed (${res.status}).`;
    throw new ApiError(message, res.status);
  }
  return body;
}

export async function checkHealth(): Promise<boolean> {
  try {
    const res = await apiFetch("/health");
    return res?.status === "ok";
  } catch {
    return false;
  }
}

// ── Admin login ───────────────────────────────────────────────────────────────

export async function adminLogin(password: string): Promise<boolean> {
  const res = await apiFetch("/login", {
    method: "POST",
    body: JSON.stringify({ password }),
  });
  if (res?.ok) {
    adminToken = password;
    return true;
  }
  return false;
}

// ── Config ────────────────────────────────────────────────────────────────────

export interface RemoteConfig {
  templateAppreciation: CertificateTemplate;
  templateExcellence: CertificateTemplate;
  updatedAt?: string;
  updatedBy?: string;
}

export async function fetchConfig(): Promise<RemoteConfig | null> {
  const { data } = await apiFetch("/config");
  return data;
}

export async function saveConfig(cfg: Omit<RemoteConfig, "updatedAt" | "updatedBy">): Promise<RemoteConfig> {
  const res = await apiFetch("/config", { method: "POST", body: JSON.stringify(cfg), auth: true });
  return res.data;
}

// ── Verify sheets ─────────────────────────────────────────────────────────────

export async function fetchSheets(): Promise<VerifySheet[]> {
  const { data } = await apiFetch("/sheets");
  return Array.isArray(data) ? data : [];
}

export async function saveSheets(sheets: VerifySheet[]): Promise<void> {
  await apiFetch("/sheets", { method: "POST", body: JSON.stringify(sheets), auth: true });
}

// ── Certificates ──────────────────────────────────────────────────────────────
// Public: participants generating/downloading their own certificate write here.

export async function fetchCertificates(): Promise<CertificateRecord[]> {
  const { data } = await apiFetch("/certificates");
  return Array.isArray(data) ? data : [];
}

export async function saveCertificates(records: CertificateRecord[]): Promise<void> {
  await apiFetch("/certificates", { method: "POST", body: JSON.stringify(records) });
}

// ── Settings ──────────────────────────────────────────────────────────────────

export interface RemoteSettings {
  isPublished: boolean;
  eventDate: string;
  failedAttempts: number;
  updatedAt?: string;
  updatedBy?: string;
}

export async function fetchSettings(): Promise<RemoteSettings | null> {
  const { data } = await apiFetch("/settings");
  return data;
}

export async function saveSettings(s: Omit<RemoteSettings, "updatedAt" | "updatedBy">): Promise<RemoteSettings> {
  const res = await apiFetch("/settings", { method: "POST", body: JSON.stringify(s), auth: true });
  return res.data;
}

export async function resetRemoteConfig(): Promise<void> {
  await apiFetch("/reset", { method: "POST", auth: true });
}

// ── Load full state from remote ───────────────────────────────────────────────

export interface RemoteLoadResult {
  partial: Partial<AppState>;
  errors: string[];
  configMeta?: { updatedAt?: string; updatedBy?: string };
  settingsMeta?: { updatedAt?: string; updatedBy?: string };
}

export async function loadRemoteState(): Promise<RemoteLoadResult> {
  const errors: string[] = [];
  const partial: Partial<AppState> = {};
  let configMeta: RemoteLoadResult["configMeta"];
  let settingsMeta: RemoteLoadResult["settingsMeta"];

  const [configRes, sheetsRes, certificatesRes, settingsRes] = await Promise.allSettled([
    fetchConfig(),
    fetchSheets(),
    fetchCertificates(),
    fetchSettings(),
  ]);

  if (configRes.status === "fulfilled") {
    if (configRes.value) {
      partial.templateAppreciation = configRes.value.templateAppreciation;
      partial.templateExcellence = configRes.value.templateExcellence;
      configMeta = { updatedAt: configRes.value.updatedAt, updatedBy: configRes.value.updatedBy };
    }
  } else {
    errors.push(`certificate configuration (${(configRes.reason as Error)?.message ?? "unknown error"})`);
  }

  if (sheetsRes.status === "fulfilled") {
    partial.verifySheets = sheetsRes.value;
  } else {
    errors.push(`participant data (${(sheetsRes.reason as Error)?.message ?? "unknown error"})`);
  }

  if (certificatesRes.status === "fulfilled") {
    partial.certificates = certificatesRes.value;
  } else {
    errors.push(`certificate records (${(certificatesRes.reason as Error)?.message ?? "unknown error"})`);
  }

  if (settingsRes.status === "fulfilled") {
    if (settingsRes.value) {
      partial.isPublished = settingsRes.value.isPublished;
      partial.eventDate = settingsRes.value.eventDate;
      partial.failedAttempts = settingsRes.value.failedAttempts;
      settingsMeta = { updatedAt: settingsRes.value.updatedAt, updatedBy: settingsRes.value.updatedBy };
    }
  } else {
    errors.push(`system settings (${(settingsRes.reason as Error)?.message ?? "unknown error"})`);
  }

  return { partial, errors, configMeta, settingsMeta };
}

// ── Save full state to remote ─────────────────────────────────────────────────
// Certificates are always pushed (public write — needed for every visitor).
// Config/sheets/settings are only pushed when logged in as admin, since those
// are shared configuration only admins are allowed to change.

export interface RemoteSaveResult {
  savedAdminConfig: boolean;
}

export async function saveRemoteState(state: AppState): Promise<RemoteSaveResult> {
  const authed = hasAdminToken();
  const tasks: Promise<unknown>[] = [saveCertificates(state.certificates)];

  if (authed) {
    tasks.push(
      saveConfig({
        templateAppreciation: state.templateAppreciation,
        templateExcellence: state.templateExcellence,
      }),
    );
    tasks.push(saveSheets(state.verifySheets));
    tasks.push(
      saveSettings({
        isPublished: state.isPublished,
        eventDate: state.eventDate,
        failedAttempts: state.failedAttempts,
      }),
    );
  }

  const results = await Promise.allSettled(tasks);
  const failed = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failed.length) {
    const message = failed.map((f) => (f.reason as Error)?.message ?? "Unknown error").join("; ");
    throw new ApiError(message);
  }
  return { savedAdminConfig: authed };
}
