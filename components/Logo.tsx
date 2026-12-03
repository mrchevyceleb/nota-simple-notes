import React from 'react';

const Logo: React.FC = () => {
  return (
    <div className="flex items-center gap-2.5 group select-none">
      <div
        className="w-8 h-8 flex-shrink-0 transition-transform duration-300 ease-out group-hover:-rotate-6 group-hover:scale-105"
        style={{ filter: 'drop-shadow(0 2px 8px rgba(74, 144, 226, 0.45))' }}
      >
        <div className="w-full h-full bg-gradient-to-br from-[#5CA3F2] to-accent rounded-[9px] relative overflow-hidden ring-1 ring-white/25">
          <svg
            className="absolute bottom-0 right-0 w-3.5 h-3.5 text-white transition-transform duration-300 group-hover:scale-110"
            viewBox="0 0 10 10"
            fill="currentColor"
            style={{ opacity: 0.35 }}
          >
            <path d="M10 0 L0 10 L10 10 Z" />
          </svg>
        </div>
      </div>
      <span
        className="text-2xl font-bold text-charcoal dark:text-text-dark tracking-tight"
        style={{ fontFamily: "'Georgia', serif" }}
      >
        Nota
      </span>
    </div>
  );
};

export default Logo;
