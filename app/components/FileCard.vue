<script lang="ts">
/** When the server accepts send runs again. Shared by all cards, because they share its limit. */
let sendLimitedUntil = 0
</script>

<script setup lang="ts">
import * as v from 'valibot'

const KindSchema = v.picklist(['txt', 'csv', 'xlsx'])

const ParseMetaSchema = v.object({
  bytes: v.number(),
  rowCount: v.optional(v.number()),
  sheetCount: v.optional(v.number()),
  hiddenSheetCount: v.optional(v.number()),
  truncated: v.boolean(),
})

const SheetSchema = v.object({
  name: v.string(),
  rows: v.array(v.record(v.string(), v.unknown())),
  truncated: v.boolean(),
})

const StructuredSchema = v.object({
  summary: v.string(),
  documentType: v.string(),
  fields: v.record(v.string(), v.unknown()),
  sheets: v.optional(v.array(SheetSchema)),
  tags: v.optional(v.array(v.string())),
})

const ExtractResultSchema = v.object({
  filename: v.string(),
  kind: KindSchema,
  parseMeta: ParseMetaSchema,
  sendMode: v.picklist(['live', 'test', 'disabled']),
  structured: StructuredSchema,
})

type ExtractResult = v.InferOutput<typeof ExtractResultSchema>

const SendStatusSchema = v.object({
  index: v.number(),
  recipient: v.optional(v.string()),
  target: v.optional(v.string()),
  status: v.picklist(['sending', 'sent', 'failed', 'skipped']),
  subject: v.optional(v.string()),
  id: v.optional(v.string()),
  error: v.optional(v.string()),
  reason: v.optional(v.string()),
})
type SendStatus = v.InferOutput<typeof SendStatusSchema>

const PlanStartSchema = v.object({
  total: v.number(),
  columns: v.array(v.string()),
  testMode: v.boolean(),
})

const PlanDoneSchema = v.object({
  sent: v.number(),
  failed: v.number(),
  skipped: v.number(),
  aborted: v.boolean(),
  abortReason: v.optional(v.string()),
})

const ToolCallSchema = v.object({
  toolName: v.string(),
  args: v.unknown(),
})

const ToolResultSchema = v.object({
  toolName: v.string(),
  result: v.unknown(),
})

const LogSchema = v.object({
  message: v.string(),
})

interface AgentActivity {
  id: number
  kind: 'tool-call' | 'tool-result' | 'log'
  toolName?: string
  text: string
}

const props = defineProps<{
  file: File
  /** Addresses selected in the other files on the page. */
  otherRecipients: Set<string>
  /** Addresses that were, or may have been, emailed from this page, including from removed files. */
  emailedRecipients: Set<string>
}>()

const emit = defineEmits<{
  remove: []
  recipients: [emails: string[]]
  emailed: [emails: string[]]
}>()

const ACCEPTED = ['txt', 'csv', 'tsv', 'xlsx', 'xls']

const state = ref<'loading' | 'result' | 'error'>('loading')
const result = ref<ExtractResult | null>(null)
const errorMsg = ref('')
const canRetry = ref(false)
const justCopied = ref(false)

const sendState = ref<'idle' | 'queued' | 'running' | 'done' | 'error'>('idle')
const sendStatuses = ref<SendStatus[]>([])
const sendTotal = ref(0)
const sendTestMode = ref(false)
const sendErrorMsg = ref('')
const sendLimitMsg = ref('')
const agentActivity = ref<AgentActivity[]>([])
const planAborted = ref<{ aborted: boolean, reason?: string } | null>(null)
let activityCounter = 0

const sheetName = ref('')
const emailColumn = ref('')
let sendController: AbortController | null = null
const uploadController = new AbortController()

function getExt(name: string) {
  return name.toLowerCase().split('.').pop() ?? ''
}

