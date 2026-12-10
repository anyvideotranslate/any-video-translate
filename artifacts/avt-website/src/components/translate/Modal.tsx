import { useEffect, useRef, type ReactNode } from "react";

export default function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => { if (d?.open) d.close(); };
  }, []);
  return (
    <dialog ref={ref} className="avt-dialog" aria-labelledby="avt-dlg-title" onCancel={(e) => { e.preventDefault(); closeRef.current(); }}>
      <h2 id="avt-dlg-title" style={{ margin: "0 0 12px", fontSize: 24, fontStretch: "108%" }}>{title}</h2>
      {children}
    </dialog>
  );
}
