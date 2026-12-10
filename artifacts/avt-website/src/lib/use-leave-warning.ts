import { useEffect } from "react";

/** Prevent mobile overscroll refresh on the translation surfaces, not the homepage.
 * CSS handles Chromium; the passive:false boundary guard covers older iOS.
 */
export function useNoPullToRefresh() {
  useEffect(() => {
    const root = document.documentElement;
    const body = document.body;
    const old = [root.style.overscrollBehaviorY, body.style.overscrollBehaviorY];
    root.style.overscrollBehaviorY = body.style.overscrollBehaviorY = "none";
    let y = 0;
    const start = (event: TouchEvent) => { y = event.touches[0]?.clientY ?? 0; };
    const move = (event: TouchEvent) => {
      if (event.touches.length !== 1 || event.touches[0].clientY <= y) return;
      // Nested sheets/transcripts retain their own scroll; only stop a drag
      // when neither the document nor an ancestor can scroll upward.
      if (window.scrollY > 0) return;
      let el = event.target instanceof Element ? event.target : null;
      while (el && el !== body && el !== root) {
        if (el.scrollTop > 0 && el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)) return;
        el = el.parentElement;
      }
      if (event.cancelable) event.preventDefault();
    };
    document.addEventListener("touchstart", start, { passive: true });
    document.addEventListener("touchmove", move, { passive: false });
    return () => {
      root.style.overscrollBehaviorY = old[0]; body.style.overscrollBehaviorY = old[1];
      document.removeEventListener("touchstart", start);
      document.removeEventListener("touchmove", move);
    };
  }, []);
}

/** Warn only during active network work; never request a reload ourselves. */
export function useLeaveWarning(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const onLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [active]);
}
