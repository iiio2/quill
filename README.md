## Setup

```bash
pnpm i
```
Next, copy the `.env.example` to `.env` and fill the env variables.

- **Login:** the app refuses every request until `NUXT_AUTH_PASSWORD` is set (16+ characters). The browser asks for it on first visit. Serve the app over HTTPS in production, because the password is sent with every request.
- **Sending:** emails go to `NUXT_RESEND_TEST_TO` unless `NUXT_LIVE_SENDING=true`.
- **Recipients:** hidden Excel sheets are ignored. If a file has several sheets or several email columns, you choose which one to use. A CSV with missing or extra fields is rejected.
- **Retries:** with live sending on, each emailed candidate is recorded in `.data/deliveries` (as a hash, no addresses), and uploading the same rows again skips them. Keep that folder on a persistent disk and run a single instance, or point `nitro.storage.deliveries` in `nuxt.config.ts` at a shared store such as Redis. Test mode does not record anything.
- **Rate limits** are kept in memory, so each server instance counts separately.
- **Privacy:** file contents, including candidate names, are sent to OpenAI. Email addresses and phone numbers are masked first, including in filenames and column names.

## Development

```bash
pnpm dev
```

## Tests

```bash
pnpm test
```
