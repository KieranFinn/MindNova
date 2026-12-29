import { deferred } from '../shared/deferred';

export const Replay = deferred('演化回放', () => import('./replay/Replay').then(m => m.Replay), true);
export const SettingsDialog = deferred('设置', () => import('./settings/SettingsDialog').then(m => m.SettingsDialog), true);
export const FirstConnection = deferred('模型连接', () => import('./settings/SettingsDialog').then(m => m.ModelForm));
export const LearningRecords = deferred('学习记录', () => import('./analysis/KnowledgeChanges').then(m => m.LearningRecords));
export const Report = deferred('区域报告', () => import('./analysis/Report').then(m => m.Report));
export const HierarchyDialog = deferred('向上归纳', () => import('./views/EditHierarchy').then(m => m.HierarchyDialog), true);
export const LensView = deferred('图谱视图', () => import('./views/LensView').then(m => m.LensView));
export const Relations = deferred('联系', () => import('./relations/Relations').then(m => m.Relations));
export const DiagramDialog = deferred('图示', () => import('./diagrams/DiagramDialog').then(m => m.DiagramDialog), true);
