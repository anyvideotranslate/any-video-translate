FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOST=0.0.0.0 \
    PORT=8080 \
    GOOGLE_USE_ADC=true \
    TRANSLATION_V2_MODEL=gpt-6.1-terra \
    GEMINI_TTS_MODEL=gemini-3.8-flash-lite-tts \
    VOICE_GENDER_MODEL_PATH=/app/models/ecapa-gender.onnx \
    LANGUAGE_DETECTOR_CACHE_DIR=/app/models/language-detector

RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg \
      fontconfig \
      libharfbuzz0b \
      ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

COPY . /app

# Stage pre-downloaded models (fetched from avt-models-staging / avt-models-prod
# by CI prior to docker build) into /app/models, and ensure faster-whisper-base
# is baked into the image so Cloud Run never downloads on cold start.
RUN mkdir -p /app/models/language-detector && \
    if [ -f /app/build-models/ecapa-gender.onnx ]; then \
      mv /app/build-models/ecapa-gender.onnx /app/models/ecapa-gender.onnx; \
    fi && \
    if [ -d /app/build-models/language-detector ] && [ "$(ls -A /app/build-models/language-detector)" ]; then \
      cp -r /app/build-models/language-detector/. /app/models/language-detector/; \
    else \
      python3 -c "from faster_whisper.utils import download_model; download_model('base', cache_dir='/app/models/language-detector')"; \
    fi && \
    rm -rf /app/build-models

EXPOSE 8080

CMD ["python3", "main.py"]
