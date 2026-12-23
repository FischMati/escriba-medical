/**
 * Yogurt's cases about something Medical does its own way, by file. They are skipped and stay as Yogurt wrote them;
 * how Medical does it is checked in the file named next to them.
 */
export const replaced: Record<string, { cases: string[]; by: string }> = {
  'builderConfig.test.ts': { by: 'brandingAndPackaging.test.ts', cases: [
    'declares the companion Bonjour service alongside its Local Network explanation',
    'Windows and Linux builds have fixed file names, like the Mac one',
    "only Windows and Linux carry the colour tray icons (the Mac's package keeps its own files)",
    "sherpa-onnx's addon and libraries (telling speakers apart) are kept outside app.asar on every system, each with only its own build",
  ] },
  'cornerMenu.test.ts': { by: 'cornerMenu.test.ts', cases: ['uses the approved seven rows and appends the downloaded version nearest the corner button'] },
  'onboardingMeter.test.ts': { by: 'screens.test.ts', cases: ['holds a single meter frame on the welcome illustration and uses the live meter on the recorder'] },
  'recordingPill.test.ts': { by: 'screens.test.ts', cases: ['keeps the same mark, meter and timer mounted (expanded false)', 'keeps the same mark, meter and timer mounted (expanded true)'] },
  'transcription.test.ts': { by: 'transcription.test.ts', cases: ['a resumed recording spells new words from the current invite without rewriting retained transcript'] },
  'transcriptionParakeet.test.ts': { by: 'medicalSpeech.test.ts', cases: ['passes a fixed saved language to every chunk, including explicit Auto (null)'] },
}
