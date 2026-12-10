"""One provider-paid development run per authorized clip; never rerun a marker."""
import base64
import argparse
import hashlib
import json
import logging
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import time
from urllib.parse import urlparse
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"services/translation-worker"))
import pipeline as p
import video_jobs as j
from job_storage import JobStorage
from translation_v2 import configured_model
import voice_gender
import speech_rate_limits
import provider_admission
from dataclasses import asdict
from translation_metrics import measure

OUT = ROOT/"generated-artifacts/three-video-gender"
PAID_SET = "replacement-paid"
CASES = [
    ("interview","Nora_Fatehi_Charges_CRORES!_#shorts_-_Finance_With_Sharan_(360_1791901599703.mp4","ta"),
    ("courtroom","I_prefer_them_#judge_#courtroomdrama_#comedy_-_Nazeem_Hussain__1791901512970.mp4","hi"),
]

def save(directory,name,value):
    (directory/name).write_text(json.dumps(value,ensure_ascii=False,indent=2))

def retain_speech_audio(directory, body, data, record):
    """Retain first; a failed meter cannot interrupt a successful response."""
    raw = base64.b64decode(data.get("audioContent", ""))
    text = body.get("input", {}).get("text") or ""
    prompt = body.get("input", {}).get("prompt") or ""
    record["tts_input_utf8_bytes"] = len((text+prompt).encode("utf8"))
    record["tts_input_words"] = len((text+prompt).split())
    extension = ".mp3" if body.get("audioConfig", {}).get("audioEncoding") == "MP3" else ".wav"
    audio_path = directory/f"response-{uuid.uuid4().hex[:12]}{extension}"
    audio_path.write_bytes(raw)
    record["audio_file"] = audio_path.name
    try:
        metadata = json.loads(subprocess.check_output([
            "ffprobe", "-v", "error", "-show_entries", "format=duration",
            "-of", "json", str(audio_path)], timeout=15))
        record["audio_seconds"] = float(metadata["format"]["duration"])
    except Exception as error:
        record["meter_error"] = type(error).__name__

