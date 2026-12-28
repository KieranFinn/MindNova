import { request, type Status } from './core';
import { track } from '../pending';

export interface Proposal {
  id: string;
  messageId: string;
  content: string;
  sourceRevision?: string;
  operation?: 'CREATE' | 'ADD_BOUNDARY' | 'ADD_EXAMPLE' | 'EXTEND' | 'REFINE' | 'CONFLICT';
  reason?: string;
  kind: 'new' | 'supplement' | 'conflict' | 'correction';
  targetId: string | null;
  targetVersion: number | null;
}

export interface CardEdition {
  version: number;
  content: string;
  locked: boolean;
  createdAt: string;
  origin: 'source' | 'accepted' | 'edit' | 'restore' | 'protect';
}

export type Revision = { content: string } | { restore: number } | { locked: boolean };

const base = (node: string) => '/nodes/' + encodeURIComponent(node) + '/knowledge/';
const editions = (node: string, card: string) => base(node) + encodeURIComponent(card) + '/editions';

export const proposedCards = (node: string, signal?: AbortSignal) =>
  request<Proposal[]>(base(node) + 'proposals', 'GET', undefined, signal);
export const reviewProposal = (node: string, proposal: string, accept: boolean) =>
  track(request<Status>(base(node) + 'proposals/' + encodeURIComponent(proposal), 'POST', { accept }), [node]);

export const cardEditions = (node: string, card: string, signal?: AbortSignal) =>
  request<CardEdition[]>(editions(node, card), 'GET', undefined, signal);
export const reviseCard = (node: string, card: string, version: number, change: Revision) =>
  track(request<Status>(editions(node, card), 'POST', { version, ...change }), [node]);
