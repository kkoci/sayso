// Line icons, drawn for Sayso. currentColor throughout.
type P = { size?: number; className?: string };

export const Shield = ({ size = 20, className }: P) => (
  <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3 5 5.6v5.6c0 4.3 2.9 7.9 7 9.3 4.1-1.4 7-5 7-9.3V5.6L12 3Z" />
  </svg>
);

export const Check = ({ size = 18, className }: P) => (
  <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </svg>
);

export const Cross = ({ size = 18, className }: P) => (
  <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
    <path d="M6.5 6.5 17.5 17.5M17.5 6.5 6.5 17.5" />
  </svg>
);

export const Dash = ({ size = 14, className }: P) => (
  <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
    <path d="M7 12h10" />
  </svg>
);

export const EyeOff = ({ size = 20, className }: P) => (
  <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
    <circle cx="12" cy="12" r="3" />
    <path d="M4 20 20 4" />
  </svg>
);

/** The bottle from the mockups: neck, shoulders, label band. */
export const Bottle = ({ size = 80, className }: P) => (
  <svg className={className} width={size * 0.5} height={size} viewBox="0 0 40 80" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" aria-hidden="true">
    <path d="M15.5 2.5h9v18.5c0 2.6 1.7 4.4 4.2 7.4 2.5 3 4.3 5.9 4.3 10.1V74a3.5 3.5 0 0 1-3.5 3.5h-19A3.5 3.5 0 0 1 7 74V38.5c0-4.2 1.8-7.1 4.3-10.1 2.5-3 4.2-4.8 4.2-7.4V2.5Z" />
    <path d="M7 52h26" />
  </svg>
);
