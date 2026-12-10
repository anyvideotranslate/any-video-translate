# Backend speech providers

The mobile app's API endpoints and response shapes are unchanged.

## Google Gemini speech synthesis

Supported languages use Cloud Text-to-Speech `gemini-2.5-flash-tts`. Translation
generates a short contextual delivery note for each line, not one tone for the
whole video. Synthesis uses:

- `Speak naturally, gently matching this emotion: <note>. Don't exaggerate.`
- Without a clear note: `Speak naturally and conversationally.`

Female speakers rotate between **Kore / Aoede**, and male speakers between
**Charon / Fenrir**. An assigned speaker retains its voice within a video.
Unsupported languages use available Google voices in this order:
**Chirp 3 HD → Neural2 → WaveNet → Standard**.

### Google Cloud setup

In the **Google Cloud project named in the service-account JSON**:

1. Enable [Cloud Text-to-Speech API](https://console.cloud.google.com/apis/library/texttospeech.googleapis.com).
2. Enable [Vertex AI / Agent Platform API](https://console.cloud.google.com/apis/library/aiplatform.googleapis.com).
3. Ensure billing is enabled. The legacy API key must permit Cloud Text-to-Speech.
4. Gemini requires `aiplatform.endpoints.predict`; for authenticated service-account
   or user identities this is included in **Vertex AI User**
   (`roles/aiplatform.user`). Follow Google's
   [Gemini-TTS authentication/setup guide](https://cloud.google.com/text-to-speech/docs/gemini-tts).

Create a service account under **IAM & Admin → Service Accounts**, grant it
**Vertex AI User**, then create/download a JSON key under its **Keys** tab.
Store the complete JSON in the secret **`GOOGLE_SERVICE_ACCOUNT_JSON`**, not in
a source file or chat. Never commit the JSON/private key.

Gemini uses `Authorization: Bearer <access token>` and `X-Goog-User-Project`
with that JSON's project ID. Google's `google-auth` library signs the token
request, caches credentials in memory, and refreshes expired/near-expiry tokens
automatically. Credentials are loaded lazily so a missing/malformed secret
produces a safe, actionable translation error rather than a startup crash.

The existing `GOOGLE_TTS_API_KEY` remains in use for legacy voices. Gemini does
not silently fall back to the API key if service-account configuration fails.
Do not save an expiring access token as either credential secret.

Authentication/enablement failures are reported explicitly rather than silently
replacing Gemini with older voices. Keys are sent in headers, not URLs.

## Sarvam speech recognition

Both REST and Batch requests explicitly pin **`saaras:v3`**, with
`mode=transcribe`. The model is not taken from Sarvam's newer default.

Supported Indian languages: Hindi, Bengali, Kannada, Malayalam, Marathi, Odia,
Punjabi, Tamil, Telugu, Gujarati, Assamese, Urdu, Nepali, Konkani, Kashmiri,
Sindhi, Sanskrit, Santali, Manipuri, Bodo, Maithili, and Dogri.

### Recognition versus dubbed output

All 22 languages above are supported for **input speech recognition**. The app's
output-language picker includes 15 of them with compatible Google voices.

The five additional output choices are **Odia (`or-IN`), Nepali (`ne-NP`),
Konkani (`kok-IN`), Sindhi (`sd-IN`), and Maithili (`mai-IN`)**. These use the
existing `gemini-2.5-flash-tts` model; Google currently lists their voices as
Preview. Each returned a playable MP3 in a short live synthesis check on
2026-10-01. The translation prompt uses each language's full name.

Assamese, Kashmiri, Sanskrit, Santali, Manipuri, Bodo, and Dogri remain
recognition-only: they are not listed in Google's Gemini language guide or the
live Cloud TTS voice catalog checked on 2026-10-01, so they are not selectable
for dubbed output. No unsupported voice is silently substituted.

Output locales follow Google's codes; Sarvam's input codes are separate
(for example, Odia is `or-IN` for Gemini but `od-IN` for Sarvam, and Nepali is
`ne-NP` for Gemini but `ne-IN` for Sarvam).

### Sarvam speech-generation beta

Sarvam's `bulbul:v3` API has beta access gates for Assamese (`as-IN`), Kashmiri
(`ks-IN`), Sanskrit (`sa-IN`), Santali (`sat-IN`), Manipuri (`mni-IN`), Bodo
(`brx-IN`), and Dogri (`doi-IN`). Its public model guide still lists 11
generally supported speech-generation languages (10 Indian languages plus
English); its 22-language recognition support is separate.

A live check on 2026-10-01 succeeded for Hindi but all seven additional output
codes required beta access. Native-script validation can mask the entitlement
error; a short English-text probe for the requested locale exposed the beta
gate for Kashmiri, Santali, and Manipuri. This probe does not establish native
pronunciation quality or native-script support.

Sarvam TTS is not connected to dubbing yet. Enable it for these seven only after
Sarvam grants access and native-script synthesis passes. Keep existing output
languages on Google; do not substitute a different language to bypass the gate.

Published speech-generation rates checked on 2026-10-01:

- [Sarvam Bulbul v3](https://docs.sarvam.ai/api/getting-started/pricing):
  ₹30 per 10,000 characters (₹3 per 1,000 characters). Confirm whether any
  beta-specific pricing applies when requesting access.
- [Google Gemini 2.5 Flash TTS](https://cloud.google.com/text-to-speech/pricing):
  $0.50 per million input text tokens plus $10 per million output audio tokens.
  Google counts 25 audio tokens per second, so output audio costs $0.015/minute.

These are provider TTS costs, not app credit prices or total translation costs.
Sarvam charges by text length; Gemini charges mainly by generated audio length.
Any comparison requires a stated text-length assumption and exchange rate.

Indian speech and unidentified Whisper results are routed to Sarvam. Unknown
speech uses `language_code=unknown` for Sarvam's automatic detection, rather than
guessing English.

- Audio **up to 30 seconds**: one REST transcription request, with timestamps.
- Audio **over 30 seconds**: one Batch job, with timestamps and speaker diarization.
- Sarvam's per-file Batch limit is **2 hours**. The app's existing upload limits
  still apply; they have not been increased.

Uploads stream the whole file and replay it correctly for transient retries.
Azure and Google signed storage uploads receive the appropriate headers.
Cancellation stops subsequent requests/polling/downloads, but cannot undo a
provider job that has already started.

References:
[REST](https://docs.sarvam.ai/api-reference/speech-to-text/transcribe),
[Batch](https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/batch-api).

## Regression tests

Run the existing Python backend test suite, including mocked provider and
storage-transport contract tests:

```sh
PYTHONDONTWRITEBYTECODE=1 .pythonlibs/bin/python3.12 \
  -m unittest discover -s .migration-backup -p 'test_*.py'
```

These tests do not make paid provider requests. Live Gemini dubbing additionally
requires Google Cloud access; mock success does not prove that access.