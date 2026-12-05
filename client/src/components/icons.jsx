/* Thin-stroke line icons (Lucide-style), 14-16px, gray. */
const I = ({ s = 15, children, ...rest }) => (
  <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...rest}>
    {children}
  </svg>
);

export const IconSearch = p => <I {...p}><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></I>;
export const IconSun = p => <I {...p}><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></I>;
export const IconMoon = p => <I {...p}><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></I>;
export const IconX = p => <I {...p}><path d="M18 6 6 18M6 6l12 12" /></I>;
export const IconChevronL = p => <I {...p}><path d="m15 18-6-6 6-6" /></I>;
export const IconChevronR = p => <I {...p}><path d="m9 18 6-6-6-6" /></I>;
export const IconSort = p => <I {...p}><path d="m8 9 4-4 4 4M8 15l4 4 4-4" /></I>;
export const IconDownload = p => <I {...p}><path d="M12 3v12m0 0 4-4m-4 4-4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></I>;
export const IconPrinter = p => <I {...p}><path d="M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" /><rect x="6" y="14" width="12" height="8" rx="1" /></I>;
export const IconLine = p => <I {...p}><path d="M3 16l4-5 4 3 5-7 5 4" /><path d="M3 21h18" /></I>;
export const IconBar = p => <I {...p}><path d="M6 20v-6M12 20V8M18 20V4" /><path d="M3 21h18" /></I>;
export const IconPower = p => <I {...p}><path d="M12 2v9" /><path d="M18.4 6.6a9 9 0 1 1-12.77.04" /></I>;
export const IconVideo = p => <I {...p}><path d="m22 8-6 4 6 4V8Z" /><rect x="2" y="6" width="14" height="12" rx="2" /></I>;

/* Brand mark: a little pile (three shrinking strata) in white on the green tile. */
export const LogoMark = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#fff"
    strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
    <path d="M5 8h14M8 12h8M11 16h2" />
  </svg>
);
