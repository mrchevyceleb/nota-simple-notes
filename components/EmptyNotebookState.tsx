import React, { useState } from 'react';
import { ICONS } from '../constants';

interface EmptyNotebookStateProps {
  folderTitle: string;
  isAllNotes: boolean;
  onAddNote: () => void;
}

/**
 * Interactive tactile paper-stack empty state.
 * Gently breathes at rest and fans open playfully when hovered or tapped.
 */
export const EmptyNotebookState: React.FC<EmptyNotebookStateProps> = ({
  folderTitle,
  isAllNotes,
  onAddNote,
}) => {
  const [fanned, setFanned] = useState(false);
  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const effectiveFanned = fanned && !prefersReducedMotion;

  return (
    <div className="flex flex-col items-center justify-center text-center py-12 sm:py-20 px-4 animate-pop-in">
      {/* Interactive fanned stationery stack */}
      <button
        type="button"
        onClick={() => setFanned(v => !v)}
        onMouseEnter={() => setFanned(true)}
        onMouseLeave={() => setFanned(false)}
        aria-label="Play with notebook stack preview"
        className="relative w-56 h-44 mb-8 group cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 rounded-3xl flex items-center justify-center"
      >
        {/* Studio ambient glow behind stack */}
        <div
          className="absolute inset-3 rounded-full blur-2xl opacity-55 dark:opacity-45 pointer-events-none motion-safe:transition-transform motion-safe:duration-500 motion-safe:group-hover:scale-110"
          style={{
            background: 'radial-gradient(circle, var(--nota-accent-glow) 0%, transparent 72%)',
          }}
          aria-hidden="true"
        />

        {/* Back card — Dotted Cobalt */}
        <div
          className="nota-stack-card absolute left-1/2 top-1/2 w-28 h-32 rounded-2xl border border-[#2F6FED]/25 bg-[#EDF3FE] dark:bg-[#1E2B42] shadow-md transition-transform duration-300 ease-out motion-reduce:transition-none pointer-events-none"
          style={{
            transform: effectiveFanned
              ? 'translate(-82%, -52%) rotate(-16deg) scale(1.02)'
              : 'translate(-68%, -50%) rotate(-9deg)',
            backgroundImage: 'radial-gradient(circle, rgba(47,111,237,0.28) 1px, transparent 1px)',
            backgroundSize: '10px 10px',
          }}
          aria-hidden="true"
        >
          <div className="h-2 w-10 mx-auto mt-2.5 rounded-full bg-[#2F6FED]/35" />
        </div>

        {/* Middle card — Warm Legal Pad Yellow */}
        <div
          className="nota-stack-card absolute left-1/2 top-1/2 w-28 h-32 rounded-2xl border border-[#D98A16]/35 bg-[#FBF1C7] dark:bg-[#342B18] shadow-md transition-transform duration-300 ease-out motion-reduce:transition-none pointer-events-none"
          style={{
            transform: effectiveFanned
              ? 'translate(-18%, -54%) rotate(15deg) scale(1.02)'
              : 'translate(-32%, -50%) rotate(8deg)',
            backgroundImage: 'repeating-linear-gradient(to bottom, transparent 0 13px, rgba(217,138,22,0.22) 13px 14px)',
          }}
          aria-hidden="true"
        >
          <div className="h-1.5 w-12 ml-3 mt-4 rounded-full bg-[#D98A16]/45" />
          <div className="h-1.5 w-9 ml-3 mt-2 rounded-full bg-[#D98A16]/28" />
        </div>

        {/* Front hero stationery sheet — outer wrapper owns static fan/scale; inner card owns float keyframes */}
        <div
          className="nota-stack-card relative z-10 transition-transform duration-300 ease-out motion-reduce:transition-none pointer-events-none"
          style={{
            transform: effectiveFanned ? 'translateY(-4px) rotate(-1.5deg) scale(1.04)' : 'rotate(-1deg)',
          }}
        >
          <div className="relative w-32 h-36 rounded-2xl nota-card-surface flex flex-col justify-between p-3.5 text-left animate-float-gentle">
            {/* Mini vermilion bookmark notch */}
            <div className="flex items-center justify-between">
              <span className="h-1.5 w-10 rounded-full bg-accent/80 dark:bg-accent-dark/90" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#1F8A5B]/75" />
            </div>

            {/* Crisp sketched doodle stroke */}
            <svg viewBox="0 0 96 42" className="w-full h-11 overflow-visible" fill="none" aria-hidden="true">
              <path
                d="M6 31 C 18 12, 30 12, 38 25 C 45 36, 56 8, 68 18 C 76 25, 82 14, 90 12"
                stroke="var(--nota-accent)"
                strokeWidth="2.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="90" cy="12" r="2.6" fill="var(--nota-accent)" />
            </svg>

            {/* Subtle faux ink lines */}
            <div className="space-y-1.5">
              <div className="h-1.5 w-full rounded-full bg-charcoal/12 dark:bg-text-dark/15" />
              <div className="h-1.5 w-3/4 rounded-full bg-charcoal/8 dark:bg-text-dark/10" />
            </div>

            {/* Tactile floating nib charm */}
            <div
              className="absolute -bottom-3 -right-3 w-10 h-10 rounded-2xl flex items-center justify-center motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-hover:rotate-12 motion-safe:group-hover:scale-110"
              style={{
                background: 'linear-gradient(145deg, var(--nota-logo-top) 0%, var(--nota-logo-mid) 65%, var(--nota-logo-bot) 100%)',
                color: 'var(--nota-logo-fg)',
                boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.34), 0 3px 0 var(--nota-logo-lip), 0 8px 16px -4px var(--nota-accent-glow)',
              }}
              aria-hidden="true"
            >
              {React.cloneElement(ICONS.pen, { className: 'w-5 h-5' })}
            </div>
          </div>
        </div>
      </button>

      <h2 className="font-display text-2xl sm:text-[28px] font-bold text-charcoal dark:text-text-dark tracking-tight mb-2">
        {isAllNotes ? 'Fresh stack of paper' : `${folderTitle} is wide open`}
      </h2>
      <p className="font-body max-w-sm text-sm sm:text-[15px] text-charcoal/65 dark:text-text-dark/65 leading-relaxed mb-7">
        {isAllNotes
          ? 'Start a new page for quick thoughts, hand-drawn sketches, or voice memos — synced live across your phone and desktop.'
          : 'Drop a quick note, paste a snippet, or sketch an idea here. Everything stays calm, fast, and synced across your devices.'}
      </p>

      <button
        type="button"
        onClick={onAddNote}
        className="nota-keycap-primary min-h-[48px] px-6 py-3 rounded-2xl inline-flex items-center gap-2.5 font-sans font-semibold text-sm sm:text-[15px] cursor-pointer"
      >
        {React.cloneElement(ICONS.plus, { className: 'h-4 w-4' })}
        <span>{isAllNotes ? 'Create Your First Note' : 'Start a Fresh Page'}</span>
      </button>

      {/* Quiet editorial capability caption (non-interactive, clearly distinct from filter pills) */}
      <p className="mt-7 flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 max-w-md text-[12px] font-medium text-charcoal/75 dark:text-text-dark/75">
        {[
          { label: 'Rich text', dot: '#D9552D' },
          { label: 'Freehand sketch', dot: '#2F6FED' },
          { label: 'Voice memos', dot: '#1F8A5B' },
          { label: 'Legal pad', dot: '#D98A16' },
        ].map(item => (
          <span key={item.label} className="inline-flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full shrink-0 opacity-85" style={{ backgroundColor: item.dot }} aria-hidden="true" />
            <span>{item.label}</span>
          </span>
        ))}
      </p>
    </div>
  );
};

