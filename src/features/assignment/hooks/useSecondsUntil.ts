import { useEffect, useState } from 'react';

/** Seconds left until `isoTime` (counts down every second), or null when there is no time. */
export function useSecondsUntil(isoTime?: string | null): number | null {
  const target = isoTime ? new Date(isoTime).getTime() : NaN;
  const compute = () => (Number.isNaN(target) ? null : Math.max(0, Math.round((target - Date.now()) / 1000)));
  const [seconds, setSeconds] = useState<number | null>(compute);

  useEffect(() => {
    setSeconds(compute());
    if (Number.isNaN(target)) return;
    const timer = setInterval(() => {
      const next = compute();
      setSeconds(next);
      if (next === 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  return seconds;
}

/** 75 -> "1:15" */
export function formatCountdown(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}
