import { useEffect, useState } from 'react';
import { apiFetch } from '@/api/transport';

export function useMediaQuote(scope?: string, body?: string) {
  const [quote, setQuote] = useState<{ scope: string; body: string; costUsd: number }>();
  useEffect(() => {
    setQuote(undefined);
    if (!scope || !body) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await apiFetch('/models/estimate', {
          method: 'POST', body, signal: controller.signal,
          headers: { 'Content-Type': 'application/json', 'X-OpenTV-Account-Scope': scope },
        });
        if (response.status !== 200) return;
        const { costUsd } = await response.json();
        if (!controller.signal.aborted && Number.isFinite(costUsd) && costUsd > 0) setQuote({ scope, body, costUsd });
      } catch {
        if (!controller.signal.aborted) setQuote(undefined);
      }
    }, 150);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [scope, body]);
  return quote && quote.scope === scope && quote.body === body ? quote.costUsd : undefined;
}
