/**
 * Enable Chromium renderer accessibility on startup so Windows UI Automation
 * (and assistive technologies) expose interactive controls inside the window.
 */
export function configureAccessibility(electronApp) {
  electronApp?.commandLine?.appendSwitch?.('force-renderer-accessibility');
}

export function enableAccessibility(electronApp, platform = process.platform) {
  if (platform !== 'win32' && platform !== 'darwin') return false;
  if (typeof electronApp?.setAccessibilitySupportEnabled !== 'function') return false;
  electronApp.setAccessibilitySupportEnabled(true);
  return true;
}
