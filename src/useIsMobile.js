import { useState, useEffect } from 'react';

// The whole app is styled with inline style objects (no CSS file / media
// queries), so "responsive" means tracking the window width in state and
// picking different inline styles in the component — same pattern as
// everything else in this codebase, just driven by JS instead of CSS
// breakpoints. Shared here so every page uses the same breakpoint instead
// of each file defining (and risking drifting from) its own copy.
export const MOBILE_BREAKPOINT = 768;

export function useIsMobile() {
  const [isMobile, setIsMobile] = useState(() => window.innerWidth <= MOBILE_BREAKPOINT);
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth <= MOBILE_BREAKPOINT);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return isMobile;
}

export default useIsMobile;