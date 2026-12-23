/** Textos específicos de la edición con bóveda. */
const ES_OVERRIDES: Record<string, string> = {
  'Your meetings': 'Tus sesiones',
  'Your notes will show up here': 'Grabá tu primera sesión',
  'Your summary appears after you stop recording.': 'La transcripción y tus notas se guardan en la bóveda.',
  'Add attendees': 'Agregar personas',
  'Add to folder': 'Agregar a carpeta',
  'Ask Yogurt': 'Preguntar',
  'Ask about your meetings': 'Preguntá sobre tus sesiones',
  'You can add notes here to guide the summary.': 'Escribí tus notas para orientar el resumen.',
  "Let everyone know you're recording.": 'Avisá que estás grabando.',
  'Recording & notes': 'Grabación y notas',
  "When off, new meetings' audio is deleted once the summary is saved.":
    'Si lo apagás, el audio de las sesiones nuevas se borra al guardar el resumen. Si generás los resúmenes manualmente, se borra al terminar la transcripción.',
  'Like Yogurt? Sharing it or starring it on GitHub helps us keep building it.': 'Compartí el enlace a Escriba Medical o consultá su código en GitHub.',
  'What Yogurt can use': 'Permisos',
  'Star us on GitHub': 'Código en GitHub',
  'Saved on this Mac': 'En esta Mac',
  'Saved on this computer': 'En este equipo',
  "Your summary is waiting for Yogurt's AI to download.": 'Descargando el modelo de resúmenes…',
  "Your question is waiting for Yogurt's AI to download.": 'Descargando el modelo local…',
  'Waiting for Yogurt AI to download': 'Descargando el modelo local…',
  'Downloading AI': 'Descargando modelo local',
  'Downloading AI · {percent}': 'Descargando modelo local · {percent}',
  'AI download stopped': 'Descarga del modelo detenida',
  'Upgrading AI': 'Actualizando modelo local',
  'Upgrading AI · {percent}': 'Actualizando modelo local · {percent}',
  'AI upgrade paused': 'Actualización del modelo en pausa',
  'AI upgrade skipped': 'Actualización del modelo omitida',
  'Getting ready to answer. Yogurt is still setting up.': 'Preparando el modelo local…',
  'You can record meetings. AI summaries and Ask work when this finishes.':
    'Ya podés grabar. Los resúmenes y Preguntar estarán disponibles al terminar la descarga.',
  'Pick the language of your meetings for the most accurate transcript. Auto is for meetings that mix languages.':
    'Elegí el idioma principal de tus sesiones. Si aparece otro, se reconoce a los pocos segundos. Automático sirve cuando no sabés cuál se va a hablar.',
  'Yogurt listens for the language being spoken. Pick it for meetings that are not in English.':
    'Elegí el idioma principal de tus sesiones. Si aparece otro, se reconoce a los pocos segundos.',
}

export function escribaOverride(lang: string, key: string): string | undefined {
  if (lang === 'es') return ES_OVERRIDES[key]
  return undefined
}

export function brandText(text: string): string {
  // some languages add an ending to the name: Finnish «Yogurtin», Hungarian «Yogurtot»
  return text.replace(/\bYogurt/g, 'Escriba Medical')
}
