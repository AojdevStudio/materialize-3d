import { version } from '../../package.json'
import { checkForUpdates, installUpdate, useUpdateStore } from './store'
import { installStatus } from './UpdateBanner'

export default function UpdateRow() {
  const { phase, currentVersion, available, error, failed, progress, waitingFor } = useUpdateStore()
  const installing = phase === 'installing'
  const check = phase === 'checking'
  const retry = phase === 'error'
  const install = available && (!retry || failed === 'install')
  const status = installing ? installStatus(progress, waitingFor)
    : check ? 'Checking for updates…'
    : retry ? error
    : available ? `Version ${available.version} is ready`
    : phase === 'upToDate' ? "You're up to date" : null

  return (
    <div className="settings-folder">
      <span className="setup-what">
        <span>Materialize 3D {currentVersion ?? version}</span>
        <span className="setup-detail" role="status">{status}</span>
      </span>
      <button type="button" className={install ? 'primary' : undefined} disabled={check || installing}
        onClick={() => void (install ? installUpdate() : checkForUpdates())}>
        {installing ? 'Updating…' : retry ? 'Try again' : install ? 'Update now' : 'Check for updates'}
      </button>
    </div>
  )
}
