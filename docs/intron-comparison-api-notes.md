# Intron comparison handoff

The creator's final authorized speed benchmark is finished. Do not start another speed fix or paid speed run. Three supplied English clips are 22.069116, 21.720816 and 67.835646 seconds; the creator explicitly approved the full third clip. The private comparison has one original batch and one approved continuation. Recovery must reuse completed paid stages and the original per-clip A/B assignments, not restart the batch.

## Documented non-streaming API

- `POST https://infer.voice.intron.io/tts/v1/generate` takes JSON `text`, `voice_language`, `voice_accent`, `voice_gender`, `output_audio_format`. Use WAV. The response contains `data.audio_path`, `data.audio_duration_in_seconds`, `data.processing_status`.
- Native language/accent pairs are `yo` / `yoruba`, `ha` / `hausa`, `ig` / `igbo`. Male and female voices are documented for each. Do **not** use `en` with a Yoruba accent to substitute for native Yoruba.
- Generate is documented at 30 requests/minute, with `Retry-After` response headers. Its introduction says 4096 characters, but its error example says 100; the enqueue page has a similar 4096 versus 1200 discrepancy. Treat these as documentation inconsistencies, not verified account limits. Do not silently alter words to accommodate them.
- A 503 may contain a text ID for continued polling through `GET /tts/v1/status/{text_id}`. Recover the same queued request rather than submitting another paid generation. Terminal states include `TTS_TEXT_AUDIO_GENERATED` and `TTS_TEXT_AUDIO_PROCESSING_FAILED`.
- An asynchronous alternative is `POST /tts/v1/enqueue` (documented 60/minute) followed by the status endpoint (100/minute). Non-streaming avoids the requested streaming-specific 10–100 character and three-connections-per-minute limits.

## Standard-file listen-back

- `POST https://infer.voice.intron.io/file/v1/upload/sync` uses multipart `audio_file_name`, `audio_file_blob`, `use_language_asr_input`.
- WAV, MP3, MP4, M4A, OGG, WebM and FLAC are documented; sync accepts at most 120 seconds and is limited to 30 requests/minute.
- `yo`, `ha`, `ig` are documented as code-switched native/English STT languages. This is useful for detecting unwanted English but does not prove recognition accuracy.
- Set `use_disable_llm_corrections=TRUE` and `use_category=file_category_general` for listen-back evidence; avoid medical defaults and model-corrected transcripts masking spoken defects.
- Successful data includes `audio_transcript`, `processed_audio_duration_in_seconds`, `file_id`. A 503 can return a file ID for polling instead of another upload.

## Account/usage boundary

`GET https://infer.voice.intron.io/accounts/v1/balance` returns currency-denominated credits (`NGN` or `USD`), **not remaining free minutes**. Keep actual TTS/STT audio-minute accounting separate, include retries/discarded audio, warn at 45 minutes, and disclose estimates or unknown billing rounding. Do not reset accumulated usage for each comparison or equate a currency balance with verified free-hour eligibility.

All credentials remain server-side. Live African providers, ordinary users and customer billing remain unchanged; `intron_enabled_for_live` stays OFF. Both comparison voices must receive the identical final translated/tone-marked text, with identical placement rules. Randomize A/B once per clip; keep the key private to the owner-admin. No release to testers before every-line listen-back and the requested 18-video report.

## Sources checked

- https://docs.voice.intron.io/docs/tts/tts-generate
- https://docs.voice.intron.io/docs/tts/tts-queue
- https://docs.voice.intron.io/docs/tts/tts-status
- https://docs.voice.intron.io/docs/tts/supported-languages-and-accents
- https://docs.voice.intron.io/docs/stt/file-upload-sync
- https://docs.voice.intron.io/docs/stt/supported-languages
- https://docs.voice.intron.io/docs/accounts/credits_balance
