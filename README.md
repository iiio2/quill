## Setup

```bash
pnpm i
```
Next, copy the `.env.example` to `.env` and fill the env variables.

- **Access:** the app has no login. Anyone who can reach it can upload files, use your OpenAI key and send emails, so put it behind your own access control before deploying it.
- **Sending:** emails go to `NUXT_RESEND_TEST_TO` unless `NUXT_LIVE_SENDING=true`.
- **Several files:** add up to 10 at a time. Each file is reviewed and confirmed on its own, and confirmed files are sent one after another. The server allows 10 send runs per hour in total. When that limit is reached, the files that were not sent go back to the confirm step and show when to try again. If an address appears in more than one file, or may already have been emailed since the page was opened, you get a warning, but it is not blocked.
- **Recipients:** hidden Excel sheets are ignored. If a file has several sheets or several email columns, you choose which one to use. A CSV with missing or extra fields is rejected.
- **Retries:** with live sending on, each emailed candidate is recorded in the `NUXT_DELIVERIES_DIR` folder (as a hash, no addresses), and uploading the same rows again skips them. In production, live sending needs this set to the absolute path of an existing, writable folder, and the server does not start without it. `pnpm dev` uses `.data/deliveries` when it is not set. Keep the folder on a persistent disk and run a single instance, or mount a shared store such as Redis in `server/plugins/deliveries.ts` instead. Test mode does not record anything.
- **Upgrading:** live deployments used to keep these records in `.data/deliveries`, inside the folder the server was started from. Before the first start with `NUXT_DELIVERIES_DIR`, point it at that folder or copy its files to the new one. Otherwise people who were already emailed can be emailed again. The server refuses to start if any of the old records there are missing from the new folder, and logs a warning whenever the folder has no records.
- **Rate limits** are kept in memory, so each server instance counts separately.
- **Privacy:** file contents, including candidate names, are sent to OpenAI. Email addresses and phone numbers are masked first, including in filenames and column names. The agents run on LangGraph, which also sends their inputs and outputs, masked in the same way but still including candidate names, to LangSmith if any of `LANGSMITH_TRACING`, `LANGSMITH_TRACING_V2`, `LANGCHAIN_TRACING` or `LANGCHAIN_TRACING_V2` is `true`. Leave all four unset unless you want that.

## Development

```bash
pnpm dev
```

## Tests

```bash
pnpm test
```
