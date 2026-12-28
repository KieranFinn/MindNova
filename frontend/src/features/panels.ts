import { deferred } from '../shared/deferred';

export const Replay = deferred('演化回放', () => import('./replay/Replay').then(m => m.Replay), true);
export const SettingsDialog = deferred('设置', () => import('./settings/SettingsDialog').then(m => m.SettingsDialog), true);
export const KnowledgeCards = deferred('知识卡', () => import('./analysis/KnowledgeCards').then(m => m.KnowledgeCards));
export const Report = deferred('区域报告', () => import('./analysis/Report').then(m => m.Report));
export const LensView = deferred('图谱视图', () => import('./views/LensView').then(m => m.LensView));
export const Relations = deferred('联系', () => import('./relations/Relations').then(m => m.Relations));
export const DiagramDialog = deferred('图示', () => import('./diagrams/DiagramDialog').then(m => m.DiagramDialog), true);