async function upload() {
  const { file } = props
  const ext = getExt(file.name)
  if (!ACCEPTED.includes(ext)) {
    state.value = 'error'
    errorMsg.value = `Unsupported file type: .${ext}. Use .txt, .csv, or .xlsx.`
    return
  }

  state.value = 'loading'
  errorMsg.value = ''

  const body = new FormData()
  body.append('file', file)

  try {
    const raw = await $fetch('/api/upload', { method: 'POST', body, signal: uploadController.signal })
    result.value = v.parse(ExtractResultSchema, raw)
    state.value = 'result'
    // With several sheets the user has to say which one lists the people to email.
    sheetName.value = sheets.value.length === 1 ? sheets.value[0]!.name : ''
    emailColumn.value = defaultEmailColumn(rows.value)
  }
  catch (e: unknown) {
    const err = e as { statusCode?: number, statusMessage?: string, data?: { statusMessage?: string }, message?: string }
    errorMsg.value = err.statusMessage || err.data?.statusMessage || err.message || 'Upload failed.'
    // Any other 4xx is about the file itself, so sending the same file again cannot help.
    canRetry.value = !err.statusCode || err.statusCode === 429 || err.statusCode >= 500
    state.value = 'error'
  }
}

onMounted(upload)

const sheets = computed(() => result.value?.structured.sheets ?? [])
const sheet = computed(() => sheets.value.find(s => s.name === sheetName.value))
const rows = computed(() => sheet.value?.rows ?? [])
const rowColumns = computed(() => columnsOf(rows.value))
const emailColumns = computed(() => findEmailColumns(rows.value))
const recipients = computed(() => (emailColumn.value ? emailsIn(rows.value, emailColumn.value) : []))
const recipientCount = computed(() => recipients.value.length)
const emailedCount = computed(() => recipients.value.filter(email => props.emailedRecipients.has(email)).length)
const overlapCount = computed(() => recipients.value.filter(email =>
  props.otherRecipients.has(email) && !props.emailedRecipients.has(email)).length)
const isSending = computed(() => sendState.value === 'queued' || sendState.value === 'running')

watch(recipients, emails => emit('recipients', emails))

/** "sending" counts too: if the run stops there, the email may still have gone out. */
const emailed = computed(() => (sendTestMode.value
  ? []
  : sendStatuses.value.flatMap(({ status, recipient }) =>
      recipient && (status === 'sent' || status === 'sending') ? [recipient.toLowerCase()] : [])))

watch(emailed, emails => emit('emailed', emails))

function onSheetChange() {
  emailColumn.value = defaultEmailColumn(rows.value)
}

const sendCounts = computed(() => {
  const count = (status: SendStatus['status']) => sendStatuses.value.filter(s => s.status === status).length
  const [sent, failed, skipped] = [count('sent'), count('failed'), count('skipped')]
  return { sent, failed, skipped, unprocessed: Math.max(0, sendTotal.value - sent - failed - skipped) }
})

function stopSending() {
  sendController?.abort()
  sendController = null
  if (sendState.value === 'queued') sendState.value = 'idle'
}

onBeforeUnmount(() => {
  uploadController.abort()
  stopSending()
})

/** Files are sent one after another: they share one Resend account and its rate limit. */
async function startSending() {
  if (!rows.value.length || sendState.value !== 'idle') return

  const controller = new AbortController()
  sendController = controller
  sendState.value = 'queued'
  sendLimitMsg.value = ''
  await inTurn(async () => {
    if (controller.signal.aborted) return
    if (Date.now() < sendLimitedUntil) holdBack()
    else await send(controller)
  })
}

/** Back to the confirm step rather than sending later unattended: these can be real emails. */
function holdBack() {
  sendState.value = 'idle'
  // Rounded up to the minute, so the time shown is never too early.
  const retryAt = new Date(Math.ceil(sendLimitedUntil / 60_000) * 60_000)
  const time = retryAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  sendLimitMsg.value = `The server's send limit was reached, so this file was not sent. Try again at ${time}.`
}

async function send(controller: AbortController) {
  sendState.value = 'running'

  try {
    const response = await fetch('/api/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({
        rows: rows.value,
        emailColumn: emailColumn.value,
        mode: result.value?.sendMode,
        filename: result.value?.filename,
      }),
      signal: controller.signal,
    })

    if (response.status === 429) {
      const seconds = Number(response.headers.get('Retry-After')) || 60
      sendLimitedUntil = Date.now() + seconds * 1000
      holdBack()
      return
    }

    if (!response.ok || !response.body) {
      sendState.value = 'error'
      const detail = await response.json().catch(() => null) as { statusMessage?: string } | null
      sendErrorMsg.value = detail?.statusMessage || `Failed to start sending (HTTP ${response.status})`
      return
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let idx
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const chunk = buffer.slice(0, idx)
        buffer = buffer.slice(idx + 2)
        handleSseChunk(chunk)
      }
    }

    // Only plan-done means the run finished. Without it the connection dropped partway.
    if (sendState.value === 'running') {
      sendState.value = 'error'
      sendErrorMsg.value = 'The connection closed before the run finished.'
    }
  }
  catch (e: unknown) {
    if (controller.signal.aborted) {
      sendState.value = 'done'
      planAborted.value = { aborted: true, reason: 'Stopped. An email already in progress may still arrive.' }
      return
    }
    sendState.value = 'error'
    sendErrorMsg.value = (e as Error).message || 'Streaming failed'
  }
}

