// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  devtools: { enabled: true }, 
  modules: [
    '@nuxtjs/tailwindcss'
  ],
  vite: {
    optimizeDeps: {
      include: ['valibot']
    }
  },
  nitro: {
    storage: {
      // Which candidates were already emailed. Must survive restarts and deploys.
      deliveries: { driver: 'fs-lite', base: './.data/deliveries' }
    }
  },
  runtimeConfig: {
    authUser: 'admin',
    authPassword: '',
    trustProxy: false,
    liveSending: false,
    openaiApiKey: '',
    resendApiKey: '',
    resendFromEmail: '',
    resendTestTo: ''
  }
})
