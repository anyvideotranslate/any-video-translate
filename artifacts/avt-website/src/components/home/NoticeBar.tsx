import { useEffect, useState } from "react";
import { subscribe } from "./notice";

export default function NoticeBar() {
  const [m, setM] = useState("");
  useEffect(() => {
    let t: number;
    const off = subscribe((x) => {
      setM(x);
      window.clearTimeout(t);
      t = window.setTimeout(() => setM(""), 5000);
    });
    return () => {
      off();
      window.clearTimeout(t);
    };
  }, []);
  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: "fixed",
        left: 0,
        right: 0,
        bottom: 20,
        display: "flex",
        justifyContent: "center",
        pointerEvents: "none",
        zIndex: 50,
      }}
    >
      {m && (
        <div
          style={{
            background: "#24173A",
            color: "#FAF6F0",
            padding: "14px 20px",
            borderRadius: 22,
            fontSize: 16,
            fontWeight: 600,
            margin: "0 16px",
            boxShadow: "0 12px 30px rgba(0,0,0,0.3)",
          }}
        >
          {m}
        </div>
      )}
    </div>
  );
}
