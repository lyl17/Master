import { useCallback, useRef, useState } from "react";
import { TopicApiError, topicsApi } from "../api/topics";
import type { TopicUnit } from "../types/topics";

export function useTopicUnit() {
  const [unit, setUnit] = useState<TopicUnit | null>(null);
  const [loading, setLoading] = useState(false);
  const [conflictUnit, setConflictUnit] = useState<TopicUnit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadGenRef = useRef(0);
  const activeUnitIdRef = useRef<string | null>(null);

  const loadUnit = useCallback(async (unitId: string) => {
    const gen = ++loadGenRef.current;
    activeUnitIdRef.current = unitId;
    setLoading(true);
    setError(null);
    setConflictUnit(null);
    try {
      const fresh = await topicsApi.getTopic(unitId);
      if (gen === loadGenRef.current) {
        setUnit(fresh);
      }
      return fresh;
    } catch (err) {
      if (gen === loadGenRef.current) {
        setError(err instanceof Error ? err.message : "加载主题失败");
      }
      return null;
    } finally {
      if (gen === loadGenRef.current) setLoading(false);
    }
  }, []);

  const applyServerUnit = useCallback((next: TopicUnit | null, force = false) => {
    if (next === null) {
      setConflictUnit(null);
      loadGenRef.current += 1;
      activeUnitIdRef.current = null;
      setUnit(null);
      return;
    }
    // P0-03 fix: reject late async responses from an abandoned/previous unit unless explicitly navigating (`force=true`)!
    if (!force && activeUnitIdRef.current !== null && next.id !== activeUnitIdRef.current) {
      return;
    }
    if (!force && activeUnitIdRef.current === null) {
      return;
    }
    setConflictUnit(null);
    setUnit((prev) => {
      if (!force && prev && prev.id === next.id && next.revision < prev.revision) {
        return prev;
      }
      if (force && (!prev || prev.id !== next.id)) {
        loadGenRef.current += 1;
        activeUnitIdRef.current = next.id;
      }
      return next;
    });
  }, []);

  const handleApiError = useCallback((err: unknown, fallback = "操作失败，请重试") => {
    if (err instanceof TopicApiError) {
      // P0-02 fix: ONLY show multi-window version conflict banner for genuine `VERSION_CONFLICT`!
      if (err.status === 409 && err.detail.code === "VERSION_CONFLICT" && err.detail.current) {
        setConflictUnit(err.detail.current);
      }
      setError(err.message);
      return err.message;
    }
    const msg = err instanceof Error ? err.message : fallback;
    setError(msg);
    return msg;
  }, []);

  const resolveConflictWithLatest = useCallback(() => {
    if (conflictUnit) {
      loadGenRef.current += 1;
      activeUnitIdRef.current = conflictUnit.id;
      setUnit(conflictUnit);
      setConflictUnit(null);
      setError(null);
    }
  }, [conflictUnit]);

  return {
    unit,
    loading,
    error,
    setError,
    conflictUnit,
    loadUnit,
    applyServerUnit,
    handleApiError,
    resolveConflictWithLatest,
  };
}
