/** The form of the tests: a payment that is split over lines. */
export interface Line {
  readonly key: string;
  readonly account: string | null;
  readonly tax: string | null;
  readonly text: string | null;
  readonly due: string | null;
  readonly amount: string | null;
  /** Calculated: what is left of the total after this line. */
  readonly rest: string;
  readonly posted: boolean;
}
export interface PaymentForm {
  lines: Line[];
}
