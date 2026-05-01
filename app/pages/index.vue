<script setup lang="ts">
import * as v from 'valibot'

const KindSchema = v.picklist(['txt', 'csv', 'xlsx'])

const ParseMetaSchema = v.object({
  bytes: v.number(),
  rowCount: v.optional(v.number()),
  sheetCount: v.optional(v.number()),
  truncated: v.boolean(),
})

const StructuredSchema = v.object({
  summary: v.string(),
  documentType: v.string(),
  fields: v.record(v.string(), v.unknown()),
  rows: v.optional(v.array(v.record(v.string(), v.unknown()))),
  tags: v.optional(v.array(v.string())),
})

const ExtractResultSchema = v.object({
  filename: v.string(),
  kind: KindSchema,
  parseMeta: ParseMetaSchema,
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

const SendStartSchema = v.object({
  total: v.number(),
  testMode: v.boolean(),
})

const ACCEPTED = ['txt', 'csv', 'tsv', 'xlsx', 'xls']

const state = ref<'idle' | 'loading' | 'result' | 'error'>('idle')
const result = ref<ExtractResult | null>(null)
const errorMsg = ref('')
const dragOver = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)
const loadingFilename = ref('')
const justCopied = ref(false)

const sendState = ref<'idle' | 'running' | 'done' | 'error'>('idle')
const sendStatuses = ref<SendStatus[]>([])
const sendTotal = ref(0)
const sendTestMode = ref(false)
const sendErrorMsg = ref('')

function reset() {
  state.value = 'idle'
  result.value = null
  errorMsg.value = ''
  loadingFilename.value = ''
  sendState.value = 'idle'
  sendStatuses.value = []
  sendTotal.value = 0
  sendTestMode.value = false
  sendErrorMsg.value = ''
  if (fileInput.value) fileInput.value.value = ''
}

function getExt(name: string) {
  return name.toLowerCase().split('.').pop() ?? ''
}

async function upload(file: File) {
  const ext = getExt(file.name)
  if (!ACCEPTED.includes(ext)) {
    state.value = 'error'
    errorMsg.value = `Unsupported file type: .${ext}. Use .txt, .csv, or .xlsx.`
    return
  }

  loadingFilename.value = file.name
  state.value = 'loading'
  errorMsg.value = ''

  const body = new FormData()
  body.append('file', file)

  try {
    const raw = await $fetch('/api/upload', { method: 'POST', body })
    result.value = v.parse(ExtractResultSchema, raw)
    state.value = 'result'
    if (result.value.structured.rows?.length) {
      void startSending(result.value.structured.rows)
    }
  }
  catch (e: unknown) {
    const err = e as { statusMessage?: string, data?: { statusMessage?: string }, message?: string }
    errorMsg.value = err.statusMessage || err.data?.statusMessage || err.message || 'Upload failed.'
    state.value = 'error'
  }
}

async function startSending(rows: Record<string, unknown>[]) {
  sendState.value = 'running'
  sendStatuses.value = []
  sendTotal.value = 0
  sendTestMode.value = false
  sendErrorMsg.value = ''

  try {
    const response = await fetch('/api/send-rejections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ rows }),
    })

    if (!response.ok || !response.body) {
      sendState.value = 'error'
      sendErrorMsg.value = `Failed to start sending (HTTP ${response.status})`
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

    if (sendState.value === 'running') sendState.value = 'done'
  }
  catch (e: unknown) {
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

  if (event === 'start') {
    const start = v.parse(SendStartSchema, parsed)
    sendTotal.value = start.total
    sendTestMode.value = start.testMode
  }
  else if (event === 'row') {
    const status = v.parse(SendStatusSchema, parsed)
    const existing = sendStatuses.value.findIndex(s => s.index === status.index)
    if (existing >= 0) sendStatuses.value[existing] = status
    else sendStatuses.value.push(status)
  }
  else if (event === 'done') {
    sendState.value = 'done'
  }
  else if (event === 'error') {
    sendState.value = 'error'
    const err = parsed as { error?: string }
    sendErrorMsg.value = err.error || 'Send stream errored'
  }
}

function onPick(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (file) upload(file)
}

function onDrop(e: DragEvent) {
  dragOver.value = false
  const file = e.dataTransfer?.files?.[0]
  if (file) upload(file)
}

async function copyJson() {
  if (!result.value) return
  await navigator.clipboard.writeText(JSON.stringify(result.value.structured, null, 2))
  justCopied.value = true
  setTimeout(() => { justCopied.value = false }, 1500)
}

const rowColumns = computed(() => {
  const rows = result.value?.structured.rows
  if (!rows || rows.length === 0) return []
  const keys = new Set<string>()
  for (const row of rows) {
    for (const k of Object.keys(row)) keys.add(k)
  }
  return Array.from(keys)
})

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
  <div class="min-h-screen bg-slate-50 px-4 py-12">
    <div class="mx-auto max-w-3xl">
      <header class="mb-8 text-center">
        <h1 class="text-3xl font-semibold text-slate-900">
          Quill
        </h1>
        <p class="mt-1 text-sm text-slate-500">
          Drop a .txt, .csv, or .xlsx file. The agent extracts a structured summary.
        </p>
      </header>

      <label
        v-if="state === 'idle'"
        :class="[
          'group relative flex min-h-[260px] cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed bg-white px-6 py-12 text-center transition',
          dragOver ? 'border-slate-900 bg-slate-100' : 'border-slate-300 hover:border-slate-400',
        ]"
        @dragenter.prevent="dragOver = true"
        @dragover.prevent="dragOver = true"
        @dragleave.prevent="dragOver = false"
        @drop.prevent="onDrop"
      >
        <svg class="mb-3 h-10 w-10 text-slate-400" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M12 16.5V9m0 0L8.25 12.75M12 9l3.75 3.75M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5" />
        </svg>
        <p class="text-base font-medium text-slate-700">
          Drop a file here, or <span class="text-slate-900 underline">click to choose</span>
        </p>
        <p class="mt-1 text-xs text-slate-400">
          Accepts .txt, .csv, .xlsx · max 10 MB
        </p>
        <input
          ref="fileInput"
          type="file"
          accept=".txt,.csv,.tsv,.xlsx,.xls"
          class="hidden"
          @change="onPick"
        >
      </label>

      <div
        v-else-if="state === 'loading'"
        class="flex min-h-[260px] flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-300 bg-white px-6 py-12 text-center"
      >
        <svg class="mb-3 h-8 w-8 animate-spin text-slate-500" fill="none" viewBox="0 0 24 24">
          <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" />
          <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 0 1 8-8v4a4 4 0 0 0-4 4H4z" />
        </svg>
        <p class="text-sm font-medium text-slate-700">
          Extracting from <span class="font-mono">{{ loadingFilename }}</span>…
        </p>
        <p class="mt-1 text-xs text-slate-400">
          The agent is reading and structuring your file.
        </p>
      </div>

      <div
        v-else-if="state === 'error'"
        class="rounded-2xl border-2 border-red-200 bg-red-50 px-6 py-8 text-center"
      >
        <p class="text-sm font-medium text-red-800">
          {{ errorMsg }}
        </p>
        <button
          class="mt-4 rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-red-700"
          @click="reset"
        >
          Try again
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

          <section v-if="sendState !== 'idle'">
            <div class="mb-2 flex items-center justify-between">
              <h2 class="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Sending rejections
              </h2>
              <span class="text-xs text-slate-500">
                <template v-if="sendState === 'running'">
                  {{ sendStatuses.filter(s => s.status === 'sent').length }} / {{ sendTotal }} sent
                </template>
                <template v-else-if="sendState === 'done'">
                  Done — {{ sendStatuses.filter(s => s.status === 'sent').length }} sent,
                  {{ sendStatuses.filter(s => s.status === 'failed').length }} failed,
                  {{ sendStatuses.filter(s => s.status === 'skipped').length }} skipped
                </template>
              </span>
            </div>
            <div
              v-if="sendTestMode"
              class="mb-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800"
            >
              Test mode: every email is being routed to <span class="font-mono">RESEND_TEST_TO</span> instead of the recipient in the file.
            </div>
            <div
              v-if="sendErrorMsg"
              class="mb-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
            >
              {{ sendErrorMsg }}
            </div>
            <ul class="divide-y divide-slate-100 rounded-lg border border-slate-200">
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
                <div class="shrink-0 text-xs">
                  <span v-if="status.status === 'sending'" class="text-slate-500">Sending…</span>
                  <span v-else-if="status.status === 'sent'" class="text-emerald-700">Sent</span>
                  <span v-else-if="status.status === 'failed'" class="text-red-700" :title="status.error">
                    Failed
                  </span>
                  <span v-else class="text-amber-700" :title="status.reason">Skipped</span>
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

          <section v-if="result.structured.rows?.length">
            <h2 class="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
              Rows ({{ result.structured.rows.length }})
            </h2>
            <div class="overflow-x-auto rounded-lg border border-slate-200">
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
                  <tr v-for="(row, i) in result.structured.rows" :key="i">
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
            class="text-sm font-medium text-slate-600 transition hover:text-slate-900"
            @click="reset"
          >
            ← Try another file
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
