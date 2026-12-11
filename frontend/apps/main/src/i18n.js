import { createI18n } from 'vue-i18n'
import { setHTTPErrorTranslator } from '@shared-ui/utils/http.js'

let i18n = null

export function initI18n(config) {
  i18n = createI18n(config)
  setHTTPErrorTranslator(i18n.global.t)
  return i18n
}

export function getI18n() {
  return i18n
}
