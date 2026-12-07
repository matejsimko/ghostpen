/** The mascot: a little ghost holding a glowing pen tip. */
export function Ghost({ size = 40, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient id="gp-body" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="1" stopColor="#dcd3ff" />
        </linearGradient>
      </defs>
      <path
        d="M32 6c-12 0-20 9-20 21v27c0 2 2 3 4 2l4-3 4 3c1 1 3 1 4 0l4-3 4 3c1 1 3 1 4 0l4-3 4 3c2 1 4 0 4-2V27C52 15 44 6 32 6z"
        fill="url(#gp-body)"
      />
      <ellipse cx="25" cy="27" rx="3.2" ry="4.2" fill="#1b1535" />
      <ellipse cx="39" cy="27" rx="3.2" ry="4.2" fill="#1b1535" />
      <ellipse cx="32" cy="36" rx="3" ry="2.2" fill="#1b1535" />
      <circle cx="20" cy="33" r="2.6" fill="#ff9fd8" opacity="0.7" />
      <circle cx="44" cy="33" r="2.6" fill="#ff9fd8" opacity="0.7" />
      <circle cx="56" cy="14" r="4" fill="#7cf7d4" />
      <circle cx="56" cy="14" r="8" fill="#7cf7d4" opacity="0.25" />
    </svg>
  );
}
