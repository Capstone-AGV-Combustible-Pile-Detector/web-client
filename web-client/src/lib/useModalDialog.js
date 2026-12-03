import { useEffect, useRef } from "react";

/* Open the dialog modally (showModal, as the original page did) and keep React
   in sync when the user dismisses it natively (Esc / backdrop click): the
   dialog's "close" event does not bubble, so React's onClose never fires.
   The close handler is kept in a ref with an empty dep array so the effect
   runs exactly once per mount — the caller's onClose is a fresh closure on
   every render, and this dialog re-renders on every dashboard tick. */
export function useModalDialog(onClose) {
  const ref = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const el = ref.current;
    if (!el.open) el.showModal();
    const h = () => closeRef.current();
    el.addEventListener("close", h);
    return () => el.removeEventListener("close", h);
  }, []);
  return ref;
}
