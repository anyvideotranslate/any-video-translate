# Local voice classifier

Runtime: ONNX Runtime CPU. Architecture: ECAPA-TDNN, binary vocal presentation
classifier trained on VoxCeleb2, supplied by Jaesung Huh. It does not identify a
person's gender identity. Scores are uncalibrated posteriors, not certified accuracy.

Weights: https://huggingface.co/JaesungHuh/voice-gender-classifier
Pinned revision: db1222153bd60337e900be22add7af180452adc0.
Architecture and frontend: https://github.com/JaesungHuh/voice-gender-classifier
Export: feature-input ONNX, opset 17, strict safetensors load, original logits.
The NumPy frontend was compared with upstream torchaudio (maximum absolute
log-mel difference under 0.0001). Output order is **male, female**, from upstream
pred2gender, not a guessed alphabetical order.

The exported ~60 MB model is stored in App Storage, not Git or deployment outputs.
Its digest is checked before use. Worker startup loads and primes it before
accepting requests, keeping cold initialization outside the job's gender budget.
The worker loads and warms a single shared ONNX session at startup using all
CPU threads available to the process. Missing-model startup errors use the
creator-approved previous pitch method, including its legacy default; the
worker remains available and records the fallback.

The active fast_line_gender path reads the decoded mono 16kHz job waveform
once, cuts samples in memory, and starts with three long lines spread across
each ID's full timeline. Lines shorter than 0.6 seconds inherit the group.
Each pilot uses up to one second from each selected line. If sampled minority
speaking time is at least 15%, remaining eligible lines are checked within a
20-second source-audio pool per ID. Exact feature-length buckets are batched
without padding or altered model scores. ORT inference is interruptible at
the 2.85-second wall deadline. The approved duration-weighted majority,
25% / three-line split rule, confidence threshold and pitch boundary are unchanged.

Jobs start analysis as soon as STT returns, concurrently with detected-language
quote validation. Translation and speech wait for gender; copied metric contexts
include the background work. Prepared inputs from older engines are reanalyzed;
current prepared gender evidence is reused instead of running it twice.

A Common-Voice wav2vec2 classifier was locally evaluated and rejected because it
misclassified the retained regression clip. No label flipping or manual speaker
overrides were used to make a model pass.

## Offline line-by-line approval candidate

The exported ONNX file is exactly 61,925,155 bytes (61.93 MB / 59.06 MiB).
The separate full line_gender_review diagnostic is not connected to jobs;
its approved resolver and fallback are shared by the active optimized path.
It tests every retained line with at most three seconds of distributed source
audio and a 60-second aggregate cap per source ID. An uncertain model result
uses that line's pitch check; model unavailability uses the previous per-ID
pitch method, including its legacy default when pitch is unavailable.

Duration-weighted votes determine the default gender per ID. A minority with
at least 25% of speaking time across at least three lines gets a stable
gender-specific voice ID; one anomalous line does not split a group.
Confidence scores remain model evidence, not probabilities for pitch decisions.

The full offline diagnostic intentionally completes every line even when slow,
records its actual wall time including audio reading and voting, and reports
whether it met the three-second target. It must not be enabled in paid jobs
without both runtime compliance and approval of the full line table.

## Upstream MIT license

Copyright (c) 2024 jaesunghuh

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
