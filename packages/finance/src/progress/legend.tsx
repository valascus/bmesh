import { barToneClassName } from "./bar-parts";
import type { BarTone } from "./bar-parts";
import type { FinanceI18nOptions, FinanceMessageKey } from "./messages";
import { resolveFinanceMessage } from "./messages";

interface LegendItem {
  readonly label: FinanceMessageKey;
  readonly tone: BarTone;
}

const MATCH_ITEMS: readonly LegendItem[] = [
  { label: "finance.legend.autoMatched", tone: "strong" },
  { label: "finance.legend.manuallyMatched", tone: "soft" },
  { label: "finance.legend.tagged", tone: "muted" },
  { label: "finance.legend.untagged", tone: "empty" },
];

const SIGN_OFF_ITEMS: readonly LegendItem[] = [
  { label: "finance.legend.signed", tone: "strong" },
  { label: "finance.legend.awaiting", tone: "soft" },
  { label: "finance.legend.notReached", tone: "empty" },
];

const Legend = ({
  name,
  items,
  ...i18n
}: FinanceI18nOptions & { name: FinanceMessageKey; items: readonly LegendItem[] }) => (
  <ul className="bmesh-cell-finance-legend" aria-label={resolveFinanceMessage(name, i18n)}>
    {items.map((item) => (
      <li key={item.label} className="bmesh-cell-finance-legend-item">
        <span
          className={`bmesh-cell-finance-legend-dot ${barToneClassName(item.tone)}`}
          aria-hidden="true"
        />
        {resolveFinanceMessage(item.label, i18n)}
      </li>
    ))}
  </ul>
);

/** Key to the match bar: auto-matched, manually matched, tagged, untagged. */
export const MatchBarLegend = (props: FinanceI18nOptions) => (
  <Legend name="finance.legend.matchBar" items={MATCH_ITEMS} {...props} />
);

/** Key to the sign-off steps: signed, awaiting, not reached. Named differently from the match legend. */
export const SignOffLegend = (props: FinanceI18nOptions) => (
  <Legend name="finance.legend.signOffSteps" items={SIGN_OFF_ITEMS} {...props} />
);
