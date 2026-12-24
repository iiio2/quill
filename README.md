## Setup

```bash
pnpm i
```
Next, copy the `.env.example` to `.env` and fill the env variables.

- **Login:** the app refuses every request until `NUXT_AUTH_PASSWORD` is set (16+ characters). The browser asks for it on first visit. Serve the app over HTTPS in production, because the password is sent with every request.
- **Sending:** emails go to `NUXT_RESEND_TEST_TO` unless `NUXT_LIVE_SENDING=true`.
- **Rate limits** are kept in memory, so each server instance counts separately.
- **Privacy:** file contents, including candidate names, are sent to Google Gemini. Email addresses and phone numbers are masked first.

## Development

```bash
pnpm dev
```
