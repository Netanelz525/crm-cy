# Direct printing

New CRM print jobs POST multipart data to `https://unifi.kfilter.net/booklet-printer/api/print` using the existing server-only `BOOKLET_PRINTER_API_KEY`, also used by `/api/convert/pdf`. `BOOKLET_PRINTER_PRINT_URL` optionally overrides the destination. No new token is needed.

Black-and-white plans omit the CRM `-bw` suffix; color plans keep `-color`. The request includes `file`, `print_plan`, `copies`, and external `job_id=crm-<CRM UUID>`. Word/Excel files are converted by the existing PDF service before printing. Conversion-only and email-only jobs never call the physical print endpoint.

An accepted response with a provider job identifier completes the CRM record, per the agreed policy: this confirms server acceptance, not physical printer output. No direct-print POST is retried automatically. Network failures or unclear acceptance leave a `delivery_unknown` record and retain the source for investigation; check the printer before submitting another job. Explicit rejection is recorded as failed.

New jobs are never published to Cloudflare. Legacy GET `/api/print-jobs/next` and GET `/api/print-jobs/:id` return 410. Existing completion/failure callbacks remain for jobs already collected before deployment. Historical pending jobs are not automatically resent.

Disable the old polling process on the printer server (`PRINT_QUEUE_ENABLED=0` in the existing worker configuration). Returning 410 prevents collection and database reads, but cannot stop a remote process from making requests. Cloudflare queues and credentials are retained for historical cleanup; no purge or token rotation is required.
