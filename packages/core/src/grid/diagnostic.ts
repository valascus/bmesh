export type GridDiagnosticEvent =
  | {
      kind: "patch-queue-overwhelmed";
      details: { rawCount: number; coalescedCount: number; structuralCount: number };
    }
  | {
      kind: "patch-dropped-unknown-row";
      details: { rowId: string; patchKind: string };
    }
  | {
      kind: "structural-patch-invalidated-range";
      details: { viewKey: string; rangeKey: string; patchKind: string };
    }
  | {
      kind: "query-result-dropped-stale";
      details: { viewQueryKey: string; rangeKey: string };
    };
