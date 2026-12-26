// SPDX-License-Identifier: MIT
import { useState, useCallback, useEffect } from "react";

export interface AuditEntry {
  id: string;
  action: string;
  actor: string;
  timestamp: number;
  detail?: string;
}

const STORAGE_KEY = "auditLog";
const EXPIRY_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 500;

function isAuditEntry(value: unknown): value is AuditEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.id === "string" &&
    typeof entry.action === "string" &&
    typeof entry.actor === "string" &&
    typeof entry.timestamp === "number" &&
    (entry.detail === undefined || typeof entry.detail === "string")
  );
}

function pruneEntries(entries: AuditEntry[], now: number): AuditEntry[] {
  const cutoff = now - EXPIRY_MS;
  return entries
    .filter(entry => entry.timestamp >= cutoff)
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, MAX_ENTRIES);
}

function readStoredLog(): AuditEntry[] {
  try {
    if (typeof window === "undefined" || !window.localStorage) return [];
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return pruneEntries(parsed.filter(isAuditEntry), Date.now());
  } catch {
    return [];
  }
}

function writeStoredLog(entries: AuditEntry[]): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Ignore storage errors (quota exceeded, unavailable storage, etc.)
  }
}

export function useAuditLog() {
  const [log, setLog] = useState<AuditEntry[]>([]);

  useEffect(() => {
    setLog(readStoredLog());
  }, []);

  const record = useCallback((action: string, actor: string, detail?: string) => {
    const now = Date.now();
    const entry: AuditEntry = {
      id: `${now}-${Math.random()}`,
      action,
      actor,
      timestamp: now,
      detail,
    };
    setLog(prev => {
      const next = pruneEntries([entry, ...prev], now);
      writeStoredLog(next);
      return next;
    });
  }, []);

  const exportLogAsJson = useCallback(() => {
    return JSON.stringify(log, null, 2);
  }, [log]);

  return { log, record, exportLogAsJson };
}