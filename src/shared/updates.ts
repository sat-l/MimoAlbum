import type { UpdateChannel } from './settings'

/** True for versions like 0.1.0-beta.2 (a semver pre-release), false for 0.1.0. */
export function isPrerelease(version: string): boolean {
  return version.split('+')[0].includes('-')
}

/**
 * Whether the updater may offer pre-releases (betas).
 * - Beta builds always may: otherwise they look only for a stable release, and before the first one
 *   exists they never find an update. A newer stable release is still offered to them.
 * - Stable builds get betas only when the user picks the Beta channel.
 */
export function allowPrerelease(appVersion: string, channel: UpdateChannel): boolean {
  return channel === 'beta' || isPrerelease(appVersion)
}
