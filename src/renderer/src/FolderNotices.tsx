import { folderProblemText } from '@shared/library'
import type { LibraryState } from './useLibrary'

/**
 * Tells the user when folders couldn't be imported or read, instead of failing silently.
 * Unavailable folders keep their items in the library until they come back.
 */
export function FolderNotices({ lib }: { lib: LibraryState }) {
  const unavailable = lib.folders.filter((f) => f.problem)
  return (
    <>
      {lib.importFailures.length > 0 && (
        <div className="notice error" role="alert" data-testid="import-error">
          <div>
            <strong>{lib.importFailures.length === 1 ? 'A folder couldn’t be imported' : `${lib.importFailures.length} folders couldn’t be imported`}</strong>
            <ul>
              {lib.importFailures.map((f) => (
                <li key={f.path}>
                  <span className="path">{f.path}</span>: {folderProblemText(f.problem)}.
                </li>
              ))}
            </ul>
          </div>
          <button onClick={lib.dismissImportFailures} aria-label="Dismiss" data-testid="import-error-dismiss">✕</button>
        </div>
      )}
      {unavailable.length > 0 && (
        <div className="notice warn" role="status" data-testid="folder-problems">
          <div>
            <strong>{unavailable.length === 1 ? 'A folder isn’t available' : `${unavailable.length} folders aren’t available`}</strong>
            <ul>
              {unavailable.map((f) => (
                <li key={f.id} data-testid="folder-problem">
                  <span className="path">{f.path}</span>: {folderProblemText(f.problem!)}. Its {f.itemCount.toLocaleString()} items stay in your library.
                </li>
              ))}
            </ul>
          </div>
          <button onClick={() => window.mimo.library.rescan()} data-testid="folder-retry">Try again</button>
        </div>
      )}
    </>
  )
}
