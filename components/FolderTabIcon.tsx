import React from 'react';

interface FolderTabIconProps {
  color: string;
  backColor?: string;
  isActive?: boolean;
  isAllNotes?: boolean;
  className?: string;
}

/**
 * Dimensional, tactile two-tone folder icon with a subtle peeking cream paper slip
 * that tilts slightly open on active/hover states.
 */
const FolderTabIcon: React.FC<FolderTabIconProps> = ({
  color,
  backColor,
  isActive = false,
  isAllNotes = false,
  className = 'w-6 h-6',
}) => {
  if (isAllNotes) {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        className={`${className} shrink-0 motion-safe:transition-transform motion-safe:duration-200 ${isActive ? 'motion-safe:scale-105' : 'motion-safe:group-hover:scale-105'}`}
        aria-hidden="true"
      >
        {/* Back index sheet */}
        <rect
          x="5"
          y="3"
          width="14"
          height="16"
          rx="2.6"
          fill="currentColor"
          fillOpacity={isActive ? '0.28' : '0.18'}
          transform="rotate(-4 12 11)"
        />
        {/* Middle warm sheet */}
        <rect
          x="5.5"
          y="4.5"
          width="13.5"
          height="15.5"
          rx="2.5"
          fill="currentColor"
          fillOpacity={isActive ? '0.48' : '0.32'}
          transform="rotate(2.5 12 12)"
        />
        {/* Front crisp card */}
        <rect
          x="4.5"
          y="5.5"
          width="14"
          height="15"
          rx="2.6"
          fill="currentColor"
          fillOpacity={isActive ? '1' : '0.88'}
        />
        <line x1="8" y1="10.2" x2="15" y2="10.2" stroke="#FFFDF8" strokeWidth="1.5" strokeLinecap="round" strokeOpacity="0.88" />
        <line x1="8" y1="13.5" x2="13.2" y2="13.5" stroke="#FFFDF8" strokeWidth="1.5" strokeLinecap="round" strokeOpacity="0.65" />
      </svg>
    );
  }

  const back = backColor || color;

  return (
    <svg
      viewBox="0 0 26 24"
      fill="none"
      className={`${className} shrink-0 overflow-visible`}
      aria-hidden="true"
    >
      {/* Back folder tab & shell */}
      <path
        d="M2.5 6.2C2.5 4.98 3.48 4 4.7 4H9.4C10.05 4 10.67 4.29 11.09 4.78L12.3 6.2H21.3C22.52 6.2 23.5 7.18 23.5 8.4V18.3C23.5 19.52 22.52 20.5 21.3 20.5H4.7C3.48 20.5 2.5 19.52 2.5 18.3V6.2Z"
        fill={back}
      />
      {/* Peeking cream paper card inside the folder */}
      <rect
        x="5"
        y={isActive ? '6.6' : '7.8'}
        width="16"
        height="7"
        rx="1.5"
        fill="#FFFDF8"
        fillOpacity="0.92"
        className="motion-safe:transition-all motion-safe:duration-200 motion-safe:group-hover:-translate-y-0.5"
      />
      {/* Front pocket flap */}
      <path
        d="M2.2 9.4C2.2 8.46 2.96 7.7 3.9 7.7H22.1C23.04 7.7 23.8 8.46 23.8 9.4L23.15 18.5C23.07 19.63 22.13 20.5 21 20.5H5C3.87 20.5 2.93 19.63 2.85 18.5L2.2 9.4Z"
        fill={color}
        className={`origin-bottom motion-safe:transition-transform motion-safe:duration-200 ${isActive ? 'scale-y-[0.94]' : 'motion-safe:group-hover:scale-y-[0.95]'}`}
      />
      {/* Top specular highlight rim on front pocket */}
      <line
        x1="4.4"
        y1="8.6"
        x2="21.6"
        y2="8.6"
        stroke="white"
        strokeOpacity="0.38"
        strokeWidth="1"
        strokeLinecap="round"
      />
    </svg>
  );
};

export default FolderTabIcon;
