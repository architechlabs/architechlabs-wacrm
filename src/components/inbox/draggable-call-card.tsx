'use client';

import { useRef, useState, useCallback, type ReactNode, type PointerEvent } from 'react';
import { cn } from '@/lib/utils';

interface DraggableCallCardProps {
  children: ReactNode;
  className?: string;
  ariaLabel: string;
  role?: string;
}

export function DraggableCallCard({
  children,
  className,
  ariaLabel,
  role = 'dialog',
}: DraggableCallCardProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragOffsetRef = useRef<{ dx: number; dy: number }>({ dx: 0, dy: 0 });

  const onPointerDown = useCallback((e: PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, a, input')) return;
    const el = cardRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    dragOffsetRef.current = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    setPos({ x: rect.left, y: rect.top });
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  }, []);

  const onPointerMove = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (!dragging) return;
      const el = cardRef.current;
      const width = el?.offsetWidth ?? 320;
      const height = el?.offsetHeight ?? 120;
      const maxX = Math.max(8, window.innerWidth - width - 8);
      const maxY = Math.max(8, window.innerHeight - height - 8);
      const nextX = Math.min(maxX, Math.max(8, e.clientX - dragOffsetRef.current.dx));
      const nextY = Math.min(maxY, Math.max(8, e.clientY - dragOffsetRef.current.dy));
      setPos({ x: nextX, y: nextY });
    },
    [dragging],
  );

  const onPointerUp = useCallback((e: PointerEvent<HTMLDivElement>) => {
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  }, []);

  return (
    <div
      ref={cardRef}
      role={role}
      aria-label={ariaLabel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      style={
        pos
          ? { left: `${pos.x}px`, top: `${pos.y}px` }
          : { right: '24px', bottom: '24px' }
      }
      className={cn(
        'fixed z-50 w-80 select-none rounded-2xl border border-white/10 bg-[#1f2428] p-3.5 text-white shadow-2xl backdrop-blur-md',
        dragging ? 'cursor-grabbing' : 'cursor-grab',
        className,
      )}
    >
      {children}
    </div>
  );
}
