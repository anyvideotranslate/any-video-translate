import { friendlyText } from "@/lib/translation-failure";
import { useState } from "react";
import { useLocation } from "wouter";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Modal from "./Modal";
import { useApi } from "@/lib/api";
import type { Job, Lang } from "@/lib/jobs";

export default function WrongLanguage({ job, langs, onClose }: { job: Job; langs: Lang[]; onClose: () => void }) {
  const { api } = useApi();
  const [, nav] = useLocation();
  const qc = useQueryClient();
  const [src, setSrc] = useState("");
  const m = useMutation({
    mutationFn: () => api<{ job_id: string }>(`/api/translation/jobs/${job.job_id}/correct`, { method: "POST", json: { source_lang: src } }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["library"] }); onClose(); nav(`/watch/${r.job_id}`); },
  });
  return (
    <Modal title="Wrong language detected" onClose={onClose}>
      <p style={{ fontSize: 16, lineHeight: 1.5, margin: "0 0 16px" }}>
        We heard {job.detected_language || "another language"}. Tell us what is really spoken and we will redo it at no extra cost. You can do this once per video.
      </p>
      <div className="avt-field">
        <label htmlFor="avt-src">Language spoken in the video</label>
        <select id="avt-src" className="avt-select" value={src} onChange={(e) => setSrc(e.target.value)}>
          <option value="">Choose a language</option>
          {langs.map((l) => <option key={l.code} value={l.code}>{l.name}{l.native && l.native !== l.name ? ` (${l.native})` : ""}</option>)}
        </select>
      </div>
      {m.isError && <div role="alert" className="avt-alert" style={{ marginTop: 12 }}>{friendlyText((m.error as Error).message, "That didn’t work. Please try again.")}</div>}
      <div className="avt-row" style={{ marginTop: 20, justifyContent: "flex-end" }}>
        <button type="button" className="avt-btn" onClick={onClose}>Cancel</button>
        <button type="button" className="avt-btn avt-btn-primary" disabled={!src || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Starting..." : "Redo it"}</button>
      </div>
    </Modal>
  );
}
