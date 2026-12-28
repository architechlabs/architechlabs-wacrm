'use client';

import dynamic from 'next/dynamic';
import { cn } from '@/lib/utils';
import type { BarChartProps } from './bar-chart';

const BarChartImpl = dynamic(
  () => import('./bar-chart').then((mod) => mod.BarChart),
  {
    ssr: false,
    loading: () => (
      <div className="h-full w-full animate-pulse rounded-md bg-muted" />
    ),
  }
);

/**
 * Lazily-loaded BarChart — keeps recharts (~360KB uncompressed) out of
 * the initial page bundle. Charts only render once data arrives, which
 * is never during prerender, so the pulsing skeleton inside a wrapper
 * sized by the caller's className is visually identical to the data
 * loading skeletons these charts already sit behind.
 */
export function LazyBarChart({ className, ...props }: BarChartProps) {
  return (
    <div className={cn(className)}>
      <BarChartImpl {...props} className="h-full w-full" />
    </div>
  );
}
