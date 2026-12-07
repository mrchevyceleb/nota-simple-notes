import { useEffect, useState } from 'react';

export type MotionPauseReason = 'reduced-motion' | 'low-power' | 'user-disabled' | 'hidden' | null;

interface BatteryManagerLike extends EventTarget {
  charging: boolean;
  level: number;
}

interface NavigatorWithBattery extends Navigator {
  getBattery?: () => Promise<BatteryManagerLike>;
  connection?: {
    saveData?: boolean;
    addEventListener?: (type: string, listener: () => void) => void;
    removeEventListener?: (type: string, listener: () => void) => void;
  };
}

export interface MotionGuardState {
  shouldAnimate: boolean;
  pauseReason: MotionPauseReason;
  prefersReducedMotion: boolean;
  isLowPower: boolean;
  isVisible: boolean;
}

export function useMotionGuard(userEnabled: boolean): MotionGuardState {
  const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  const [isVisible, setIsVisible] = useState<boolean>(() => {
    if (typeof document === 'undefined') return true;
    return document.visibilityState !== 'hidden';
  });

  const [isLowPower, setIsLowPower] = useState<boolean>(() => {
    if (typeof navigator === 'undefined') return false;
    const nav = navigator as NavigatorWithBattery;
    return Boolean(nav.connection?.saveData);
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const handleMotion = (e: MediaQueryListEvent) => setPrefersReducedMotion(e.matches);
    mq.addEventListener('change', handleMotion);

    const handleVisibility = () => setIsVisible(document.visibilityState !== 'hidden');
    const handlePageHide = () => setIsVisible(false);
    const handlePageShow = () => setIsVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);

    const nav = navigator as NavigatorWithBattery;
    let batteryRef: BatteryManagerLike | null = null;
    let cancelled = false;

    const recomputePower = () => {
      const saveData = Boolean(nav.connection?.saveData);
      const batteryLow = Boolean(batteryRef && !batteryRef.charging && batteryRef.level <= 0.2);
      setIsLowPower(saveData || batteryLow);
    };

    if (typeof nav.getBattery === 'function') {
      nav
        .getBattery()
        .then((battery) => {
          if (cancelled) return;
          batteryRef = battery;
          recomputePower();
          battery.addEventListener('levelchange', recomputePower);
          battery.addEventListener('chargingchange', recomputePower);
        })
        .catch(() => {
          // Battery API unavailable or blocked
        });
    }

    nav.connection?.addEventListener?.('change', recomputePower);

    return () => {
      cancelled = true;
      mq.removeEventListener('change', handleMotion);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
      batteryRef?.removeEventListener('levelchange', recomputePower);
      batteryRef?.removeEventListener('chargingchange', recomputePower);
      nav.connection?.removeEventListener?.('change', recomputePower);
    };
  }, []);

  let pauseReason: MotionPauseReason = null;
  if (!userEnabled) pauseReason = 'user-disabled';
  else if (prefersReducedMotion) pauseReason = 'reduced-motion';
  else if (isLowPower) pauseReason = 'low-power';
  else if (!isVisible) pauseReason = 'hidden';

  return {
    shouldAnimate: pauseReason === null,
    pauseReason,
    prefersReducedMotion,
    isLowPower,
    isVisible,
  };
}
