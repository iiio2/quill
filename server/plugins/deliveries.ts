import fsLiteDriver from 'unstorage/drivers/fs-lite'

/**
 * Mounts the record of which candidates were already emailed. It must survive restarts and
 * deploys. Done here, not in nuxt.config.ts, so the folder can be set when the server starts.
 */
export default defineNitroPlugin(() => {
  const base = resolveDeliveriesDir(useRuntimeConfig(), { isDev: import.meta.dev })
  useStorage().mount('deliveries', fsLiteDriver({ base }))
})