interface EmptySearchStateProps {
  searchQuery: string;
  onClearSearch: () => void;
}

export const EmptySearchState: React.FC<EmptySearchStateProps> = ({
  searchQuery,
  onClearSearch,
}) => (
  <div className="flex flex-col items-center justify-center text-center py-16 sm:py-24 px-4 animate-pop-in">
    <div className="relative w-24 h-24 mb-5 flex items-center justify-center">
      <div
        className="absolute inset-1 rounded-2xl nota-card-surface -rotate-6"
        aria-hidden="true"
      />
      <div
        className="relative w-16 h-16 rounded-2xl nota-keycap-secondary flex items-center justify-center text-accent dark:text-accent-dark rotate-3"
      >
        {React.cloneElement(ICONS.search, { className: 'w-7 h-7' })}
      </div>
    </div>
    <h2 className="font-display text-2xl font-bold text-charcoal dark:text-text-dark mb-1.5">
      No matching pages
    </h2>
    <p className="font-body max-w-xs text-sm text-charcoal/65 dark:text-text-dark/65 leading-relaxed mb-6">
      Nothing matched &ldquo;{searchQuery}&rdquo;. Try another keyword or clear your search to see everything.
    </p>
    <button
      type="button"
      onClick={onClearSearch}
      className="nota-keycap-secondary min-h-[44px] px-5 py-2.5 rounded-xl text-sm font-semibold cursor-pointer"
    >
      Clear Search
    </button>
  </div>
);
