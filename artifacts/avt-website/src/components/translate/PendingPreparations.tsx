import { useEffect, useState } from "react";
import type { Api } from "@/lib/api";

/** Recovery is owner-scoped by the server; never asks the user to guess an ID. */
export default function PendingPreparations({api, onCancelled}: {api:Api; onCancelled:()=>void}) {
  const [files,setFiles] = useState<{preview_id:string; filename:string}[]>([]);
  const [error,setError] = useState<string|null>(null);
  const [busy,setBusy] = useState(false);
  useEffect(()=>{
    let live=true;
    void api<{preparations:typeof files}>("/api/translation/previews").then(r=>{
      if(live) setFiles(r.preparations);
    }).catch(()=>{});
    return ()=>{live=false;};
  },[api]);
  if(!files.length) return null;
  return <div role="status" className="avt-alert">
    {files.map(file=><div key={file.preview_id}>Prepared file: {file.filename}</div>)}
    <button type="button" className="avt-linkbtn" disabled={busy} onClick={async()=>{
      setBusy(true); setError(null);
      try {
        await api("/api/translation/previews",{method:"DELETE"});
        setFiles([]); onCancelled();
      } catch {setError("Could not cancel yet. Check your connection and press Cancel it again.");}
      finally {setBusy(false);}
    }}>{busy?"Cancelling…":"Cancel it"}</button>
    {error && <div role="alert">{error}</div>}
  </div>;
}
