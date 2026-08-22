import { useState, useEffect, useRef, useCallback } from 'react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import Home from './pages/Home';
import Admin from './pages/Admin';
import Verify from './pages/Verify';
import { loadState, saveState } from './store/store';
import type { AppState } from './store/store';
import { loadRemoteState, saveRemoteState } from './utils/api';
import templateImage from './imports/h.png';

export type SyncStatus = 'loading' | 'saving' | 'saved' | 'error' | 'offline';

export interface SyncInfo {
  status: SyncStatus;
  error: string | null;
  lastSyncedAt: string | null;
  configUpdatedAt?: string;
  configUpdatedBy?: string;
  settingsUpdatedAt?: string;
  settingsUpdatedBy?: string;
  retry: () => void;
}

const SYNC_DEBOUNCE_MS = 900;

export default function App() {
  const [state, setState] = useState<AppState>(() => {
    const loaded = loadState();
    // Auto-set h.png as the appreciation template if none has been uploaded yet
    if (!loaded.templateAppreciation.url) {
      return {
        ...loaded,
        templateAppreciation: {
          ...loaded.templateAppreciation,
          url: templateImage,
          templateType: 'image',
        },
      };
    }
    return loaded;
  });

  const [syncStatus, setSyncStatus] = useState<SyncStatus>('loading');
  const [syncError, setSyncError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [configMeta, setConfigMeta] = useState<{ updatedAt?: string; updatedBy?: string }>({});
  const [settingsMeta, setSettingsMeta] = useState<{ updatedAt?: string; updatedBy?: string }>({});

  // Prevents the initial remote hydration from immediately triggering a save-back.
  const hydrating = useRef(true);
  const syncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const hydrateFromRemote = useCallback(async () => {
    setSyncStatus('loading');
    setSyncError(null);
    try {
      const remote = await loadRemoteState();
      setState((prev) => {
        const merged = { ...prev, ...remote.partial };
        saveState(merged); // keep local cache in sync as a fallback for offline use
        return merged;
      });
      if (remote.configMeta) setConfigMeta(remote.configMeta);
      if (remote.settingsMeta) setSettingsMeta(remote.settingsMeta);

      if (remote.errors.length) {
        setSyncStatus('error');
        setSyncError(
          `Could not load the latest ${remote.errors.join(', ')} from the server. Showing last saved data on this device until this is resolved.`,
        );
      } else {
        setSyncStatus('saved');
        setLastSyncedAt(new Date().toISOString());
      }
    } catch (err) {
      setSyncStatus('offline');
      setSyncError(
        'Could not reach the server. You are viewing the last saved data on this device — it may be out of date, and changes will not be shared with other devices until the connection is restored.',
      );
    } finally {
      // Allow the debounced save effect to run for any change from here on.
      setTimeout(() => {
        hydrating.current = false;
      }, 0);
    }
  }, []);

  useEffect(() => {
    hydrateFromRemote();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Local-first: update UI + local cache immediately, every time.
  const setAndSave = useCallback((s: AppState) => {
    setState(s);
    saveState(s);
  }, []);

  // Debounced push to the central database whenever state changes.
  useEffect(() => {
    if (hydrating.current) return;

    if (syncTimer.current) clearTimeout(syncTimer.current);
    setSyncStatus('saving');
    syncTimer.current = setTimeout(async () => {
      try {
        await saveRemoteState(state);
        setSyncStatus('saved');
        setSyncError(null);
        setLastSyncedAt(new Date().toISOString());
      } catch (err: any) {
        setSyncStatus('error');
        setSyncError(err?.message || 'Failed to save changes to the server. Your changes are kept locally and will retry.');
      }
    }, SYNC_DEBOUNCE_MS);

    return () => {
      if (syncTimer.current) clearTimeout(syncTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  const syncInfo: SyncInfo = {
    status: syncStatus,
    error: syncError,
    lastSyncedAt,
    configUpdatedAt: configMeta.updatedAt,
    configUpdatedBy: configMeta.updatedBy,
    settingsUpdatedAt: settingsMeta.updatedAt,
    settingsUpdatedBy: settingsMeta.updatedBy,
    retry: hydrateFromRemote,
  };

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Home state={state} setState={setAndSave} />} />
        <Route path="/admin" element={<Admin state={state} setState={setAndSave} syncInfo={syncInfo} />} />
        <Route path="/verify/:id" element={<Verify state={state} />} />
      </Routes>
    </BrowserRouter>
  );
}
