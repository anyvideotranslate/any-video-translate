"""Summarize retained verification evidence only; no provider calls."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import zipfile
import argparse

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/"services/translation-worker"))
import pipeline as p

OUT = ROOT/"generated-artifacts/three-video-gender/replacement-paid"
TRUTH = {"interview":{"0":"male","1":"female"},
         "courtroom":{"0":"female","1":"male","2":"male"}}
RATES = {"gpt-6.1-terra":(2., .5, 8.), "gpt-6-luna":(.4, .1, 1.6)}


def union_seconds(intervals):
    merged = []
    for begin, end in sorted(intervals):
        if merged and begin <= merged[-1][1]:
            merged[-1][1] = max(end, merged[-1][1])
        else:
            merged.append([begin,end])
    return sum(end-begin for begin,end in merged)


def summarize(label):
    directory = OUT/label
    result = json.loads((directory/"result.json").read_text())
    requests = result["provider_requests"]
    speech = [r for r in requests if r["host"]=="texttospeech.googleapis.com"]
    assert all(r.get("status")==200 and "audio_seconds" in r and "audio_file" in r for r in speech)
    for record in speech:
        assert (directory/record["audio_file"]).exists()
    openai = 0.
    for record in requests:
        if record["host"] != "api.openai.com":
            continue
        usage = record["usage"]
        inp, cached, out = RATES[record["model"]]
        cache = usage.get("prompt_tokens_details",{}).get("cached_tokens",0)
        openai += ((usage["prompt_tokens"]-cache)*inp+cache*cached+usage["completion_tokens"]*out)/1e6
    deepgram_seconds = sum(r["source_audio_seconds"] for r in requests if r["host"]=="api.deepgram.com")
    groq_seconds = sum(max(10.,r["source_audio_seconds"]) for r in requests if r["host"]=="api.groq.com")
    # Legacy Nova-2 prerecorded public-rate assumption, not account invoice.
    deepgram = deepgram_seconds/60*.0043
    groq = groq_seconds/3600*.111
    seconds = sum(r["audio_seconds"] for r in speech)
    bytes_ = sum(r["tts_input_utf8_bytes"] for r in speech)
    output = seconds*25*10/1e6
    input_estimate = bytes_/4*.5/1e6
    cost = {
        "openai_usage_calculated_usd":openai,
        "deepgram_duration_rate_estimate_usd":deepgram,
        "deepgram_rate_assumption_usd_per_minute":.0043,
        "groq_duration_rate_estimate_usd":groq,
        "groq_rate_usd_per_hour":.111,
        "speech_successful_responses":len(speech),
        "speech_measured_output_seconds":seconds,
        "speech_output_duration_calculated_usd":output,
        "speech_input_utf8_bytes":bytes_,
        "speech_input_estimated_usd":input_estimate,
        "speech_input_token_assumption":"UTF-8 bytes / 4; provider token count absent",
        "speech_total_estimated_usd":output+input_estimate,
        "full_provider_cost_estimated_usd":openai+deepgram+groq+output+input_estimate,
        "input_token_sensitivity_total_usd":[openai+deepgram+groq+output,
                                           openai+deepgram+groq+output+bytes_*.5/1e6],
        "invoice_verified":False,
        "note":"All retained successful speech outputs counted, including retries and unused candidates. "
               "Estimates exclude account discounts, credits, taxes and storage/hosting charges. "
               "Speech-input sensitivity is not a guaranteed invoice bound."
    }
    gender = {}
    for row in result["gender_evidence"]:
        evidence = row["gender_evidence"]
        speaker = evidence["source_speaker"]
        item = gender.setdefault(speaker, {"expected":TRUTH[label][speaker], "genders":set(),
                                           "selected_voices":set(), "speaking_seconds":0.,
                                           "matched_id_seconds":0., "mixed":False})
        item["genders"].add(row["gender"])
        # Reconstruct the same deterministic dialogue-order voice preassignment.
        item["selected_voices"].add(p._gemini_voice_for(label,row["gender"],row["speaker"]))
        duration = max(0.,row["end"]-row["start"])
        item["speaking_seconds"] += duration
        if row["gender"] == item["expected"]:
            item["matched_id_seconds"] += duration
        item["mixed"] |= evidence["mixed"]
    for speaker,item in gender.items():
        item["genders"] = sorted(item["genders"])
        item["selected_voices"] = sorted(item["selected_voices"])
        item["majority_id_truth_agreement"] = item["matched_id_seconds"]/item["speaking_seconds"]
        item["voice_provenance"] = "Retained transcript/request" if result["status"]=="done" else (
            "Deterministic dialogue-order preassignment; failed stream did not finish transcript speech audits")
    phases = result["performance"]["phases"]
    finishing = result["dub_stats"].get("finishing")
    timing = {
        "extraction_seconds":result["stage_timings"]["extracting"],
        "transcription_seconds":phases["transcription"]["elapsed_seconds"],
        "gender_seconds":phases["speaker_gender"]["elapsed_seconds"],
        "translation_window_seconds":phases.get("translation",{}).get("elapsed_seconds"),
        "translation_window_start_seconds":phases.get("translation",{}).get("started_seconds"),
        "translation_window_end_seconds":phases.get("translation",{}).get("finished_seconds"),
        "voice_window_seconds":phases.get("voice_generation",{}).get("elapsed_seconds"),
        "voice_window_start_seconds":phases.get("voice_generation",{}).get("started_seconds"),
        "voice_window_end_seconds":phases.get("voice_generation",{}).get("finished_seconds"),
        "timing_repair_window_seconds":phases.get("timing_repairs",{}).get("elapsed_seconds",0.),
        "admission_wait_wall_union_seconds":union_seconds(
            [(r["started_seconds"],r["finished_seconds"]) for r in result["admission_waits"]]),
        "admission_wait_thread_seconds":sum(r["seconds"] for r in result["admission_waits"]),
        "speech_pacing_wait_thread_seconds":phases.get("speech_quota_wait",{}).get("busy_seconds",0.),
        "initial_job_queue_seconds":result["stage_timings"].get("queued",0.),
        "google_429s":sum(r.get("status")==429 for r in speech),
        "all_provider_429s":sum(r.get("status")==429 for r in requests),
        "finishing":finishing,
        "final_render_stage_seconds":(result["stage_timings"].get("mixing",0.)-
                                      finishing.get("media_upload_seconds",0.)-
                                      finishing.get("state_persistence_seconds",0.)) if finishing else None,
        "upload_seconds":finishing.get("media_upload_seconds") if finishing else None,
        "total_seconds":result["elapsed_seconds"],
        "note":"Parallel windows overlap; thread-seconds and phase windows cannot be added to total."
    }
    output_path = directory/f"{label}-{result['target']}.mp4"
    verification = None
    if output_path.exists():
        metadata = json.loads(subprocess.check_output([
            "ffprobe","-v","error","-show_entries","format=duration:stream=codec_name,codec_type,width,height",
            "-of","json",str(output_path)]))
        subprocess.run(["ffmpeg","-v","error","-i",str(output_path),"-f","null","-"],
                       check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
        verification = {"ffprobe":metadata,"complete_decode":"passed",
                        "sha256":hashlib.sha256(output_path.read_bytes()).hexdigest()}
    reviews = [{"line_id":row["line_id"],"original":row["original"],
                "reason":row["steps"]["translation"].get("reason"),
                "attempts":row["steps"]["translation"].get("attempts")}
               for row in result["transcript"] if row["steps"]["translation"].get("status")=="needs_review"]
    return {"clip":label,"status":result["status"],"error":result["error"],
            "gender":gender,"timing":timing,"cost":cost,"voice_admission":result["voice_admission"],
            "google_voices_requested":sorted({r["voice"] for r in speech}),
            "output_path":str(output_path.relative_to(ROOT)) if output_path.exists() else None,
            "output_verification":verification,"translation_review_lines":reviews,
            "truth_scope":"Creator-supplied majority-ID labels; not actual-person time annotation"}


def main():
    global OUT
    parser = argparse.ArgumentParser()
    parser.add_argument("--output-set",choices=("replacement-paid","numeric-fixed-paid"),default="replacement-paid")
    parser.add_argument("--case",choices=("all","courtroom"),default="all")
    args = parser.parse_args()
    OUT = ROOT/"generated-artifacts/three-video-gender"/args.output_set
    labels = ("interview","courtroom") if args.case=="all" else ("courtroom",)
    reports = [summarize(label) for label in labels]
    (OUT/"report.json").write_text(json.dumps(reports,ensure_ascii=False,indent=2))
    text = [
        "Replacement paid verification — development only",
        "Exactly one run per clip under this authorization. No reruns, no customer credit changes, no publication.",
        "Gender target: five seconds for ~two-minute videos; three seconds preferred.",
        "Native classifier unchanged. Reported IDs match supplied majority-ID truth,",
        "not independently annotated actual-person speaking time.",
        "Configured Gemini shared admission: 800 RPM including retries, 40 HTTP slots.",
        ""
    ]
    for report in reports:
        t,c = report["timing"],report["cost"]
        text += [report["clip"].upper(),f"Status: {report['status']}; error: {report['error']}"]
        for speaker,g in report["gender"].items():
            text.append(f"ID {speaker}: truth={g['expected']}; assigned={','.join(g['genders'])}; "
                        f"selected voice={','.join(g['selected_voices'])}; "
                        f"majority-ID agreement={g['majority_id_truth_agreement']:.0%}; mixed={g['mixed']}")
        text += [
            f"Voices actually requested: {', '.join(report['google_voices_requested'])}",
            f"Extraction {t['extraction_seconds']:.4f}s; transcription {t['transcription_seconds']:.4f}s; "
            f"gender {t['gender_seconds']:.4f}s.",
            f"Translation request window {t['translation_window_seconds']:.4f}s "
            f"({t['translation_window_start_seconds']:.4f}–{t['translation_window_end_seconds']:.4f}s).",
            f"Voice request window {t['voice_window_seconds']:.4f}s "
            f"({t['voice_window_start_seconds']:.4f}–{t['voice_window_end_seconds']:.4f}s).",
            f"Later timing-repair window {t['timing_repair_window_seconds']:.4f}s.",
            f"Initial job queue {t['initial_job_queue_seconds']:.4f}s; admission/pacing wait "
            f"{t['admission_wait_wall_union_seconds']:.4f}s wall-time union; "
            f"{t['admission_wait_thread_seconds']:.4f} summed thread-seconds.",
            f"Speech pacing alone: {t['speech_pacing_wait_thread_seconds']:.4f} thread-seconds. "
            f"Google 429s={t['google_429s']}; all-provider 429s={t['all_provider_429s']}.",
            f"Final step/path: {t['finishing'] if t['finishing'] else 'not reached'}",
            f"Final render stage: {t['final_render_stage_seconds']} seconds "
            "(mixing-stage total less separately measured upload and state persistence).",
            f"Finished output path: {report['output_path'] or 'none; translation review stopped the run'}",
            f"Upload: {t['upload_seconds'] if t['upload_seconds'] is not None else 'not reached'} seconds.",
            f"Total: {t['total_seconds']:.4f} seconds.",
            f"OpenAI measured-usage cost ${c['openai_usage_calculated_usd']:.6f}.",
            f"STT public-rate estimate: Deepgram ${c['deepgram_duration_rate_estimate_usd']:.6f}; "
            f"Groq ${c['groq_duration_rate_estimate_usd']:.6f}.",
            f"Speech: {c['speech_successful_responses']} successful responses; "
            f"{c['speech_measured_output_seconds']:.3f} measured generated seconds; "
            f"output cost ${c['speech_output_duration_calculated_usd']:.6f}; "
            f"input estimate ${c['speech_input_estimated_usd']:.6f}.",
            f"Full provider cost estimate INCLUDING speech: ${c['full_provider_cost_estimated_usd']:.6f}.",
            f"Speech-input sensitivity total: ${c['input_token_sensitivity_total_usd'][0]:.6f}–"
            f"${c['input_token_sensitivity_total_usd'][1]:.6f}; not a guaranteed invoice bound.",
            f"Translation review details: {report['translation_review_lines']}",
            f"Offline media verification: {report['output_verification']}",
            ""
        ]
    text += [
        "Costs: GPT-4.1 $2/$0.50 cached/$8 per million input/output tokens;",
        "GPT-4.1-mini $0.40/$0.10 cached/$1.60. Groq whisper-large-v3 $0.111/hour,",
        "ten-second minimum. Legacy Nova-2 prerecorded assumed $0.0043/minute;",
        "account-specific rate and diarization eligibility not independently billed/verified.",
        "Gemini 2.5 Flash TTS: $0.50/million text tokens, $10/million audio tokens,",
        "25 audio tokens/second. Output duration measured from retained MP3 via ffprobe;",
        "includes retries and unused candidates, not just audio placed in the final video.",
        "Google text-token counts were not returned; input estimated as UTF-8 bytes / 4.",
        "These are provider-cost estimates, not invoice totals; discounts, account credits,",
        "tax, hosting and storage fees are not measured. No successful responses lost.",
        "Sources: https://cloud.google.com/text-to-speech/pricing",
        "https://developers.openai.com/api/docs/models/gpt-6.1-terra",
        "https://developers.openai.com/api/docs/models/gpt-6-luna",
        "https://console.groq.com/docs/speech-to-text ; https://deepgram.com/pricing",
        "",
        "Finished videos are attached only when status is done; failure never implies zero speech cost.",
        "No additional paid call is authorized by this report."
    ]
    (OUT/"report.txt").write_text("\n".join(text))
    files = {OUT/"report.json",OUT/"report.txt"}
    for label in labels:
        directory = OUT/label
        for name in ("result.json","provider-requests.json","gender-evidence.json","paid-stt.json","run-started.json"):
            files.add(directory/name)
        data = json.loads((directory/"provider-requests.json").read_text())
        files.update(directory/r["audio_file"] for r in data if r.get("audio_file"))
        files.update(directory/r["response_file"] for r in data if r.get("response_file"))
        files.update(directory.glob("*-gpt-rejections/*.json"))
    with zipfile.ZipFile(OUT/"evidence.zip","w",compression=zipfile.ZIP_DEFLATED) as archive:
        for path in sorted(files):
            archive.write(path,str(path.relative_to(OUT)))
        archive.writestr("sha256-manifest.json",json.dumps(
            {str(path.relative_to(OUT)):hashlib.sha256(path.read_bytes()).hexdigest()
             for path in sorted(files)},indent=2))
    for report in reports:
        print(report["clip"],report["status"],report["cost"]["full_provider_cost_estimated_usd"],
              report["gender"],report["timing"])


if __name__=="__main__":
    main()
