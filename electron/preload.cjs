const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tableManagerDesktop', {
  platform: process.platform,
  isDesktop: true,
  openWindow: (route, context) => ipcRenderer.invoke('open-route-window', route, context),
  loadState: () => ipcRenderer.invoke('load-state'),
  loadStateForAccount: (access) => ipcRenderer.invoke('load-state-for-account', access),
  saveState: (state, context) => ipcRenderer.invoke('save-state', state, ...(context === undefined ? [] : [context])),
  getPersistenceCapabilities: (access, context) => ipcRenderer.invoke('get-persistence-capabilities', access, ...(context === undefined ? [] : [context])),
  executeManagementCommand: (payload) => ipcRenderer.invoke('execute-management-command', payload),
  loadManagementChanges: (payload) => ipcRenderer.invoke('load-management-changes', payload),
  lookupManagementCommand: (payload) => ipcRenderer.invoke('lookup-management-command', payload),
  cancelManagementCommand: (payload) => ipcRenderer.invoke('cancel-management-command', payload),
  onManagementSaveStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('management-save-status', listener);
    return () => ipcRenderer.removeListener('management-save-status', listener);
  },
  preserveStateForUpdate: (requestId, state, context) => ipcRenderer.invoke('preserve-state-for-update', requestId, state, ...(context === undefined ? [] : [context])),
  getUpdateStatus: () => ipcRenderer.invoke('get-update-status'),
  installDownloadedUpdate: () => ipcRenderer.invoke('install-downloaded-update'),
  onPrepareForUpdate: (callback) => {
    const listener = (_event, requestId) => callback(requestId);
    ipcRenderer.on('prepare-for-update', listener);
    return () => ipcRenderer.removeListener('prepare-for-update', listener);
  },
  onUpdateStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('update-status', listener);
    return () => ipcRenderer.removeListener('update-status', listener);
  },
  getBackendStatus: () => ipcRenderer.invoke('get-backend-status'),
  validatePilotAccess: (access) => ipcRenderer.invoke('validate-pilot-access', access),
  getManagementRecoveryStatus: (access) => ipcRenderer.invoke('get-management-recovery-status', access),
  completeManagementRecovery: (payload) => ipcRenderer.invoke('complete-management-recovery', payload),
  generateSelfCheckInKit: (payload) => ipcRenderer.invoke('generate-self-check-in-kit', payload),
  redeemMembershipQr: (payload) => ipcRenderer.invoke('redeem-membership-qr', payload),
  persistManagementSession: (binding) => ipcRenderer.invoke('persist-management-session', binding),
  restoreManagementSession: (binding) => ipcRenderer.invoke('restore-management-session', binding),
  clearManagementSession: (accountKey) => ipcRenderer.invoke('clear-management-session', accountKey),
  verifyStaffPin: (payload) => ipcRenderer.invoke('verify-staff-pin', payload),
  authorizeStaffAction: (payload) => ipcRenderer.invoke('authorize-staff-action', payload),
  submitAnalyticalReport: (report) => ipcRenderer.invoke('submit-analytical-report', report),
  sendTextMessages: (payload, staffToken) => ipcRenderer.invoke('send-text-messages', payload, staffToken),
  recordClientEvent: (event, category, details, route) => ipcRenderer.invoke('record-client-event', event, category, details, route),
  recordClientError: (payload) => ipcRenderer.invoke('record-client-error', payload)
});
