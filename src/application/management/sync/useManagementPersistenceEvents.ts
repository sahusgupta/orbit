import { useEffect, type Dispatch, type SetStateAction } from 'react';
import type { AppState } from '../../../domain/types';
import type { ManagementUpdatePreservationOptions } from '../../../app/persistence/managementPersistenceContracts';
import {
  isManagementStateStorageEvent
} from '../../../app/persistence/browserStateRepository';
import {
  loadManagementState,
  registerManagementUpdatePreservation
} from '../../../app/persistence/managementPersistence';

export type ManagementUpdatePreservationHookOptions = ManagementUpdatePreservationOptions & { getState?: () => AppState };

export const useManagementUpdatePreservation = (state: AppState, options?: ManagementUpdatePreservationHookOptions) => {
  useEffect(() => {
    const getState = options?.getState ?? (() => state);
    return options ? registerManagementUpdatePreservation(getState, options) : registerManagementUpdatePreservation(getState);
  }, [state, options?.getState, options?.getContext, options?.beforePreserve]);
};

export const useManagementStorageSync = (
  setState: Dispatch<SetStateAction<AppState>>,
  clearUndo: () => void = () => undefined,
  enabled = true
) => {
  useEffect(() => {
    if (!enabled) return;
    const syncState = (event: StorageEvent) => {
      if (isManagementStateStorageEvent(event)) {
        clearUndo();
        setState(loadManagementState());
      }
    };

    window.addEventListener('storage', syncState);
    return () => window.removeEventListener('storage', syncState);
  }, [enabled]);
};