function handleSseChunk(chunk: string) {
  let event = 'message'
  let data = ''
  for (const line of chunk.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim()
    else if (line.startsWith('data:')) data += line.slice(5).trim()
  }
  if (!data) return

  let parsed: unknown
  try { parsed = JSON.parse(data) }
  catch { return }

  if (event === 'plan-start') {
    const start = v.parse(PlanStartSchema, parsed)
    sendTotal.value = start.total
    sendTestMode.value = start.testMode
  }
  else if (event === 'row') {
    const status = v.parse(SendStatusSchema, parsed)
    const existing = sendStatuses.value.findIndex(s => s.index === status.index)
    if (existing >= 0) sendStatuses.value[existing] = status
    else sendStatuses.value.push(status)
  }
  else if (event === 'tool-call') {
    const call = v.parse(ToolCallSchema, parsed)
    agentActivity.value.push({
      id: ++activityCounter,
      kind: 'tool-call',
      toolName: call.toolName,
      text: summarizeArgs(call.args),
    })
  }
  else if (event === 'tool-result') {
    const r = v.parse(ToolResultSchema, parsed)
    agentActivity.value.push({
      id: ++activityCounter,
      kind: 'tool-result',
      toolName: r.toolName,
      text: summarizeResult(r.result),
    })
  }
  else if (event === 'log') {
    const log = v.parse(LogSchema, parsed)
    agentActivity.value.push({ id: ++activityCounter, kind: 'log', text: log.message })
  }
  else if (event === 'plan-done') {
    const done = v.parse(PlanDoneSchema, parsed)
    sendState.value = 'done'
    if (done.aborted) planAborted.value = { aborted: true, reason: done.abortReason }
  }
  else if (event === 'error') {
    sendState.value = 'error'
    const err = parsed as { error?: string }
    sendErrorMsg.value = err.error || 'Send stream errored'
  }
}

function summarizeArgs(args: unknown): string {
  if (!args || typeof args !== 'object') return ''
  const entries = Object.entries(args as Record<string, unknown>)
  if (entries.length === 0) return ''
  return entries
    .map(([k, v]) => `${k}=${typeof v === 'string' ? `"${v}"` : JSON.stringify(v)}`)
    .join(', ')
}

function summarizeResult(result: unknown): string {
  if (!result || typeof result !== 'object') return String(result)
  const obj = result as Record<string, unknown>
  if ('error' in obj) return `error: ${String(obj.error)}`
  const keys = Object.keys(obj)
  if (keys.length <= 3) {
    return keys.map(k => `${k}=${JSON.stringify(obj[k])}`).join(', ').slice(0, 200)
  }
  return `${keys.length} fields`
}

async function copyJson() {
  if (!result.value) return
  await navigator.clipboard.writeText(JSON.stringify(result.value.structured, null, 2))
  justCopied.value = true
  setTimeout(() => { justCopied.value = false }, 1500)
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}
</script>

