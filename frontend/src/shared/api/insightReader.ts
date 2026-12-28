import { request, type Status } from './core';
import { track } from '../pending';
import type { Scope } from './inspiration';

export type Relation = 'depends' | 'supports' | 'contrasts' | 'boundary' | 'example' | 'shared';

export interface Reference {
  practiceId: string; questionId: string; questionVersion: number; messageId: string;
  number?: number; round?: number; group?: number; example?: string;
  caseId?: string; caseVersion?: number; caseStep?: number;
  figureId?: string; figureVersion?: number; targets?: string[];
  reason?: string; status: 'available' | 'text' | 'archived' | 'missing';
  association?: string; evidenceSeq?: number; answerSeq?: number;
  clue?: string; why?: string; result?: string;
  baseline?: Record<string, number>; params?: Record<string, number>;
  outputs?: { label: string; value: number; unit?: string }[];
}

export interface Unit {
  id: string; version: number; nodeId: string; kind: string; claim: string; locked: boolean;
  origin: string; cardIds: string[]; change: string;
  conditions: string[]; boundaries: string[]; examples: string[];
  sources: { nodeId: string; messageId: string; sourceRevision: string;
    quote?: string; cardId?: string; cardVersion?: number; verified?: boolean }[];
  relations: { type: Relation; targetId: string; targetVersion: number; reason: string }[];
  links: Reference[]; evidenceSeqs: number[];
}

export interface Anchor { seq: number; label: string }
export interface Observation {
  token: string; topic: string; messageId: string;
  state: 'assisted' | 'contrast' | 'resolved' | 'review' | 'transfer' | 'unknown';
  rejected: boolean; observed: string; inference: string; check: string;
  evidence: Anchor[]; counter: Anchor[]; strategy: number; through: number;
  followUp?: { messageId: string; seq: number; edited: boolean; result: string; evidence: Anchor[] } | null;
}
export interface Reading { enabled: boolean; observe: boolean; through: number; observations: Observation[] }
export interface Units { maintenancePending?: boolean; schemaVersion: number; units: Unit[]; truncated: boolean }

const base = (s: Scope) => '/nodes/' + encodeURIComponent(s.nodeId);
const query = (s: Scope) => '?regionId=' + encodeURIComponent(s.regionId);
export const readUnits = (s: Scope, signal?: AbortSignal) =>
  request<Units>(base(s) + '/knowledge/units' + query(s), 'GET', undefined, signal);
export const readObservations = (s: Scope, signal?: AbortSignal) =>
  request<Reading>(base(s) + '/reflection' + query(s), 'GET', undefined, signal);
export const setObservation = (s: Scope, policy: Partial<Pick<Reading, 'enabled' | 'observe'>>) =>
  track(request<Status>(base(s) + '/inspiration', 'PUT', { regionId: s.regionId, ...policy }), [s.nodeId]);
export const correctObservation = (s: Scope, token: string, action: 'reject' | 'restore') =>
  track(request<Status>(base(s) + '/inspiration', 'POST', { regionId: s.regionId, token, action }), [s.nodeId]);
export const setRelation = (s: Scope, unit: Unit, target: Unit, type: Relation, remove: boolean) =>
  track(request<Status>(base(s) + '/knowledge/units/' + encodeURIComponent(unit.id) + '/relations', 'POST',
    { regionId: s.regionId, version: unit.version, targetId: target.id, targetVersion: target.version, type, remove }),
  [s.nodeId, target.nodeId]);
