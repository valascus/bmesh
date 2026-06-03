import { useState, type ReactNode } from "react";

export type ShellTheme = "light" | "dark";
export type ShellDensity = "normal" | "compact" | "comfortable";
export type ShellDirection = "ltr" | "rtl";

export interface ShellAppearance {
  theme: ShellTheme;
  density: ShellDensity;
  direction: ShellDirection;
}

export interface ExampleShellProps {
  /** Heading shown in the toolbar (defaults to "hbfs-grid examples"). */
  title?: string;
  /** Extra toolbar controls rendered after the theme/density/direction selectors. */
  toolbarExtras?: ReactNode;
  /**
   * Optional render prop receiving the live theme/density/direction so an example can surface a
   * visible status caption (used by the themes demo to make the active appearance obvious).
   */
  renderAppearanceStatus?: (appearance: ShellAppearance) => ReactNode;
  /** The example body — typically a grid wrapper. */
  children: ReactNode;
}

const toolbarStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 12,
  padding: "8px 12px",
  borderBlockEnd: "1px solid var(--hbfs-grid-color-border, #d8dee8)",
  background: "var(--hbfs-grid-color-surface, #fff)",
  color: "var(--hbfs-grid-color-text, #1d2433)",
  flexWrap: "wrap",
};

const labelStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
};

/**
 * The chrome shared by every example: a `.examples-shell` wrapper carrying the theme/density/dir
 * data attributes (the themes visual-regression spec depends on these), the Theme/Density/Direction
 * selectors, and a content region. The shell fills the viewport so examples can give their grid a
 * tall, comfortably interactable height (see `GridFrame`).
 */
export const ExampleShell = ({
  title = "hbfs-grid examples",
  toolbarExtras,
  renderAppearanceStatus,
  children,
}: ExampleShellProps) => {
  const [theme, setTheme] = useState<ShellTheme>("light");
  const [density, setDensity] = useState<ShellDensity>("normal");
  const [direction, setDirection] = useState<ShellDirection>("ltr");

  return (
    <div
      className="examples-shell"
      data-hbfs-grid-theme={theme}
      data-hbfs-grid-density={density === "normal" ? undefined : density}
      dir={direction}
      style={{
        minHeight: "100vh",
        display: "grid",
        gridTemplateRows: "auto minmax(0, 1fr)",
      }}
    >
      <div className="examples-toolbar" style={toolbarStyle}>
        <h1 style={{ fontSize: 18, margin: 0 }}>{title}</h1>
        <label style={labelStyle}>
          Theme
          <select
            value={theme}
            onChange={(event) => setTheme(event.currentTarget.value as ShellTheme)}
          >
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
        <label style={labelStyle}>
          Density
          <select
            value={density}
            onChange={(event) => setDensity(event.currentTarget.value as ShellDensity)}
          >
            <option value="normal">Normal</option>
            <option value="compact">Compact</option>
            <option value="comfortable">Comfortable</option>
          </select>
        </label>
        <label style={labelStyle}>
          Direction
          <select
            value={direction}
            onChange={(event) => setDirection(event.currentTarget.value as ShellDirection)}
          >
            <option value="ltr">LTR</option>
            <option value="rtl">RTL</option>
          </select>
        </label>
        {toolbarExtras}
        {renderAppearanceStatus ? (
          <span className="examples-appearance-status" style={{ marginInlineStart: "auto" }}>
            {renderAppearanceStatus({ theme, density, direction })}
          </span>
        ) : null}
      </div>
      {children}
    </div>
  );
};

/**
 * A tall wrapper that gives the grid adequate height so rows are comfortably interactable and
 * sticky pinned panels never overlap data rows. Examples render their `<HBFSGrid/>` inside this.
 */
export const GridFrame = ({
  children,
  style,
}: {
  children: ReactNode;
  style?: React.CSSProperties;
}) => (
  <div
    className="examples-grid-frame"
    style={{
      display: "flex",
      flexDirection: "column",
      height: "80vh",
      minHeight: 560,
      overflow: "hidden",
      ...style,
    }}
  >
    {children}
  </div>
);

/** Visually-hidden live region used by examples that announce toolbar/selection messages. */
export const visuallyHiddenLiveStyle: React.CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  margin: -1,
  padding: 0,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
  border: 0,
};
