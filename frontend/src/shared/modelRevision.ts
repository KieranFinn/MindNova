import { create } from 'zustand';

/** 保存后立即重算正在写的提问。只是一轮计数，设置或密钥都不留在这里。 */
export const useModelRevision = create<number>(() => 0);
export const modelChanged = () => useModelRevision.setState((revision) => revision + 1);
