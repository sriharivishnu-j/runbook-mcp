// ─── src/utils.ts ─── Shared utilities for error handling and logging ───

import axios from "axios";

/**
 * Handle Axios errors with descriptive messages.
 * Logs to stderr (never stdout — reserved for MCP protocol).
 * If `silent` is true, only logs without throwing.
 */
export function handleAxiosError(error: unknown, sourceName: string, silent: boolean = false): void {
  if (!axios.isAxiosError(error)) {
    if (!silent) {
      process.stderr.write(`❌ Unexpected error from ${sourceName}: ${String(error)}\n`);
    }
    return;
  }

  const status = error.response?.status;
  const retryAfter = error.response?.headers?.["retry-after"];
  let message: string;

  switch (status) {
    case 401:
      message = `Invalid token for ${sourceName}. Check your credentials.`;
      break;
    case 403:
      message = `Access denied to ${sourceName}. Check repo/space permissions.`;
      break;
    case 404:
      message = `Runbook not found at ${sourceName}. URL: ${error.config?.url || "unknown"}`;
      break;
    case 429:
      message = `Rate limited by ${sourceName}. Retry after ${retryAfter || "unknown"}s`;
      break;
    default:
      if (error.code === "ECONNREFUSED" || error.code === "ENOTFOUND" || error.code === "ETIMEDOUT") {
        message = `Cannot reach ${sourceName}. Check connectivity. (${error.code})`;
      } else {
        message = `Error from ${sourceName}: ${status || error.code || "unknown"} — ${error.message}`;
      }
  }

  process.stderr.write(`❌ ${message}\n`);

  if (!silent && status && status >= 500) {
    // Server errors — don't throw, just log
    return;
  }
}

/**
 * Safely stringify an object for logging (masks tokens/secrets).
 */
export function safeStringify(obj: unknown): string {
  return JSON.stringify(obj, (key, value) => {
    const lowerKey = key.toLowerCase();
    if (lowerKey.includes("token") || lowerKey.includes("secret") || lowerKey.includes("password") || lowerKey.includes("key")) {
      return typeof value === "string" ? "***REDACTED***" : value;
    }
    return value;
  }, 2);
}

/**
 * Log to stderr with timestamp.
 */
export function logStderr(msg: string): void {
  process.stderr.write(`[${new Date().toISOString()}] ${msg}\n`);
}
