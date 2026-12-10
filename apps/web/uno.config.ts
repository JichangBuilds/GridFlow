import { defineConfig, presetUno, presetIcons } from 'unocss'

export default defineConfig({
  presets: [presetUno(), presetIcons()],
  theme: {
    colors: {
      brand: {
        50: '#eef4ff',
        100: '#dce7ff',
        200: '#c0d5ff',
        500: '#2563eb',
        600: '#1d4ed8',
        700: '#1e40af'
      }
    }
  }
})
