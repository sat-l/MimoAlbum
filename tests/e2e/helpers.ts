import { _electron as electron, type ElectronApplication } from '@playwright/test'
import { resolve } from 'node:path'

export function launchApp(userData: string, env: Record<string, string> = {}): Promise<ElectronApplication> {
  return electron.launch({
    args: [resolve('out/main/index.js'), ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, MIMO_USER_DATA_DIR: userData, MIMO_DISABLE_UPDATES: '1', NODE_OPTIONS: '', ...env }
  })
}

/** Makes the next "Import folder…" pick these folders instead of opening the system dialog. */
export async function stubFolderPicker(app: ElectronApplication, folders: string[]) {
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: paths })) as typeof dialog.showOpenDialog
  }, folders)
}