<template>
  <div
    v-if="state === 'loading'"
    class="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-6 py-4 shadow-sm"
  >
    <svg class="h-5 w-5 shrink-0 animate-spin text-slate-500" fill="none" viewBox="0 0 24 24">
      <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" />
      <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 0 1 8-8v4a4 4 0 0 0-4 4H4z" />
    </svg>
    <p class="min-w-0 flex-1 truncate text-sm font-medium text-slate-700">
      Extracting from <span class="font-mono">{{ file.name }}</span>…
    </p>
    <button class="shrink-0 text-sm font-medium text-slate-600 transition hover:text-slate-900" @click="emit('remove')">
      Remove
    </button>
  </div>

  <div
    v-else-if="state === 'error'"
    class="flex flex-wrap items-center gap-3 rounded-2xl border border-red-200 bg-red-50 px-6 py-4"
  >
    <div class="min-w-0 flex-1">
      <p class="truncate font-mono text-sm font-medium text-red-900">
        {{ file.name }}
      </p>
      <p class="mt-1 text-sm text-red-800">
        {{ errorMsg }}
      </p>
    </div>
    <button
      v-if="canRetry"
      class="shrink-0 rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-red-700"
      @click="upload"
    >
      Try again
    </button>
    <button class="shrink-0 text-sm font-medium text-red-800 transition hover:text-red-950" @click="emit('remove')">
      Remove
    </button>
  </div>

  <div
    v-else-if="state === 'result' && result"
    class="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
  >
    <div class="flex items-start justify-between gap-3 border-b border-slate-200 px-6 py-4">
      <div class="min-w-0">
        <div class="flex items-center gap-2">
          <span class="truncate font-mono text-sm font-medium text-slate-900">{{ result.filename }}</span>
          <span class="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs uppercase text-slate-600">
            {{ result.kind }}
          </span>
        </div>
        <p class="mt-1 text-xs text-slate-500">
          {{ formatBytes(result.parseMeta.bytes) }}
          <template v-if="result.parseMeta.rowCount != null">· {{ result.parseMeta.rowCount }} rows</template>
          <template v-if="result.parseMeta.sheetCount != null">· {{ result.parseMeta.sheetCount }} sheets</template>
          <template v-if="result.parseMeta.hiddenSheetCount">· {{ result.parseMeta.hiddenSheetCount }} hidden, ignored</template>
          <template v-if="result.parseMeta.truncated">· truncated</template>
        </p>
      </div>
      <button
        class="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
        @click="copyJson"
      >
        <svg v-if="!justCopied" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M15.75 17.25v3.375A1.875 1.875 0 0 1 13.875 22.5h-7.5A1.875 1.875 0 0 1 4.5 20.625v-9.75A1.875 1.875 0 0 1 6.375 9H9m1.5 0V5.625A1.875 1.875 0 0 1 12.375 3.75h7.5A1.875 1.875 0 0 1 21.75 5.625v9.75A1.875 1.875 0 0 1 19.875 17.25h-3.375" />
        </svg>
        <svg v-else class="h-4 w-4 text-emerald-600" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="m4.5 12.75 6 6 9-13.5" />
        </svg>
        {{ justCopied ? 'Copied' : 'Copy JSON' }}
      </button>
    </div>

    <div class="space-y-6 px-6 py-5">
      <section>
        <h2 class="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
          Summary
        </h2>
        <p class="text-sm leading-relaxed text-slate-800">
          {{ result.structured.summary }}
        </p>
      </section>

      <section class="flex flex-wrap items-center gap-2">
        <span class="text-xs font-semibold uppercase tracking-wide text-slate-500">Type</span>
        <span class="rounded-full bg-slate-900 px-2.5 py-0.5 text-xs font-medium text-white">
          {{ result.structured.documentType }}
        </span>
      </section>

      <section v-if="result.structured.tags?.length">
        <h2 class="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
          Tags
        </h2>
        <div class="flex flex-wrap gap-1.5">
          <span
            v-for="tag in result.structured.tags"
            :key="tag"
            class="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs text-slate-700"
          >
            {{ tag }}
          </span>
        </div>
      </section>

      <section v-if="Object.keys(result.structured.fields).length">
        <h2 class="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
          Fields
        </h2>
        <dl class="divide-y divide-slate-100 rounded-lg border border-slate-200">
          <div
            v-for="(value, key) in result.structured.fields"
            :key="key"
            class="grid grid-cols-3 gap-3 px-3 py-2"
          >
            <dt class="col-span-1 truncate font-mono text-xs text-slate-500">
              {{ key }}
            </dt>
            <dd class="col-span-2 break-words text-sm text-slate-800">
              {{ formatCell(value) }}
            </dd>
          </div>
        </dl>
      </section>

      <section v-if="sheets.length > 1">
        <label class="flex flex-wrap items-center gap-2 text-sm text-slate-700">
          Sheet
          <select
            v-model="sheetName"
            :disabled="sendState !== 'idle'"
            class="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm disabled:opacity-50"
            @change="onSheetChange"
          >
            <option value="" disabled>
              Choose a sheet
            </option>
            <option v-for="s in sheets" :key="s.name" :value="s.name">
              {{ s.name }} ({{ s.rows.length }} rows)
            </option>
          </select>
        </label>
        <p v-if="!sheet" class="mt-2 text-sm text-slate-700">
          Choose the sheet that lists the candidates to reject. Only that sheet is used.
        </p>
      </section>

      <section
        v-if="rows.length && sendState === 'idle'"
        class="rounded-lg border border-slate-200 bg-slate-50 px-4 py-4"
      >
        <h2 class="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
          Send rejection emails
        </h2>
        <p v-if="result.sendMode === 'disabled'" class="text-sm text-slate-700">
          Sending is off. Set <span class="font-mono text-xs">NUXT_RESEND_TEST_TO</span> to send test emails,
          or <span class="font-mono text-xs">NUXT_LIVE_SENDING=true</span> to email candidates.
        </p>
        <template v-else>
          <label class="flex flex-wrap items-center gap-2 text-sm text-slate-700">
            Email column
            <select
              v-model="emailColumn"
              class="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm"
            >
              <option value="" disabled>
                Choose a column
              </option>
              <option v-for="col in rowColumns" :key="col" :value="col">
                {{ col }}
              </option>
            </select>
          </label>
          <p v-if="!emailColumn && emailColumns.length > 1" class="mt-2 text-sm text-amber-800">
            Several columns contain email addresses: {{ emailColumns.join(', ') }}. Choose the one with the candidates' addresses.
          </p>
          <p class="mt-2 text-sm text-slate-700">
            {{ recipientCount }} of {{ rows.length }} rows have a valid address.
            <strong v-if="result.sendMode === 'live'" class="text-red-700">These are real emails to candidates.</strong>
            <span v-else>Test mode: every email goes to your test address.</span>
            <span v-if="sheet?.truncated"> Only the first {{ rows.length }} rows were read. Split the file to email the rest.</span>
          </p>
          <p v-if="emailedCount" class="mt-2 text-sm text-amber-800">
            {{ emailedCount }} of these addresses may already have been emailed from this page. Only rows identical to ones already sent are skipped, so the same person can be emailed twice.
          </p>
          <p v-if="overlapCount" class="mt-2 text-sm text-amber-800">
            {{ overlapCount }} of these addresses {{ overlapCount === 1 ? 'is' : 'are' }} also in another file here. Sending both files can email the same person twice.
          </p>
          <p v-if="sendLimitMsg" role="alert" class="mt-2 text-sm text-amber-800">
            {{ sendLimitMsg }}
          </p>
          <button
            class="mt-3 rounded-md px-4 py-2 text-sm font-medium text-white transition disabled:cursor-not-allowed disabled:opacity-50"
            :class="result.sendMode === 'live' ? 'bg-red-600 hover:bg-red-700' : 'bg-slate-900 hover:bg-slate-700'"
            :disabled="recipientCount === 0"
            @click="startSending"
          >
            Confirm: send {{ recipientCount }} {{ result.sendMode === 'live' ? 'real' : 'test' }} email{{ recipientCount === 1 ? '' : 's' }}
          </button>
        </template>
      </section>

      <section v-if="agentActivity.length">
        <h2 class="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
          Agent activity
        </h2>
        <ol class="space-y-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs">
          <li
            v-for="entry in agentActivity"
            :key="entry.id"
            :class="{
              'text-slate-700': entry.kind === 'tool-call',
              'text-slate-500': entry.kind === 'tool-result',
              'text-indigo-700': entry.kind === 'log',
            }"
          >
            <span v-if="entry.kind === 'tool-call'">→ {{ entry.toolName }}({{ entry.text }})</span>
            <span v-else-if="entry.kind === 'tool-result'">  ← {{ entry.toolName }}: {{ entry.text }}</span>
            <span v-else>• {{ entry.text }}</span>
          </li>
        </ol>
      </section>

      <section
        v-if="sendState === 'queued'"
        class="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700"
      >
        Waiting for another file to finish sending.
        <button
          class="shrink-0 rounded border border-slate-300 bg-white px-2 py-0.5 text-xs font-medium transition hover:bg-slate-50"
          @click="stopSending"
        >
          Cancel
        </button>
      </section>

      <section v-else-if="sendState !== 'idle'">
        <div class="mb-2 flex items-center justify-between">
          <h2 class="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Sending rejections
          </h2>
          <span class="text-xs text-slate-500">
            <template v-if="sendState === 'running'">
              {{ sendCounts.sent }} / {{ sendTotal }} sent
              <button
                class="ml-2 rounded border border-red-300 px-2 py-0.5 font-medium text-red-700 transition hover:bg-red-50"
                @click="stopSending"
              >
                Stop
              </button>
            </template>
            <template v-else-if="sendTotal">
              {{ sendState === 'done' && !sendCounts.unprocessed ? 'Done' : 'Incomplete' }} — {{ sendCounts.sent }} sent,
              {{ sendCounts.failed }} failed,
              {{ sendCounts.skipped }} skipped<template v-if="sendCounts.unprocessed">, {{ sendCounts.unprocessed }} not processed</template>
            </template>
          </span>
        </div>
        <div
          v-if="planAborted?.aborted"
          class="mb-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
        >
          Run ended early<span v-if="planAborted.reason">: {{ planAborted.reason }}</span>
        </div>
        <div
          v-if="sendTestMode"
          class="mb-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800"
        >
          Test mode: every email is being routed to <span class="font-mono">NUXT_RESEND_TEST_TO</span> instead of the recipient in the file.
        </div>
        <div
          v-if="sendErrorMsg"
          class="mb-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
        >
          {{ sendErrorMsg }}
        </div>
        <p
          v-if="sendState !== 'running' && sendCounts.unprocessed && !sendTestMode"
          class="mb-2 text-xs text-slate-600"
        >
          To continue, remove this file and add it again. Candidates who were already emailed are skipped.
        </p>
        <ul class="max-h-96 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
          <li
            v-for="status in sendStatuses"
            :key="status.index"
            class="flex items-center justify-between gap-3 px-3 py-2 text-sm"
          >
            <div class="flex min-w-0 items-center gap-2">
              <span
                :class="{
                  'bg-slate-300': status.status === 'sending',
                  'bg-emerald-500': status.status === 'sent',
                  'bg-red-500': status.status === 'failed',
                  'bg-amber-400': status.status === 'skipped',
                }"
                class="h-2 w-2 shrink-0 rounded-full"
              />
              <span class="truncate font-mono text-xs text-slate-700">
                {{ status.recipient || `row ${status.index + 1}` }}
              </span>
              <span
                v-if="sendTestMode && status.target && status.target !== status.recipient"
                class="truncate font-mono text-xs text-slate-400"
              >
                → {{ status.target }}
              </span>
            </div>
            <div class="max-w-[60%] text-right text-xs">
              <span v-if="status.status === 'sending'" class="text-slate-500">{{ sendState === 'running' ? 'Sending…' : 'Outcome unknown' }}</span>
              <span v-else-if="status.status === 'sent'" class="text-emerald-700">Sent</span>
              <span v-else-if="status.status === 'failed'" class="text-red-700">
                Failed<template v-if="status.error">: {{ status.error }}</template>
              </span>
              <span v-else class="text-amber-700">Skipped<template v-if="status.reason">: {{ status.reason }}</template></span>
            </div>
          </li>
          <li
            v-if="sendState === 'running' && sendStatuses.length < sendTotal"
            class="px-3 py-2 text-xs italic text-slate-400"
          >
            Waiting for next row…
          </li>
        </ul>
      </section>

      <section v-if="rows.length">
        <h2 class="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
          Rows ({{ rows.length }})
        </h2>
        <div class="max-h-96 overflow-auto rounded-lg border border-slate-200">
          <table class="w-full text-left text-sm">
            <thead class="bg-slate-50 text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th
                  v-for="col in rowColumns"
                  :key="col"
                  class="px-3 py-2"
                >
                  {{ col }}
                </th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr v-for="(row, i) in rows" :key="i">
                <td
                  v-for="col in rowColumns"
                  :key="col"
                  class="px-3 py-2 align-top text-slate-800"
                >
                  {{ formatCell(row[col]) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>

    <div class="border-t border-slate-200 bg-slate-50 px-6 py-3 text-right">
      <button
        class="text-sm font-medium text-slate-600 transition hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
        :disabled="isSending"
        @click="emit('remove')"
      >
        Remove file
      </button>
    </div>
  </div>
</template>
