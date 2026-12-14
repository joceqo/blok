/**
 * Blok's own sync panel: the traffic, and the controls to disturb it.
 *
 * The panel from `react-websocket` reports whether a socket is connected and
 * little else — its other columns describe that library's own concepts. This
 * one shows Blok's seven states by name, the messages going both ways, and
 * buttons for the faults worth trying by hand.
 *
 * Development only.
 */
import { useEffect, useReducer, useState } from 'react';

import { syncTap, type TappedMessage } from './sync-socket-tap';

type SyncState = 'connecting' | 'connected' | 'pending' | 'offline' | 'unconfirmed' | 'denied' | 'error';

/** Each state gets its own colour: `denied` and `error` must not look alike. */
const COLOURS: Record<SyncState, string> = {
  connected: '#34d399',
  unconfirmed: '#a3e635',
  pending: '#fbbf24',
  connecting: '#60a5fa',
  offline: '#f59e0b',
  denied: '#f472b6',
  error: '#f87171',
};

interface Chaos {
  drop(code?: number, reason?: string): void;
  stall(): void;
  configure(faults: Record<string, unknown>): void;
}

export interface SyncPanelProps {
  state: () => SyncState;
  message: () => string;
  queued: () => number;
}

const face: React.CSSProperties = {
  font: '11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace',
  color: '#e5e7eb',
};

function Button({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{ ...face, padding: '3px 7px', borderRadius: 4, border: '1px solid #4b5563', background: '#1f2937', color: '#e5e7eb', cursor: 'pointer' }}
    >
      {label}
    </button>
  );
}

function Row({ entry }: { entry: TappedMessage }) {
  const [open, setOpen] = useState(false);
  const incoming = entry.direction === 'in';
  // Only frames that actually carry JSON can be unfolded; a CRDT update has
  // nothing to show beyond its hex head.
  const readable = Boolean(entry.json);

  return (
    <div style={{ borderTop: '1px solid #1f2937' }}>
      <div
        onClick={readable ? () => setOpen(!open) : undefined}
        style={{ display: 'flex', gap: 6, padding: '2px 0', cursor: readable ? 'pointer' : 'default' }}
      >
        <span style={{ color: incoming ? '#34d399' : '#60a5fa' }}>{incoming ? '↓' : '↑'}</span>
        <span style={{ flex: 1, wordBreak: 'break-all', whiteSpace: 'pre-wrap', opacity: 0.85 }}>
          {entry.body.slice(0, 160)}
        </span>
        {readable && <span style={{ opacity: 0.5 }}>{open ? '▾ json' : '▸ json'}</span>}
      </div>
      {open && entry.json && (
        <pre style={{ margin: '4px 0 6px', padding: 8, maxHeight: 220, overflow: 'auto', background: '#0b1220', borderRadius: 4, color: '#cbd5e1', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
          {entry.json}
        </pre>
      )}
    </div>
  );
}

export function SyncPanel({ state, message, queued }: SyncPanelProps) {
  const [open, setOpen] = useState(false);
  // The injector has no way to report what is currently configured, so the
  // panel remembers what it asked for. Without this, "couper et tenir" looks
  // identical to a real outage and there is nothing saying how to come back.
  const [fault, setFault] = useState<string | undefined>();
  const [, tick] = useReducer((n: number) => n + 1, 0);

  // Polled rather than driven by events: a busy document would otherwise
  // re-render the panel on every frame of traffic.
  useEffect(() => {
    const timer = setInterval(tick, 400);
    return () => clearInterval(timer);
  }, []);

  const chaos = (globalThis as { blokChaos?: Chaos }).blokChaos;
  const current = state();
  const log = syncTap.log();

  return (
    <div style={{ position: 'fixed', bottom: 8, left: 8, zIndex: 2147483647, ...face }}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        style={{ ...face, display: 'flex', alignItems: 'center', gap: 6, padding: '5px 9px', borderRadius: 6, border: '1px solid #374151', background: '#111827', color: '#e5e7eb', cursor: 'pointer' }}
      >
        <span style={{ width: 8, height: 8, borderRadius: '50%', background: COLOURS[current] }} />
        <span>sync · {current}</span>
        <span style={{ opacity: 0.6 }}>{log.length} msg</span>
      </button>

      {open && (
        <div style={{ marginTop: 6, width: 420, maxHeight: 420, overflow: 'auto', padding: 10, borderRadius: 8, border: '1px solid #374151', background: '#111827' }}>
          <div style={{ opacity: 0.75, marginBottom: 6 }}>
            {message() || 'Synchronisé.'} · {queued()} en attente · {syncTap.received()} reçus
          </div>

          {chaos && fault && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, padding: '6px 8px', borderRadius: 6, background: '#3f2a1a', border: '1px solid #b45309' }}>
              <span style={{ flex: 1 }}>{fault}</span>
              <button
                type="button"
                onClick={() => {
                  // `stall` has no switch of its own: only a fresh connection
                  // clears it, so the release drops the silent one too.
                  chaos.configure({ latency: 0, loss: 0, refuse: 0, enabled: true });
                  chaos.drop();
                  setFault(undefined);
                }}
                style={{ ...face, padding: '3px 9px', borderRadius: 4, border: '1px solid #fbbf24', background: '#78350f', color: '#fde68a', cursor: 'pointer', fontWeight: 600 }}
              >
                rétablir
              </button>
            </div>
          )}

          {chaos ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 8 }}>
              <Button label="couper" onClick={() => chaos.drop()} />
              <Button
                label="couper et tenir"
                onClick={() => {
                  // Blok reconnects on its own in about two seconds, so a
                  // plain cut barely shows. Refusing every attempt keeps the
                  // app offline until it is released.
                  chaos.configure({ refuse: 1 });
                  chaos.drop();
                  setFault('coupure tenue · toute reconnexion refusée');
                }}
              />
              <Button label="refus droits" onClick={() => chaos.drop(4001, 'unauthorized')} />
              <Button
                label="muet"
                onClick={() => {
                  chaos.stall();
                  setFault('connexion muette · ouverte mais sans réponse');
                }}
              />
              <Button
                label="lent"
                onClick={() => {
                  chaos.configure({ latency: [200, 800] });
                  setFault('réseau lent · 200 à 800 ms');
                }}
              />
              <Button
                label="10% perdus"
                onClick={() => {
                  chaos.configure({ loss: { in: 0.1 } });
                  setFault('10 % des messages entrants perdus');
                }}
              />
              <Button label="vider" onClick={() => syncTap.clear()} />
            </div>
          ) : (
            <div style={{ opacity: 0.6, marginBottom: 8 }}>Bac à sable non installé.</div>
          )}

          {log.length === 0 ? (
            <div style={{ opacity: 0.5 }}>Aucun message capté pour l’instant.</div>
          ) : (
            log.map((entry) => <Row key={`${entry.at}-${entry.body.slice(0, 12)}`} entry={entry} />)
          )}
        </div>
      )}
    </div>
  );
}
