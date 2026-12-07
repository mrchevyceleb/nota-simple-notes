import React, { useEffect, useMemo, useState } from 'react';
import { FONTS, preloadAllPickerFonts } from '../../themes/fonts';
import { FontCategory, FontDefinition } from '../../themes/types';

interface FontsTabProps {
  activeTitleFontId: string;
  activeBodyFontId: string;
  lookTitleFontId: string;
  lookBodyFontId: string;
  onSelectTitleFont: (fontId: string) => void;
  onSelectBodyFont: (fontId: string) => void;
}

const CATEGORY_ORDER: Array<{ id: FontCategory; label: string }> = [
  { id: 'serif', label: 'Editorial & Book Serif' },
  { id: 'sans', label: 'Clean Sans' },
  { id: 'display', label: 'Expressive Display' },
  { id: 'mono', label: 'Terminal & Typewriter' },
  { id: 'hand', label: 'Handwritten' },
];

const FontsTab: React.FC<FontsTabProps> = ({
  activeTitleFontId,
  activeBodyFontId,
  lookTitleFontId,
  lookBodyFontId,
  onSelectTitleFont,
  onSelectBodyFont,
}) => {
  const [target, setTarget] = useState<'title' | 'body'>('title');

  useEffect(() => {
    preloadAllPickerFonts();
  }, []);

  const activeId = target === 'title' ? activeTitleFontId : activeBodyFontId;
  const lookDefaultId = target === 'title' ? lookTitleFontId : lookBodyFontId;

  const groupedFonts = useMemo(() => {
    const eligible = FONTS.filter((f) =>
      target === 'title' ? f.suitableForTitle : f.suitableForBody
    );
    return CATEGORY_ORDER.map((cat) => ({
      ...cat,
      fonts: eligible.filter((f) => f.category === cat.id),
    })).filter((g) => g.fonts.length > 0);
  }, [target]);

  const handlePick = (font: FontDefinition) => {
    if (target === 'title') onSelectTitleFont(font.id);
    else onSelectBodyFont(font.id);
  };

  return (
    <div className="space-y-4">
      {/* Connected segmented toggle: Titles vs Writing */}
      <div
        role="tablist"
        aria-label="Font target"
        className="grid grid-cols-2 p-1 rounded-2xl nota-well"
      >
        <button
          type="button"
          role="tab"
          aria-selected={target === 'title'}
          onClick={() => setTarget('title')}
          className={`min-h-[40px] rounded-xl text-sm font-semibold transition-colors cursor-pointer ${
            target === 'title'
              ? 'bg-paper-sheet dark:bg-charcoal-dark text-charcoal dark:text-text-dark shadow-xs'
              : 'text-charcoal/65 dark:text-text-dark/65 hover:text-charcoal dark:hover:text-text-dark'
          }`}
        >
          Titles &amp; Headings
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={target === 'body'}
          onClick={() => setTarget('body')}
          className={`min-h-[40px] rounded-xl text-sm font-semibold transition-colors cursor-pointer ${
            target === 'body'
              ? 'bg-paper-sheet dark:bg-charcoal-dark text-charcoal dark:text-text-dark shadow-xs'
              : 'text-charcoal/65 dark:text-text-dark/65 hover:text-charcoal dark:hover:text-text-dark'
          }`}
        >
          Writing &amp; Body
        </button>
      </div>

      <div className="space-y-4">
        {groupedFonts.map((group) => (
          <section key={group.id} className="space-y-2">
            <h3 className="text-xs font-semibold text-charcoal/60 dark:text-text-dark/60 px-1">
              {group.label}
            </h3>
            <div className="grid grid-cols-1 gap-2">
              {group.fonts.map((font) => {
                const isSelected = font.id === activeId;
                const isLookDefault = font.id === lookDefaultId;
                return (
                  <button
                    key={font.id}
                    type="button"
                    onClick={() => handlePick(font)}
                    aria-pressed={isSelected}
                    data-font-id={font.id}
                    className={`w-full min-h-[54px] px-3.5 py-2.5 rounded-2xl border text-left flex items-center justify-between gap-3 transition-transform duration-150 motion-safe:active:scale-[0.99] cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                      isSelected
                        ? 'border-accent dark:border-accent-dark ring-2 ring-accent/25 dark:ring-accent-dark/30'
                        : 'border-charcoal/12 dark:border-white/12 hover:border-charcoal/25 dark:hover:border-white/25'
                    }`}
                    style={{ backgroundColor: 'var(--nota-card-bg)' }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-charcoal/70 dark:text-text-dark/70">
                          {font.name}
                        </span>
                        {isLookDefault && (
                          <span className="text-[11px] text-charcoal/50 dark:text-text-dark/50">
                            Look default
                          </span>
                        )}
                      </div>
                      <p
                        className={`mt-0.5 truncate text-charcoal dark:text-text-dark ${
                          target === 'title' ? 'text-[17px] font-semibold' : 'text-[14px]'
                        }`}
                        style={{
                          fontFamily: font.family,
                          letterSpacing: target === 'title' ? font.displayTracking : undefined,
                          fontVariationSettings:
                            target === 'title' ? font.variationSettings : undefined,
                        }}
                      >
                        {font.sample}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 h-5 w-5 rounded-full flex items-center justify-center border ${
                        isSelected
                          ? 'border-transparent'
                          : 'border-charcoal/20 dark:border-white/20'
                      }`}
                      style={
                        isSelected
                          ? {
                              backgroundColor: 'var(--nota-btn-primary-mid)',
                              color: 'var(--nota-btn-primary-fg)',
                            }
                          : undefined
                      }
                      aria-hidden="true"
                    >
                      {isSelected && (
                        <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                        </svg>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
};

export default FontsTab;
