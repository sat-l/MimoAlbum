import { faceUrl } from '@shared/ipc'
import type { LibraryState } from './useLibrary'
import type { View } from './App'
import { useAiStatus } from './useAiStatus'

const photos = (n: number) => `${n.toLocaleString()} photo${n === 1 ? '' : 's'}`

/** Everyone found in the photos, most photos first. A person opens their photos. */
export function PeopleView({ lib, onNavigate }: { lib: LibraryState; onNavigate: (v: View) => void }) {
  const [ai] = useAiStatus()
  const { people } = lib
  const index = ai?.faceStatus?.index
  const looking = !!index && index.done < index.total

  return (
    <section className="library people">
      <header className="library-header">
        <h1 data-testid="view-title">People</h1>
        <span className="muted" data-testid="people-count" data-total={people.length}>
          {people.length ? `${people.length.toLocaleString()} ${people.length === 1 ? 'person' : 'people'}` : ''}
        </span>
      </header>
      {looking && (
        <p className="muted search-note" data-testid="people-looking">
          Still looking for faces ({index.done.toLocaleString()} of {index.total.toLocaleString()} photos). More people will appear.
        </p>
      )}
      {people.length === 0 ? (
        <div className="empty" data-testid="people-empty">
          <p>
            {!ai?.enabled ? 'Turn on AI in Settings to find the people in your photos.'
              : !ai.faces ? 'Turn on face recognition in Settings to find the people in your photos.'
              : looking || !index ? 'Looking for faces… People appear here as they are found.'
              : 'No people found yet. People appear once they are in two or more photos.'}
          </p>
          {(!ai?.enabled || !ai.faces) && <button onClick={() => onNavigate({ type: 'settings' })} data-testid="people-settings">Open Settings</button>}
        </div>
      ) : (
        <div className="people-grid" data-testid="people-grid">
          {people.map((p) => (
            <button key={p.id} className="person-card" onClick={() => onNavigate({ type: 'person', id: p.id })} data-testid="person-card" data-id={p.id} data-photos={p.photos}>
              <img src={faceUrl(p.faceId)} alt="" draggable={false} />
              <span className="person-name">{p.name ?? 'Unnamed'}</span>
              <span className="muted">{photos(p.photos)}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