def run_case(label,filename,target):
    source = ROOT/"attached_assets"/filename
    directory = OUT/PAID_SET/label
    directory.mkdir(parents=True,exist_ok=True)
    proof = next(r for r in json.loads((OUT/"fresh-fixed/summary.json").read_text()) if r["clip"]==label)
    assert proof["error"] is None and proof["seconds"]<=5 and proof["content_preserved"]
    assert all(g["right_gender_share"]>=.8 and not g["evidence"]["mixed"] for g in proof["groups"].values())
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    assert digest==proof["source_sha256"]
    assert configured_model()=="gpt-6.1-terra" and p.voice_provider(target)=="gemini"
    scratch = directory/"scratch"
    scratch.mkdir(exist_ok=True)
    shutil.copy2(source,scratch/"input.mp4")
    j._storage = JobStorage(namespace=f"authorized-gender-{label}-{uuid.uuid4().hex[:10]}")
    duration = j._probe_duration(source)
    job = j.Job(uuid.uuid4().hex,scratch,scratch/"input.mp4",target,"auto",None,
                duration,0,audio_mode="mute",priority="paid")
    # Write BEFORE the first provider request; exclusive creation prevents any
    # accidental retry of the whole paid run, even after an interrupted shell.
    with (directory/"run-started.json").open("x") as marker:
        json.dump({"authorized_runs":1,"source_sha256":digest,"target":target,
                   "model":configured_model(),"started_epoch":time.time()},marker)
    original_http, original_set = p.HTTP.request,job.set
    original_gender, original_stt = p._assign_genders, j.transcribe_utterances
    original_mark, original_clear = provider_admission.mark_wait, provider_admission.clear_wait
    records,events = [],[]
    gender_rows, waits, wait_starts = [], [], {}
    lock = threading.Lock()
    started = time.monotonic()
    def gender(path, utterances):
        try:
            return original_gender(path, utterances)
        finally:
            gender_rows[:] = [asdict(u) for u in utterances]
            try:
                save(directory, "gender-evidence.json", gender_rows)
            except Exception as error:
                print(f"{label} GENDER_AUDIT_WRITE_FAILED type={type(error).__name__}", flush=True)
    def transcribe(*args, **kwargs):
        with measure("transcription"):
            return original_stt(*args, **kwargs)
    def mark(ticket):
        original_mark(ticket)
        with lock:
            wait_starts[ticket] = time.monotonic()
    def clear(ticket):
        original_clear(ticket)
        end = time.monotonic()
        with lock:
            begin = wait_starts.pop(ticket, None)
            if begin is not None:
                waits.append({"started_seconds":begin-started,
                              "finished_seconds":end-started,"seconds":end-begin})
    def stage(name,progress):
        events.append({"stage":name,"seconds":round(time.monotonic()-started,4)})
        print(f"{label} stage={name} progress={progress:.3f}",flush=True)
        original_set(name,progress)
    job.set = stage
    def request(method,url,**kw):
        parsed = urlparse(url)
        body = kw.get("json") or {}
        # Never record auth headers, query parameters or full credential URLs.
        record = {"host":parsed.hostname,"path":parsed.path,"started_seconds":time.monotonic()-started,
                  "model":body.get("model") or body.get("voice",{}).get("modelName")
                          or (kw.get("data") or {}).get("model"),
                  "schema":body.get("response_format",{}).get("json_schema",{}).get("name"),
                  "voice":body.get("voice",{}).get("name")}
        request_started = time.monotonic()
        response = None
        try:
            response = original_http(method,url,**kw)
            record.update(status=response.status_code,seconds=time.monotonic()-request_started)
            try:data=response.json()
            except ValueError:data={}
            if isinstance(data,dict):
                record["usage"] = data.get("usage") or data.get("usageMetadata")
                if parsed.hostname == "api.groq.com":
                    record["source_audio_seconds"] = data.get("duration")
                if parsed.hostname == "api.openai.com" and response.is_success:
                    filename = f"gpt-response-{uuid.uuid4().hex[:12]}.json"
                    save(directory,filename,data)
                    record["response_file"] = filename
                record["request_id"] = data.get("metadata",{}).get("request_id")
                if parsed.hostname=="api.deepgram.com" and response.is_success:
                    record["source_audio_seconds"]=data.get("metadata",{}).get("duration")
                    save(directory,"paid-stt.json",data)
                if parsed.hostname=="texttospeech.googleapis.com" and response.is_success:
                    audit_started = time.monotonic()
                    retain_speech_audio(directory, body, data, record)
                    record["audit_seconds"] = time.monotonic()-audit_started
        except Exception as exc:
            record["exception" if response is None else "audit_error"]=type(exc).__name__
            record["seconds"]=time.monotonic()-request_started
            if response is None:
                raise
        finally:
            with lock:
                records.append(record)
                try:
                    save(directory,"provider-requests.json",records)
                except Exception as audit_error:
                    print(f"{label} AUDIT_RECORD_WRITE_FAILED type={type(audit_error).__name__}",flush=True)
        return response
    error = None
    p.HTTP.request = request
    p._assign_genders, j.transcribe_utterances = gender, transcribe
    provider_admission.mark_wait, provider_admission.clear_wait = mark, clear
    try:
        j._process(job)
        with j._finishing_measure(job,"media_upload"):
            j._storage.upload(job,scratch/"output.mp4")
        with j._finishing_measure(job,"state_persistence"):
            j._persist_job(job)
        job.set("done",1.)
        job.finished = time.time()
        j._persist_job(job)
        shutil.copy2(scratch/"output.mp4",directory/f"{label}-{target}.mp4")
    except Exception as exc:
        error = {"type":type(exc).__name__,"message":str(exc)[:1500]}
    finally:
        p.HTTP.request=original_http
        p._assign_genders, j.transcribe_utterances = original_gender, original_stt
        provider_admission.mark_wait, provider_admission.clear_wait = original_mark, original_clear
        save(directory,"result.json",{
            "status":"failed" if error else "done","error":error,
            "elapsed_seconds":round(time.monotonic()-started,4),"source_duration":duration,
            "target":target,"source_sha256":digest,"stages":events,
            "stage_timings":job.stage_timings,"performance":job.metrics.snapshot(),
            "dub_stats":job.dub_stats,"transcript":job.transcript,"provider_requests":records,
            "model":configured_model(),"customer_billing":"No credits reserved, debited or changed.",
            "storage_namespace":j._storage.prefix,
            "gender_evidence":gender_rows,
            "admission_waits":waits,
            "voice_admission":{"rpm":round(60/speech_rate_limits.DEVELOPMENT_GEMINI_GATE.interval),
                               "http_slots":40,"includes_retries":True},
        })
    print(f"{'FAILED' if error else 'DONE'} {label} seconds={time.monotonic()-started:.3f}",flush=True)
    if any("exception" in r and r.get("status") is None for r in records):
        raise RuntimeError("Unresolved failed-call usage; do not spend on another run.")
    return error

def main():
    global PAID_SET
    parser=argparse.ArgumentParser()
    parser.add_argument("--case",choices=("all","interview","courtroom"),default="all")
    parser.add_argument("--output-set",choices=("replacement-paid","numeric-fixed-paid"),default="replacement-paid")
    args=parser.parse_args()
    PAID_SET = args.output_set
    assert os.getenv("NODE_ENV","development")!="production"
    assert j._storage is None and j._history_loop is None and not j.JOBS
    assert abs(speech_rate_limits.DEVELOPMENT_GEMINI_GATE.interval-60/800)<1e-9
    assert speech_rate_limits.DEVELOPMENT_GEMINI_SLOTS._value == 40
    voice_gender.initialize()
    # Process-local fixture configuration; no production or workspace setting changes.
    os.environ.update(TRANSLATION_V2_ENABLED="true",TRANSLATION_V2_MODEL="gpt-6.1-terra",
                      TRANSLATION_V2_MODE="grouped",TRANSLATION_V2_GROUP_SIZE="3-4")
    failed = False
    for case in CASES:
        if args.case=="all" or case[0]==args.case:
            failed = bool(run_case(*case)) or failed
    if failed:
        raise SystemExit(1)

if __name__=="__main__":
    logging.basicConfig(level=logging.INFO)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    main()
