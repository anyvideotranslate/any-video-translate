import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@clerk/react";
import { useApi } from "@/lib/api";
export default function TesterCodeForm() {
  const [code,setCode] = useState(""), [message,setMessage] = useState(""), [busy,setBusy] = useState(false);
  const {api} = useApi(), {userId} = useAuth(), cache = useQueryClient();
  async function submit(event: FormEvent) {
    event.preventDefault(); if (busy || !code.trim()) return;
    setBusy(true); setMessage("");
    try {
      const result = await api<{redeemed:boolean}>("/api/credits/redeem-tester", { method:"POST", json:{code} });
      setMessage(result.redeemed ? "30:00 tester bonus added. Expires in 30 days." : "This code was already redeemed. No second grant.");
      setCode("");
      await Promise.all([cache.invalidateQueries({queryKey:["credits",userId]}),
        cache.invalidateQueries({queryKey:["credits-history",userId]})]);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Code could not be checked."); }
    finally { setBusy(false); }
  }
  return <form onSubmit={submit} style={{display:"grid",gap:10}}>
    <h2>Redeem a tester code</h2>
    <label>Tester code <input value={code} onChange={e=>setCode(e.target.value)} autoCapitalize="characters" maxLength={80}/></label>
    <button className="avt-btn" disabled={busy || !code.trim()}>{busy ? "Checking…" : "Redeem code"}</button>
    {message && <p role="status">{message}</p>}
  </form>;
}
