import { useEffect, useState } from 'react'
import type { MobilePairing, PairedDevice } from '../../sidecar/src/protocol'
import { onSidecarEvent, sidecar } from './api'

const DEVICE_POLL_MS = 10_000

const pairedDay = (ms: number) => new Date(ms).toLocaleDateString('en-US', { dateStyle: 'long' })

export function formatCountdown(expiresMs: number, now: number): { text: string; expired: boolean } {
  const leftSec = Math.max(0, Math.ceil((expiresMs - now) / 1000))
  if (leftSec === 0) return { text: 'Code expired', expired: true }
  const min = Math.floor(leftSec / 60)
  const sec = leftSec % 60
  if (min > 0 && sec > 0) return { text: `Expires in ${min} min ${sec} s`, expired: false }
  if (min > 0) return { text: `Expires in ${min} min`, expired: false }
  return { text: `Expires in ${sec} s`, expired: false }
}

/** Settings' phone and tablet section: a pairing QR with a live countdown, and paired devices with Forget. */
export default function Phones({ onError }: { onError: (message: string) => void }) {
  const [pairing, setPairing] = useState<MobilePairing | null>(null)
  const [devices, setDevices] = useState<PairedDevice[] | null>(null)
  /** The device that redeemed the code on screen, which is spent now. */
  const [paired, setPaired] = useState<PairedDevice | null>(null)
  const [now, setNow] = useState(() => Date.now())

  // A new code, and the devices again, since one may have paired with the last code.
  const refresh = (current = () => true) => {
    setPairing(null)
    setPaired(null)
    const failed = (err: unknown) => current() && onError(String(err))
    void sidecar('mobile.pair', {}).then((value) => current() && (setNow(Date.now()), setPairing(value)), failed)
    void sidecar('mobile.devices', {}).then((value) => current() && setDevices(value), failed)
  }

  useEffect(() => {
    let current = true
    refresh(() => current)
    const poll = window.setInterval(() => {
      void sidecar('mobile.devices', {}).then(
        (value) => current && setDevices(value),
        // Without an answer nobody knows whether a phone is still connected, so none is shown as connected.
        () => current && setDevices((known) => known && known.map(({ connected: _, ...device }) => device)),
      )
    }, DEVICE_POLL_MS)
    return () => {
      current = false
      window.clearInterval(poll)
    }
  }, [])

  // Live 1-second countdown while a pairing code is shown.
  const counting = paired === null && pairing?.kind === 'ready'
  useEffect(() => {
    if (!counting) return
    setNow(Date.now())
    const tick = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(tick)
  }, [counting, pairing?.kind === 'ready' ? pairing.expiresMs : null])

  // A phone that scans the code shows here at once, and its spent code goes away.
  useEffect(
    () =>
      onSidecarEvent((event) => {
        if (event.type !== 'paired') return
        setDevices(event.devices)
        setPaired(event.device)
      }).stop,
    [],
  )

  const forget = (device: string) => void sidecar('mobile.forget', { device }).then(setDevices, (err: unknown) => onError(String(err)))

  const countdown = pairing?.kind === 'ready' ? formatCountdown(pairing.expiresMs, now) : null

  return (
    <>
      <section aria-label="Pair a device">
        <h2>Pair a device</h2>
        <div className="settings-box settings-pair-box">
          {paired !== null && devices?.some((device) => device.id === paired.id) === true && (
            <div className="settings-pair-state">
              <p className="settings-muted">{paired.name} is paired. Show a new code to pair another device.</p>
              <button type="button" className="settings-btn" onClick={() => refresh()}>
                New code
              </button>
            </div>
          )}
          {paired === null && pairing === null && <p className="settings-muted">Checking…</p>}
          {paired === null && pairing?.kind === 'ready' && countdown !== null && (
            <div className="settings-pair-ready">
              <div className="settings-qr">
                <img alt="Pairing code" src={`data:image/svg+xml,${encodeURIComponent(pairing.svg)}`} />
              </div>
              <div className="settings-pair-copy">
                <b className="settings-pair-title">Scan to pair</b>
                <p className="settings-pair-desc">Open Materialize 3D on your iPhone or iPad and scan this code. It works once.</p>
                <p className="settings-pair-expiry" data-expired={countdown.expired} data-testid="pair-countdown">
                  {countdown.text}
                </p>
                <button type="button" className="settings-btn" onClick={() => refresh()}>
                  New code
                </button>
              </div>
            </div>
          )}
          {pairing?.kind === 'setup' && (
            <div className="settings-pair-state">
              <p className="settings-muted">{pairing.reason ?? 'Let Tailscale reach this app once.'} Run this in Terminal, then check again.</p>
              <div className="settings-cmd">
                <code>{pairing.command}</code>
              </div>
              <button type="button" className="settings-btn" onClick={() => refresh()}>
                Check again
              </button>
            </div>
          )}
          {pairing?.kind === 'off' && (
            <div className="settings-pair-state">
              <p className="settings-muted">{pairing.detail}</p>
              <button type="button" className="settings-btn" onClick={() => refresh()}>
                Check again
              </button>
            </div>
          )}
        </div>
      </section>

      <section aria-label="Paired devices">
        <h2>Paired devices</h2>
        {devices?.length === 0 ? (
          <div className="settings-box settings-empty-box">
            <p className="settings-muted">No phone or tablet is paired.</p>
          </div>
        ) : (
          <div className="settings-box">
            {devices === null && (
              <div className="settings-row">
                <span className="settings-muted">Checking…</span>
              </div>
            )}
            {devices?.map((device) => (
              <div key={device.id} className="settings-row settings-device-row" data-testid="settings-device">
                <svg
                  className="settings-device-icon"
                  width="26"
                  height="26"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M8 2h8q2 0 2 2v16q0 2-2 2H8q-2 0-2-2V4q0-2 2-2M11 19h2" />
                </svg>
                <div className="settings-row-copy">
                  <b>{device.name}</b>
                  <span className="settings-row-sub">Paired {pairedDay(device.pairedMs)}</span>
                </div>
                <div className="settings-row-end">
                  {device.connected === true && (
                    <span className="settings-connected" data-testid="device-connected">
                      <i aria-hidden="true" />
                      Connected
                    </span>
                  )}
                  <button type="button" className="settings-btn" data-tone="danger" onClick={() => forget(device.id)}>
                    Forget
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        <p className="settings-footnote">A device you forget loses access right away. You can pair it again with a new code.</p>
      </section>
    </>
  )
}
