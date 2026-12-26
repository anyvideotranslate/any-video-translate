# GCP Production Setup Checklist (`avt-prod-avt`, Mumbai `asia-south1`)

Run these steps during production cutover **after**:
1. `avt-runtime@avt-prod-avt.iam.gserviceaccount.com` exists,
2. All production Secret Manager secrets are populated, and
3. The first production deploy (`avt-worker-prod` and `avt-api-prod`) has completed.

## 1. Enable Cloud Tasks & Create Production Queue (`asia-south1`)

```bash
PROJECT=avt-prod-avt
REGION=asia-south1
SA="avt-runtime@${PROJECT}.iam.gserviceaccount.com"

gcloud services enable cloudtasks.googleapis.com --project="$PROJECT"

gcloud tasks queues create avt-translations \
  --project="$PROJECT" \
  --location="$REGION" \
  --max-attempts=1 \
  --max-concurrent-dispatches=20 \
  --max-dispatches-per-second=10

# Allow avt-runtime (API) to enqueue tasks
gcloud projects add-iam-policy-binding "$PROJECT" \
  --member="serviceAccount:${SA}" \
  --role="roles/cloudtasks.enqueuer"

# Allow avt-runtime to attach its own OIDC token to Cloud Tasks HTTP requests
gcloud iam service-accounts add-iam-policy-binding "$SA" \
  --project="$PROJECT" \
  --member="serviceAccount:${SA}" \
  --role="roles/iam.serviceAccountUser"

# Allow avt-runtime to invoke the private worker service via OIDC
gcloud run services add-iam-policy-binding avt-worker-prod \
  --project="$PROJECT" \
  --region="$REGION" \
  --member="serviceAccount:${SA}" \
  --role="roles/run.invoker"

# Allow avt-runtime to call Vertex AI Gemini TTS via ADC
gcloud services enable aiplatform.googleapis.com --project="$PROJECT"
gcloud projects add-iam-policy-binding "$PROJECT" \
  --member="serviceAccount:${SA}" \
  --role="roles/aiplatform.user"
```

## 2. Lease reconciler schedule (after the first production deploy)

```bash
PROJECT=avt-prod-avt
REGION=asia-south1
API_URL=$(gcloud run services describe avt-api-prod --project="$PROJECT" --region="$REGION" --format="value(status.url)")

gcloud services enable cloudscheduler.googleapis.com --project="$PROJECT"
gcloud iam service-accounts create avt-scheduler --project="$PROJECT" --display-name="AVT reconciler scheduler"

gcloud scheduler jobs create http avt-reconcile \
  --project="$PROJECT" \
  --location="$REGION" \
  --schedule="* * * * *" \
  --http-method=POST \
  --uri="${API_URL}/api/internal/scheduler/reconcile" \
  --oidc-service-account-email="avt-scheduler@${PROJECT}.iam.gserviceaccount.com" \
  --oidc-token-audience="avt-reconciler" \
  --attempt-deadline=60s
```

## 3. Verify Production Configuration
- `AVT_ADMIN_EMAILS=admin@anyvideotranslate.com` only on `avt-api-prod`
- `API_SERVER_URL` set on `avt-worker-prod` pointing to `avt-api-prod`
- `CLOUD_TASKS_QUEUE=avt-translations`, `CLOUD_TASKS_LOCATION=asia-south1`, `GOOGLE_CLOUD_PROJECT=avt-prod-avt` set on `avt-api-prod`
- `avt-models-prod` (no lifecycle rule) holds `ecapa-gender.onnx` and `faster-whisper-base`
- `avt-media-prod` (1-day auto-delete lifecycle rule) holds job uploads and outputs only
- `translation_credit_settings` matches `unit_version=2`, `welcome_minutes=300`, `financial_state='active'`
