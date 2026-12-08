import { _electron as electron, type ElectronApplication } from '@playwright/test'
import { resolve } from 'node:path'

export function launchApp(userData: string, env: Record<string, string> = {}): Promise<ElectronApplication> {
  return electron.launch({
    // Launch the app folder (like the installed app), so package.json supplies the name and version.
    args: [resolve('.'), ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, MIMO_USER_DATA_DIR: userData, MIMO_DISABLE_UPDATES: '1', MIMO_TEST_GPU: '0', NODE_OPTIONS: '', ...env }
  })
}

/** Makes the next "Import folder…" pick these folders instead of opening the system dialog. */
export async function stubFolderPicker(app: ElectronApplication, folders: string[]) {
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: paths })) as typeof dialog.showOpenDialog
  }, folders)
}
