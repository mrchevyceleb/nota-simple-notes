import { useCallback, useState } from 'react';
import { useOptionalThemeStudio } from './useThemeStudio';
import { ColorMode } from '../themes/types';

export type Theme = ColorMode;

/**
 * Backwards-compatible light/dark hook backed by ThemeStudioProvider when mounted.
 */
export const useTheme = (): [Theme, () => void] => {
  const studio = useOptionalThemeStudio();
  const [fallbackTheme, setFallbackTheme] = useState<Theme>(() => {
    if (typeof document !== 'undefined' && document.documentElement.classList.contains('dark')) {
      return 'dark';
    }
    return 'light';
  });

  const fallbackToggle = useCallback(() => {
    setFallbackTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  }, []);

  if (studio) {
    return [studio.mode, studio.toggleMode];
  }
  return [fallbackTheme, fallbackToggle];
};
