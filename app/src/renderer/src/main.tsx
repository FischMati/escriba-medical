import { RendererGuard, RendererFailureTest } from './components/RendererGuard'
import { installNoteLifecycle } from './noteLifecycle'
import { installRendererErrors } from './rendererErrors'
import { installFocusNavigation } from './focusNavigation'
import { installScrollActivity } from './scrollActivity'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import './workspace.css'
import './sharing.css'
import './announcements.css'
import './setup.css'
import { App } from './App'
import { EscribaShell } from './escriba/Shell'
import { Prompt } from './windows/Prompt'
import { Widget } from './windows/Widget'
import { Dictation } from './windows/Dictation'
import { applyLanguage, useLanguage } from './i18n'

// The small prompt card, the recording widget and dictation's pill are the same page with #prompt, #widget and #dictation
const Which = location.hash === '#prompt' ? Prompt : location.hash === '#widget' ? Widget : location.hash === '#dictation' ? Dictation : App
document.documentElement.classList.toggle('main-window', Which === App)
document.documentElement.classList.toggle('dictation', Which === Dictation)
// Windows and Linux: the system's window buttons over the top right, no traffic lights (workspace.css)
if (window.yogurt.platform !== 'darwin') document.documentElement.dataset.chrome = 'overlay'
installRendererErrors()
if (Which === App) { installFocusNavigation(document); installScrollActivity(document); installNoteLifecycle() }
// everything re-renders in a newly picked language, in every window at once
function Page() { useLanguage(); return Which === App ? <EscribaShell><App /></EscribaShell> : <Which /> }
const render = () => createRoot(document.getElementById('root')!).render(<StrictMode><RendererGuard><RendererFailureTest><Page /></RendererFailureTest></RendererGuard></StrictMode>)
window.yogurt.settings.onLanguage(applyLanguage)
// the interface language first, so no window flashes English (or the wrong direction)
window.yogurt.settings.get().then((s) => applyLanguage(s.locale), () => {}).finally(render)
