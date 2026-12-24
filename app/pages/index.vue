<script setup lang="ts">
/** Keeps one batch inside the server's upload and run rate limits. */
const MAX_FILES = 10

const uploads = shallowRef<{ id: number, file: File }[]>([])
const recipientsById = reactive(new Map<number, string[]>())
/** Kept when a file is removed, so a later file with the same people still gets a warning. */
const emailedById = reactive(new Map<number, string[]>())
const notAdded = ref<string[]>([])
const dragOver = ref(false)
let nextId = 0

function addFiles(list: FileList | null | undefined) {
  const files = Array.from(list ?? [])
  const room = MAX_FILES - uploads.value.length
  uploads.value = [...uploads.value, ...files.slice(0, room).map(file => ({ id: ++nextId, file }))]
  notAdded.value = files.slice(room).map(file => file.name)
}

function removeFile(id: number) {
  uploads.value = uploads.value.filter(upload => upload.id !== id)
  recipientsById.delete(id)
  notAdded.value = []
}

/** For each file, the addresses selected in all the others. */
const otherRecipients = computed(() => new Map(uploads.value.map(({ id }) => [
  id,
  new Set(Array.from(recipientsById).flatMap(([otherId, emails]) => (otherId === id ? [] : emails))),
])))

const emailedRecipients = computed(() => new Set(Array.from(emailedById.values()).flat()))

function onPick(e: Event) {
  const input = e.target as HTMLInputElement
  addFiles(input.files)
  // Otherwise picking the same file again would not fire a change event.
  input.value = ''
}

function onDrop(e: DragEvent) {
  dragOver.value = false
  addFiles(e.dataTransfer?.files)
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
          Drop one or more .txt, .csv, or .xlsx files. The agent extracts a structured summary of each.
        </p>
      </header>

      <label
        :class="[
          'group relative flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed bg-white px-6 text-center transition',
          uploads.length ? 'py-6' : 'min-h-[260px] py-12',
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
          Drop files here, or <span class="text-slate-900 underline">click to choose</span>
        </p>
        <p class="mt-1 text-xs text-slate-400">
          Accepts .txt, .csv, .xlsx · max 10 MB each · up to {{ MAX_FILES }} files
        </p>
        <input
          type="file"
          multiple
          accept=".txt,.csv,.tsv,.xlsx,.xls"
          class="hidden"
          @change="onPick"
        >
      </label>

      <p v-if="notAdded.length" role="alert" class="mt-3 text-sm text-amber-800">
        Only {{ MAX_FILES }} files fit at a time. Not added: {{ notAdded.join(', ') }}. Remove a file to make room.
      </p>

      <div v-if="uploads.length" class="mt-6 space-y-6">
        <FileCard
          v-for="{ id, file } in uploads"
          :key="id"
          :file="file"
          :other-recipients="otherRecipients.get(id)!"
          :emailed-recipients="emailedRecipients"
          @remove="removeFile(id)"
          @recipients="recipientsById.set(id, $event)"
          @emailed="emailedById.set(id, $event)"
        />
      </div>
    </div>
  </div>
</template>
