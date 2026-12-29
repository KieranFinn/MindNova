import { request, type Status } from './core';
import { track } from '../pending';
import type { Scope } from './inspiration';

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
  id: string; claim: string;
  examples: string[];
  sources: { nodeId: string; messageId: string; sourceRevision: string;
    quote?: string }[];
  links: Reference[]; evidenceSeqs: number[];
  law?: {figureId:string; framework:string; ruleId:string};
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
export interface Units { schemaVersion: number; units: Unit[]; truncated: boolean }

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
