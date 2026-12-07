import type { Operation } from './boardClient.ts';

export const EXECUTION_PLACES = {
    host: 'ホスト OS',
    devcontainer: 'DevContainer',
    either: 'どちらでも（ホスト OS / DevContainer）',
    studio: 'Studio',
    console: 'コンソール',
    unset: '未設定',
} as const;
export type ExecutionPlace = keyof typeof EXECUTION_PLACES;

export type BoardTarget =
    | { kind: 'task'; id: string }
    | { kind: 'file'; path: string }
    | { kind: 'external'; uri: string };
export interface BoardLink {
    id: string;
    label: string;
    target: BoardTarget;
}
export interface BoardText {
    text: string;
    link?: BoardLink;
    code?: boolean;
}
export interface BoardField {
    label: string;
    parts: BoardText[];
    pre?: boolean;
}
export interface BoardOperation {
    operation: Operation;
    id: string;
    revision: string;
    label: string;
}
export interface BoardCard {
    id: string;
    title: string;
    summary: string;
    badge?: string;
    tone?: 'normal' | 'warning' | 'success';
    fields: BoardField[];
    links: BoardLink[];
    operations: BoardOperation[];
    command?: { id: string; revision: string; text: string };
    execution?: { id: string; revision: string; reason?: string };
    executionPlace?: ExecutionPlace;
}
export interface BoardSection {
    id: string;
    title: string;
    description?: string;
    defaultOpen: boolean;
    cards: BoardCard[];
}
export interface BoardSnapshot {
    schemaVersion: 1;
    source: 'legacy' | 'authoritative';
    workspace?: string;
    updatedAt: number;
    counts: { label: string; value: number; section: string }[];
    supervisor?: BoardLink;
    warnings: string[];
    sections: BoardSection[];
    closedDecisionIds?: string[];
}
export type BoardMessage =
    | { type: 'ready' | 'refresh' }
    | { type: 'open'; linkId: string }
    | { type: 'copy-command'; id: string; revision: string }
    | { type: 'prepare-answer'; id: string; revision: string }
    | { type: 'execute'; id: string; revision: string }
    | {
          type: 'operation';
          operation: Operation;
          id: string;
          revision: string;
          answer?: string;
          contextToken?: string;
      };
export type BoardUpdate =
    | { type: 'snapshot'; snapshot: BoardSnapshot }
    | { type: 'execution-availability'; available: boolean; reason: string }
    | {
          type: 'execution-status';
          id: string;
          blocked: boolean;
          message: string;
      }
    | {
          type: 'answer-prepared';
          id: string;
          revision: string;
          requestVersion?: string;
          contextToken?: string;
          error?: string;
      }
    | {
          type: 'status';
          message: string;
          failed?: boolean;
          busy?: boolean;
          state?: 'info' | 'pending' | 'success' | 'error';
      };
