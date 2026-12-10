"""Saved courtroom fixture through real adapters; every HTTP call is mocked."""
from dataclasses import asdict
import json
from pathlib import Path
import sys
import threading
from unittest.mock import patch
import uuid
import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"services/translation-worker"))
import pipeline as p
import video_jobs as j
import translation_v2_jobs as bridge
from translation_v2_protocol import REJECTION_SINK

BASE = ROOT/"generated-artifacts/three-video-gender/replacement-paid/courtroom"
OUT = ROOT/"generated-artifacts/courtroom-numeric-ids"


def main():
    OUT.mkdir(parents=True,exist_ok=True)
    retained = json.loads((BASE/"result.json").read_text())
    utterances = [p.Utterance(**row) for row in retained["gender_evidence"]]
    source_before = [(u.source_line_id,u.start,u.end,u.speaker,u.gender,u.text) for u in utterances]
    targets = {row["original"]:row["text"] for row in retained["transcript"] if row["text"]}
    targets.update({"Yes.":"हाँ।", "He refused to, buy my watch.":"उसने मेरी घड़ी खरीदने से इनकार किया।",
                    "It was a gold":"वह सोने की थी", "Rolex watch.":"रोलेक्स घड़ी।"})
    bad = {"Yes.","He refused to, buy my watch.","It was a gold","Rolex watch."}
    requests, rejections = [], []
    lock = threading.Lock()
    def sink(record):
        with lock:
            rejections.append(record)
        (OUT/f"rejected-{uuid.uuid4().hex}.json").write_text(json.dumps(record,ensure_ascii=False,indent=2))
    def http(method,url,**kwargs):
        assert url=="https://api.openai.com/v1/chat/completions", "Unexpected provider call forbidden"
        body = kwargs["json"]
        payload = json.loads(body["messages"][1]["content"])
        assert "line_" not in body["messages"][1]["content"], "Internal IDs leaked to GPT"
        rows = payload.get("target_lines") or [payload["target_line"]]
        idless = body["response_format"]["json_schema"]["name"]=="idless_line_translation"
        if not idless:
            assert [r["id"] for r in rows]==list(range(1,len(rows)+1))
        else:
            assert len(rows)==1 and "id" not in rows[0]
        entries = [{"line_id":r.get("id"),"source_first_words":r.get("source_first_words"),
                    "translation":targets[r["text"]],"delivery_note":""} for r in rows]
        if idless:
            answer = {"translation":entries[0]["translation"],"delivery_note":""}
        else:
            if any(r["text"] in bad for r in rows):
                entries[0]["line_id"]=999  # Reproduce mismatched group and singleton identity.
            answer = {"translations":list(reversed(entries))}
        with lock:
            requests.append({"payload":payload,"idless":idless,"operation":body["response_format"]["json_schema"]["name"]})
        return httpx.Response(200,json={"choices":[{"finish_reason":"stop","message":{
            "content":json.dumps(answer,ensure_ascii=False)}}],"usage":{"total_tokens":1}},
            request=httpx.Request("POST",url))
    job = j.Job("b"*32,OUT/"scratch",OUT/"source.mp4","hi","en",None,retained["source_duration"],0)
    token = REJECTION_SINK.set(sink)
    try:
        with patch.dict("os.environ",{"TRANSLATION_V2_ENABLED":"true","TRANSLATION_V2_MODE":"grouped"}), \
             patch.object(p.HTTP,"request",side_effect=http), \
             patch("provider_admission.OPENAI_BUDGET.admit",return_value=[0,1]):
            rebuilt,text,notes = bridge.prepare(job,utterances,lambda:None)
    finally:
        REJECTION_SINK.reset(token)
    assert len(text)==len(source_before)==64
    assert all(row["steps"]["translation"]["status"]=="translated" for row in job.transcript)
    assert all(text)
    assert any(row["steps"]["translation"]["reason"]=="idless_fallback" for row in job.transcript)
    assert all(row["raw_response_body"] for row in rejections)
    source_after = [(u.source_line_id,u.start,u.end,u.speaker,u.gender,u.text) for u in utterances]
    assert source_after==source_before
    report = {"passed":True,"paid_calls":0,"fixture":"Saved actual courtroom gender/STT transcript",
              "final_lines":len(text),"internal_ids_never_sent":True,"shuffled_responses_joined":True,
              "source_identities_timing_gender_preserved":True,"requests":requests,
              "rejected_attempts":len(rejections),"idless_fallbacks":sum(r["idless"] for r in requests),
              "transcript":job.transcript,
              "scope":"Protocol/fallback proof using retained translations and explicit fixture targets, not new meaning verification."}
    (OUT/"result.json").write_text(json.dumps(report,ensure_ascii=False,indent=2))
    print({key:value for key,value in report.items() if key not in ("requests","transcript")})


if __name__=="__main__":
    main()
