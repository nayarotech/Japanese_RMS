"use client";
import { useCallback, useEffect, useState } from "react";
import { ApiError, platformApi } from "./api";

/** GET with loading / error state and a reload function. `path === null` = do not load. */
export function useApiGet<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(path !== null);
  const load = useCallback(async () => {
    if (path === null) return;
    setLoading(true);
    setError(null);
    try {
      setData(await platformApi.get<T>(path));
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, "network_error", "Network error"));
    } finally {
      setLoading(false);
    }
  }, [path]);
  useEffect(() => {
    void load();
  }, [load]);
  return { data, error, loading, reload: load, setData };
}
