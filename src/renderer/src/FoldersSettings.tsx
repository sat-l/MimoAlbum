import { folderProblemText } from '@shared/library'
import type { LibraryState } from './useLibrary'

export function FoldersSettings({ lib }: { lib: LibraryState }) {
  return (
    <>
      <h2>Library folders</h2>
      <p className="hint">MimoAlbum watches these folders. Removing a folder only removes it from the library, never from your disk.</p>
      <ul className="folders" data-testid="folder-list">
        {lib.folders.map((f) => (
          <li key={f.id} data-testid="folder-item">
            <span className="path" title={f.path}>
              {f.path}
              {f.problem && <span className="folder-warn" data-testid="folder-warning"> ⚠ {folderProblemText(f.problem)}</span>}
            </span>
            <span className="muted">{f.itemCount.toLocaleString()}</span>
            <button onClick={() => lib.removeFolder(f.id)} aria-label={`Remove ${f.path}`} data-testid="folder-remove">
              Remove
            </button>
          </li>
        ))}
        {lib.folders.length === 0 && <li className="muted">No folders yet.</li>}
      </ul>
      <button onClick={lib.addFolder} data-testid="settings-add-folder">Add folder…</button>
    </>
  )
}
