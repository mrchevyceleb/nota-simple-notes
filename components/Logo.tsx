import React, { useState, useRef, useEffect } from 'react';

interface LogoProps {
  size?: 'sm' | 'md' | 'lg';
}

const Logo: React.FC<LogoProps> = ({ size = 'md' }) => {
  const [jiggling, setJiggling] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  const handlePlayfulTap = () => {
    setJiggling(false);
    requestAnimationFrame(() => {
      setJiggling(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setJiggling(false), 480);
    });
  };

  const badgeSize = size === 'lg' ? 'w-11 h-11 rounded-[13px]' : size === 'sm' ? 'w-7 h-7 rounded-[8px]' : 'w-9 h-9 rounded-[11px]';
  const wordSize = size === 'lg' ? 'text-3xl' : size === 'sm' ? 'text-xl' : 'text-[26px]';

  return (
    <button
      type="button"
      onClick={handlePlayfulTap}
      className="inline-flex items-center gap-2.5 group select-none text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 rounded-xl p-0.5 -m-0.5 cursor-pointer"
      aria-label="Nota"
      title="Nota — Pocket Field Press"
    >
      <div
        className={`${badgeSize} relative flex-shrink-0 motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-out motion-safe:group-hover:-rotate-6 motion-safe:group-hover:scale-105 ${jiggling ? 'animate-logo-jiggle' : ''}`}
        style={{
          background: 'linear-gradient(145deg, var(--nota-logo-top) 0%, var(--nota-logo-mid) 58%, var(--nota-logo-bot) 100%)',
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.34), 0 3px 0 var(--nota-logo-lip), 0 8px 18px -4px var(--nota-accent-glow)',
        }}
      >
        {/* Subtle bound spine stitching notch */}
        <span
          className="absolute inset-y-1.5 left-1.5 w-[2px] rounded-full bg-white/30"
          aria-hidden="true"
        />
        {/* Crisp monogram N */}
        <span
          className="absolute inset-0 flex items-center justify-center pl-0.5 font-display font-bold leading-none"
          style={{
            color: 'var(--nota-logo-fg)',
            fontSize: size === 'lg' ? '23px' : size === 'sm' ? '15px' : '19px',
          }}
          aria-hidden="true"
        >
          N
        </span>
        {/* Folded warm paper corner */}
        <svg
          className="absolute bottom-0 right-0 w-3.5 h-3.5 motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-hover:scale-110"
          viewBox="0 0 14 14"
          fill="none"
          aria-hidden="true"
        >
          <path d="M14 0 L0 14 L14 14 Z" fill="#FFF7EA" fillOpacity="0.48" />
          <path d="M14 0 L0 14 L3.5 14 L14 3.5 Z" fill="#7A240B" fillOpacity="0.20" />
        </svg>
      </div>
      <span className={`${wordSize} font-display font-bold text-charcoal dark:text-text-dark tracking-[-0.02em] leading-none`}>
        Nota
      </span>
    </button>
  );
};

export default Logo;
