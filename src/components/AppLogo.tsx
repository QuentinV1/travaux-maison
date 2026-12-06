import React, { useId } from 'react';

export interface AppLogoProps {
  className?: string;
  /** 'badge' affiche l'icône complète avec fond dégradé arrondi ; 'mark' affiche uniquement le tracé blanc. */
  variant?: 'badge' | 'mark';
  title?: string;
}

export const AppLogo: React.FC<AppLogoProps> = ({
  className = 'w-8 h-8',
  variant = 'badge',
  title = 'MaMaison',
}) => {
  const uid = useId().replace(/:/g, '');
  const bgId = `mamaison-bg-${uid}`;
  const clipId = `mamaison-clip-${uid}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      role="img"
      aria-label={title}
    >
      {variant === 'badge' && (
        <>
          <defs>
            <linearGradient
              id={bgId}
              x1="6"
              y1="4"
              x2="58"
              y2="60"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#0f172a" />
              <stop offset="55%" stopColor="#0c4a6e" />
              <stop offset="100%" stopColor="#0284c7" />
            </linearGradient>
            <clipPath id={clipId}>
              <rect width="64" height="64" rx="16" />
            </clipPath>
          </defs>

          <rect width="64" height="64" rx="16" fill={`url(#${bgId})`} />

          {/* Grille architecturale subtile */}
          <g clipPath={`url(#${clipId})`} stroke="#ffffff" strokeOpacity="0.08" strokeWidth="1">
            <path d="M16 0V64M32 0V64M48 0V64M0 16H64M0 32H64M0 48H64" />
          </g>

          {/* Reflet discret sur la bordure */}
          <rect
            x="1"
            y="1"
            width="62"
            height="62"
            rx="15"
            stroke="#ffffff"
            strokeOpacity="0.16"
            strokeWidth="1.5"
          />
        </>
      )}

      {/* Remplissage subtil de la pièce gauche (évocation plan 2D) */}
      <rect
        x="19.5"
        y="30"
        width="12.5"
        height="17.5"
        rx="1.5"
        fill="#38bdf8"
        fillOpacity={variant === 'badge' ? '0.24' : '0.28'}
      />

      {/* Cloisons intérieures (plan 2D avec passage de porte) */}
      <path
        d="M32 47.5V35.5M18.5 39H26.5"
        stroke="#bae6fd"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Fenêtre lumineuse ambre (touche chaleureuse & design) */}
      <rect x="36" y="34" width="6.5" height="6.5" rx="1.6" fill="#fbbf24" />

      {/* Murs extérieurs de la maison */}
      <path
        d="M18 29.5V48H46V29.5"
        stroke="#ffffff"
        strokeWidth="4.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Toiture architecturale */}
      <path
        d="M11 30.5L32 13.5L53 30.5"
        stroke="#ffffff"
        strokeWidth="4.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
};
