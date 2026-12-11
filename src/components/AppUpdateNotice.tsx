import { useEffect, useState } from 'react';

type UpdateStatus = { state: string; version?: string; message?: string; updateReady?: boolean };

export default function AppUpdateNotice() {
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>({ state: 'idle' });

  useEffect(() => {
    const desktop = window.tableManagerDesktop;
    if (!desktop?.getUpdateStatus || !desktop.onUpdateStatus) return;
    let active = true;
    const dispose = desktop.onUpdateStatus((status) => {
      if (active) setUpdateStatus(status);
    });
    void desktop.getUpdateStatus().then((status) => {
      if (active) setUpdateStatus(status);
    }).catch(() => {
      if (active) setUpdateStatus({ state: 'error', message: 'Update status is temporarily unavailable.' });
    });
    return () => {
      active = false;
      dispose();
    };
  }, []);

  const requestUpdateInstall = async () => {
    try {
      const result = await window.tableManagerDesktop?.installDownloadedUpdate?.();
      if (result && !result.ok) setUpdateStatus({ state: 'error', message: result.error, updateReady: true });
    } catch {
      setUpdateStatus({ state: 'error', message: 'Orbit could not start the update. Try again when the floor can restart safely.', updateReady: true });
    }
  };
  const showUpdateNotice = updateStatus.state === 'downloaded'
    || updateStatus.state === 'preserving-state'
    || updateStatus.state === 'installing'
    || (updateStatus.state === 'error' && updateStatus.updateReady === true);

  return showUpdateNotice ? (
    <section className="orbit-update-notice" role={updateStatus.state === 'error' ? 'alert' : 'status'} aria-live="polite">
      <div>
        <strong>{updateStatus.state === 'downloaded' ? `Orbit ${updateStatus.version || 'update'} is ready` : updateStatus.state === 'preserving-state' ? 'Preserving workspace' : updateStatus.state === 'installing' ? 'Installing update' : 'Update paused'}</strong>
        <span>{updateStatus.state === 'downloaded' ? 'Install when the floor can restart safely.' : updateStatus.state === 'preserving-state' ? 'Orbit will restart only after the workspace is saved.' : updateStatus.state === 'installing' ? 'Orbit will restart momentarily.' : updateStatus.message || 'The update was not installed.'}</span>
      </div>
      {(updateStatus.state === 'downloaded' || (updateStatus.state === 'error' && updateStatus.updateReady)) && <button type="button" onClick={() => void requestUpdateInstall()}>Install update and restart</button>}
    </section>
  ) : null;
}
