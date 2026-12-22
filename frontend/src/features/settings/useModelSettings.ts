import { useCallback, useEffect, useState } from 'react';
import { getModelSettings } from '../../shared/api';
import type { ModelSettings } from '../../shared/types';

export function useModelSettings() {
  const [settings, setSettings] = useState<ModelSettings | null>(null);
  const load = useCallback(() => {
    getModelSettings().then(setSettings).catch(() => undefined);
  }, []);
  useEffect(load, [load]);
  return { settings, setSettings };
}
