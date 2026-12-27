/** 浏览器禁用网站存储、空间不足或只有残缺的存储接口时，本窗口仍可操作。 */
type PreferenceStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function safePreferences(source: () => PreferenceStore | undefined) {
  const session = new Map<string, string | null>();
  return {
    getItem(key: string, unavailable: string | null = null): string | null {
      if (session.has(key)) return session.get(key) ?? null;
      try {
        const storage = source();
        return typeof storage?.getItem === 'function' ? storage.getItem(key) : unavailable;
      } catch {
        return unavailable;
      }
    },
    setItem(key: string, value: string) {
      try {
        const storage = source();
        if (storage) {
          storage.setItem(key, value);
          session.delete(key);
          return;
        }
      } catch { /* 写不进去时只保存在本窗口。 */ }
      session.set(key, value);
    },
    removeItem(key: string) {
      try {
        const storage = source();
        if (storage) {
          storage.removeItem(key);
          session.delete(key);
          return;
        }
      } catch { /* 不让还留在磁盘上的旧值重新出现。 */ }
      session.set(key, null);
    },
  };
}

export const preferences = safePreferences(() => typeof window === 'undefined' ? undefined : window.localStorage);
