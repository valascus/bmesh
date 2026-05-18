export interface ColumnWidthApi {
  setColumnWidth(columnId: string, width: number): unknown;
}

export interface ColumnResizeSessionInput {
  api: ColumnWidthApi;
  columnId: string;
  startClientX: number;
  startWidth: number;
}

export interface ColumnResizeMoveResult {
  width: number;
  delta: number;
}

export interface ColumnResizeSession {
  move(clientX: number): ColumnResizeMoveResult;
  commit(): void;
  getWidth(): number;
}

export interface ColumnResizeKeyInput {
  api: ColumnWidthApi;
  columnId: string;
  currentWidth: number;
  key: string;
  shiftKey?: boolean;
}

export interface ColumnResizeKeyResult {
  handled: boolean;
  width: number;
}

export const minColumnWidth = 40;
export const maxColumnWidth = 1000;

export const clampColumnWidth = (width: number): number =>
  Math.min(maxColumnWidth, Math.max(minColumnWidth, Math.round(width)));

export const createColumnResizeSession = (input: ColumnResizeSessionInput): ColumnResizeSession => {
  let currentWidth = clampColumnWidth(input.startWidth);

  return {
    move(clientX) {
      const delta = clientX - input.startClientX;
      currentWidth = clampColumnWidth(input.startWidth + delta);
      return { width: currentWidth, delta };
    },
    commit() {
      input.api.setColumnWidth(input.columnId, currentWidth);
    },
    getWidth() {
      return currentWidth;
    },
  };
};

export const commitColumnResizeKey = (input: ColumnResizeKeyInput): ColumnResizeKeyResult => {
  const step = input.shiftKey === true ? 50 : 10;
  const direction = input.key === "ArrowRight" ? 1 : input.key === "ArrowLeft" ? -1 : 0;

  if (direction === 0) {
    return { handled: false, width: clampColumnWidth(input.currentWidth) };
  }

  const width = clampColumnWidth(input.currentWidth + direction * step);
  input.api.setColumnWidth(input.columnId, width);
  return { handled: true, width };
};
