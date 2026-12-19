import { createApp } from 'vue'
import App from './App.vue'
import router from './router'
import { t, tl, tf, setLocale, locale } from './i18n'
import './style.css'
import './styles/crm-theme.css'
import './services/themePrefs'

const app = createApp(App)

app.use(router)
app.config.globalProperties.$t = t
app.config.globalProperties.$tl = tl
app.config.globalProperties.$tf = tf
app.config.globalProperties.$setLocale = setLocale
app.config.globalProperties.$locale = locale

app.mount('#app')
