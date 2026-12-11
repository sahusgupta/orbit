import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import type { AppState } from '../../../domain/types';
import { saveBrowserManagementState } from '../../../app/persistence/browserStateRepository';
import { getAccountKeyFromAccess, isFutureDate, safeAccountKeyPart } from '../../../domain/licensing';
import {
  getManagementPilotAccessValidator,
  saveDesktopManagementState
} from '../../../app/persistence/managementPersistence';

type ManagementPilotAccessRefreshOptions = {
  getCurrentState: () => AppState;
  setState: Dispatch<SetStateAction<AppState>>;
  state: AppState;
  canMirrorState?: () => boolean;
};

export const useManagementPilotAccessRefresh = ({
  getCurrentState,
  setState,
  state,
  canMirrorState = () => true
}: ManagementPilotAccessRefreshOptions) => {
  const mirrorAdmission = useRef(canMirrorState);
  mirrorAdmission.current = canMirrorState;
  useEffect(() => {
    const access = state.settings.pilotAccess;
    const validatePilotAccess = getManagementPilotAccessValidator();
    if (!access?.authorizationCode || !validatePilotAccess) return undefined;
    let cancelled = false;

    const refresh = async () => {
      // A failed advisory refresh leaves the currently activated signed access unchanged.
      let result = await validatePilotAccess(access).catch(() => null);
      if (cancelled || !result) return;
      if (!result.managed) {
        if (!mirrorAdmission.current()) return;
        // One-time migration: publishing the already activated signed key lets the
        // API register it without asking the venue to load a replacement file.
        const currentState = getCurrentState();
        if (currentState.settings.pilotAccess?.authorizationCode !== access.authorizationCode) return;
        await saveDesktopManagementState(currentState)?.catch(() => undefined);
        result = await validatePilotAccess(access).catch(() => null);
      }
      const serverLicense = result?.license;
      const serverExpiresAt = serverLicense?.expiresAt;
      const serverAccountKey = safeAccountKeyPart(serverLicense?.accountKey || serverLicense?.licenseId || '');
      const currentAccountKey = getAccountKeyFromAccess(access);
      const signedLicenseId = safeAccountKeyPart(access.licenseId || '');
      const serverLicenseId = safeAccountKeyPart(serverLicense?.licenseId || '');
      if (
        cancelled ||
        !result?.ok ||
        !result.managed ||
        !result.active ||
        !serverExpiresAt ||
        !isFutureDate(serverExpiresAt) ||
        serverLicense.status !== 'active' ||
        !serverAccountKey ||
        serverAccountKey !== currentAccountKey ||
        (signedLicenseId && (!serverLicenseId || signedLicenseId !== serverLicenseId))
      ) return;
      setState((current) => {
        const currentAccess = current.settings.pilotAccess;
        if (!currentAccess || currentAccess.authorizationCode !== access.authorizationCode) return current;
        if (currentAccess.expiresAt === serverExpiresAt && currentAccess.serverManaged) return current;
        const next = {
          ...current,
          settings: {
            ...current.settings,
            pilotAccess: {
              ...currentAccess,
              expiresAt: serverExpiresAt,
              issuedTo: serverLicense.issuedTo || currentAccess.issuedTo,
              licenseId: serverLicense.licenseId || currentAccess.licenseId,
              serverManaged: true
            }
          }
        };
        if (mirrorAdmission.current()) {
          saveBrowserManagementState(next);
          // An eligible legacy surface may mirror the renewed access; command
          // projections must never enter the full-state persistence path.
          saveDesktopManagementState(next)?.catch(() => undefined);
        }
        return next;
      });
    };

    void refresh();
    const timer = window.setInterval(refresh, 5 * 60 * 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [state.settings.pilotAccess?.authorizationCode, state.settings.pilotAccess?.licenseId]);
};
