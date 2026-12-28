import { useEffect, useState } from 'react';
import { HealthResponse } from '@wayfinder/shared';
import { getJson } from './api';
import { Banner } from './ui/Banner';

export const UNREACHABLE = "Can't reach Wayfinder right now. Check your connection and try again.";

/**
 * Production only: one GET /api/v1/health when the page loads, which needs no session. Nothing
 * shows when it answers; a banner when it does not.
 */
export function ProductionHealth() {
  const [down, setDown] = useState(false);
  useEffect(() => {
    getJson('/api/v1/health', HealthResponse).then(
      () => setDown(false),
      () => setDown(true),
    );
  }, []);
  return down ? <Banner tone="error">{UNREACHABLE}</Banner> : null;
}
