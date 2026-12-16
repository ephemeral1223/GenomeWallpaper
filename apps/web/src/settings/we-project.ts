import { defaultSettings as defaults, SETTINGS_LIMITS as limits, TARGET_FPS_OPTIONS } from './settings.ts';

/** Editor metadata derives defaults/ranges from the same settings as the app. */
export function buildWeProject() {
  const combo = (text: string, value: string | number, choices: Array<[string, string | number]>) => ({ type: 'combo', text, value, options: choices.map(([label, value]) => ({ label, value })) });
  const slider = (text: string, value: number, min: number, max: number, precision = 0) => ({ type: 'slider', text, value, min, max, precision });
  const boolean = (text: string, value: boolean) => ({ type: 'bool', text, value });
  const properties = {
    locale: combo('Language', defaults.locale, [['English', 'en'], ['简体中文', 'zh-CN']]),
    autotravel: boolean('Automatic travel', defaults.autoTravel),
    travelspeed: slider('Travel speed (bp/s)', defaults.travelBpPerSecond, limits.travelMin, limits.travelMax, 1),
    rotationspeed: slider('Rotation speed (degrees/s)', defaults.rotationDegPerSecond, limits.rotationMin, limits.rotationMax, 1),
    detailsizing: combo('Detail sizing', defaults.detailSizing, [['Automatic', 'auto'], ['Fixed', 'fixed']]),
    detailbp: slider('Detail bases (fixed sizing only)', defaults.detailWindowBp, limits.detailMin, limits.detailMax),
    contextbp: slider('Context bases', defaults.contextWindowBp, limits.contextMin, limits.contextMax),
    targetfps: combo('Maximum FPS (also limited by WE Performance settings)', String(defaults.targetFps), TARGET_FPS_OPTIONS.map(fps => [String(fps), String(fps)])),
    quality: combo('Quality', defaults.quality, [['Low', 'low'], ['Medium', 'medium'], ['High', 'high']]),
    primarycolor: { type: 'color', text: 'Primary color', value: [1, 3, 5].map(index => parseInt(defaults.primaryColor.slice(index, index + 2), 16) / 255).join(' ') },
    labeldensity: combo('Label density', defaults.labelDensity, [['Low', 'low'], ['Standard', 'standard'], ['High', 'high']]),
    showgenes: boolean('Show genes', defaults.showGenes),
    showresistance: boolean('Show resistance annotations', defaults.showResistanceAnnotations),
    showrestriction: boolean('Show restriction sites', defaults.showRestrictionSites),
    uiscale: slider('UI scale', defaults.uiScale, limits.uiScaleMin, limits.uiScaleMax, 2),
  };
  return {
    title: 'GenomeWallpaper', description: 'Sequence-linked DNA schematic with offline pBR322. Import local GenBank / FASTA in the dashboard; no companion required. WE file-picker validation pending.',
    type: 'web', file: 'index.html', preview: 'preview.png', version: 0,
    general: { properties: Object.fromEntries(Object.entries(properties).map(([key, property], index) => [key, { ...property, order: index + 1 }])) },
  };
}
