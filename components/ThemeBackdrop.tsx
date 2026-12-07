import React, { useEffect, useRef } from 'react';
import { BackgroundDefinition, ColorMode } from '../themes/types';
import { drawAnimatedEffect } from '../themes/canvasEffects';
import { useMotionGuard } from '../hooks/useMotionGuard';

interface ThemeBackdropProps {
  background: BackgroundDefinition;
  mode: ColorMode;
  animationsEnabled: boolean;
}

const TARGET_FPS = 28;
const FRAME_INTERVAL_MS = 1000 / TARGET_FPS;
const STATIC_PREVIEW_TIME_SEC = 14.5;

const ThemeBackdrop: React.FC<ThemeBackdropProps> = React.memo(
  ({ background, mode, animationsEnabled }) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const { shouldAnimate } = useMotionGuard(animationsEnabled);
    const animatedEffect = background.animatedEffect;
    const layerStyle = mode === 'dark' ? background.dark : background.light;
    const sceneScrim = mode === 'dark' ? background.sceneScrimDark : background.sceneScrimLight;

    useEffect(() => {
      if (!animatedEffect) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d', { alpha: true });
      if (!ctx) return;

      let width = window.innerWidth;
      let height = window.innerHeight;
      let dpr = Math.min(window.devicePixelRatio || 1, 1.5);

      const resize = () => {
        width = window.innerWidth;
        height = window.innerHeight;
        dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        canvas.width = Math.max(1, Math.floor(width * dpr));
        canvas.height = Math.max(1, Math.floor(height * dpr));
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (!shouldAnimate) {
          drawAnimatedEffect(ctx, width, height, STATIC_PREVIEW_TIME_SEC, animatedEffect, mode);
        }
      };

      resize();
      window.addEventListener('resize', resize, { passive: true });

      // When motion is paused (reduced motion, low power, hidden tab, or user toggle),
      // render a single composed static frame and stop completely (0% ongoing CPU/battery).
      if (!shouldAnimate) {
        drawAnimatedEffect(ctx, width, height, STATIC_PREVIEW_TIME_SEC, animatedEffect, mode);
        return () => {
          window.removeEventListener('resize', resize);
        };
      }

      let rafId = 0;
      let startTs = performance.now();
      let lastDrawTs = 0;
      let slowFrameStreak = 0;
      let frameInterval = FRAME_INTERVAL_MS;

      const tick = (now: number) => {
        rafId = window.requestAnimationFrame(tick);
        const delta = now - lastDrawTs;
        if (delta < frameInterval) return;

        // Graceful battery/thermal back-off if device drops frames consistently
        if (lastDrawTs > 0 && delta > 95) {
          slowFrameStreak += 1;
          if (slowFrameStreak >= 12) {
            frameInterval = 1000 / 15;
          }
        } else {
          slowFrameStreak = 0;
        }

        lastDrawTs = now;
        const elapsedSec = (now - startTs) / 1000 + STATIC_PREVIEW_TIME_SEC;
        drawAnimatedEffect(ctx, width, height, elapsedSec, animatedEffect, mode);
      };

      drawAnimatedEffect(ctx, width, height, STATIC_PREVIEW_TIME_SEC, animatedEffect, mode);
      rafId = window.requestAnimationFrame(tick);

      return () => {
        window.cancelAnimationFrame(rafId);
        window.removeEventListener('resize', resize);
      };
    }, [animatedEffect, mode, shouldAnimate]);

    return (
      <div
        aria-hidden="true"
        className="fixed inset-0 z-0 pointer-events-none overflow-hidden select-none"
        style={{
          ...layerStyle,
          contain: 'strict',
        }}
      >
        {background.sceneImage && (
          <>
            <img
              src={background.sceneImage}
              alt=""
              decoding="async"
              fetchPriority="low"
              className="absolute inset-0 w-full h-full object-cover object-center transition-opacity duration-300"
            />
            {sceneScrim && (
              <div
                className="absolute inset-0"
                style={{ backgroundImage: sceneScrim }}
              />
            )}
          </>
        )}

        {animatedEffect && (
          <canvas
            ref={canvasRef}
            className="absolute inset-0 w-full h-full block"
          />
        )}
      </div>
    );
  }
);

ThemeBackdrop.displayName = 'ThemeBackdrop';

export default ThemeBackdrop;
