/** A correction identifies captured content independently of a task's editable title. */
export type AttributionTarget =
  | { kind: 'checkpoint'; id: string }
  | { kind: 'ai'; appName: string; runId: string };

export interface AttributionInfo {
  revision: string;
  manual: boolean;
  canUndo: boolean;
}
