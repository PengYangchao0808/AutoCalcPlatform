// Installed-client evidence probe. This is intentionally NOT_VERIFIED when the
// official SlotCore cannot be loaded independently; no mock is promoted to a
// real GUI or SlotRegistry result.
// ELECTRON_RUN_AS_NODE=1 <DSH executable> test/installed-client.mjs <app.asar>
import fs from 'node:fs';
import path from 'node:path';

const asar = process.argv[2];
const result = {
  status: 'NOT_VERIFIED',
  scope: 'installed DSH client SlotRegistry/LayoutController; not GUI rendering',
  asar: asar || null,
  staticEvidence: {},
  reason: null
};
if (!asar || !fs.existsSync(asar)) {
  result.reason = 'pass an existing installed DSH app.asar path';
} else {
  const packages = path.join(asar, 'dsh', 'node_modules');
  const slotCore = path.join(packages, '@deepseek-ai', 'dsh-client-ui-slots', 'lib', 'index.js');
  const layout = path.join(packages, '@deepseek-ai', 'dsh-client-ui-layout', 'lib', 'client.js');
  const renderer = path.join(packages, '@deepseek-ai', 'dsh-client-ui-renderer', 'lib', 'client.js');
  const layoutSource = fs.readFileSync(layout, 'utf8');
  const rendererSource = fs.readFileSync(renderer, 'utf8');
  result.staticEvidence = {
    officialSelectPanelGuard: layoutSource.includes('layout.selectPanel: main panel') && layoutSource.includes('hasMainPanel(panelId)'),
    officialIndependentInjectEffects: rendererSource.includes('slots.inject(${JSON.stringify(key)})') && rendererSource.includes('declarationEpoch(key)')
  };
  result.reason = fs.existsSync(slotCore)
    ? 'the installed classes are present, but this independent probe does not replace the full official client composition; run the real GUI acceptance'
    : 'the installed ASAR exposes layout/renderer but not an independently importable SlotCore; use the full official client composition for runtime acceptance';
}
console.log(JSON.stringify(result, null, 2));
process.exitCode = 2;
