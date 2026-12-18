import type { Booking } from "../../demo/bookings.ts";
import { deadlineMs, type Attempt, type Scenario } from "./faults.ts";

export interface Display {
  name: string;
  seats: number;
  busy: boolean;
  disabled: boolean;
  status: string;
  confirmation: string;
}

interface Evidence {
  before: Display;
  after: Display;
  attempts: Attempt[];
  records: Booking[];
  timedOut: boolean;
  reconnected: boolean;
  scenario: Scenario;
}

interface Defect {
  kind: "duplicate-submission" | "lost-form-data" | "frozen-loading" | "recovery-failure" | "state-mismatch";
  selector: string;
  severity: "critical" | "serious";
  expected: string;
  actual: string;
}

// The client profile is deliberately not an input. A fault is not itself a defect.
export function checkBooking({ before, after, attempts, records, timedOut, reconnected, scenario }: Evidence) {
  const defects: Defect[] = [];
  const rows = records.filter(row => row.intent === attempts[0].intent);
  const first = rows[0];
  const ui = `${after.status} ${after.confirmation}`.trim();
  const expectedBooking = first && `Booking #${first.id} · ${first.name} · ${first.seats} places`;
  const shouldSave = scenario !== "http-500" && scenario !== "failed-request";
  if (rows.length > 1) {
    defects.push({
      kind: "duplicate-submission", severity: "critical", selector: "#confirmation",
      expected: "One persisted booking and one matching confirmation for one form submission.",
      actual: `${attempts.length} POSTs for one intent created ${rows.length} records (${rows.map(r => r.id).join(", ")}). UI: ${ui}`,
    });
  }
  if (!records.length && (after.name !== before.name || after.seats !== before.seats)) {
    defects.push({
      kind: "lost-form-data", severity: "serious", selector: "#booking",
      expected: `Retain '${before.name}' and ${before.seats} places when no booking was saved.`,
      actual: `No records. Form now contains '${after.name}' and ${after.seats} places. UI: ${ui}`,
    });
  }
  if (timedOut && after.busy && after.disabled && attempts.every(a => a.finishedAt)) {
    defects.push({
      kind: "frozen-loading", severity: "serious", selector: "#booking",
      expected: `Leave loading and allow retry within ${deadlineMs} ms once requests have failed.`,
      actual: `${attempts.length} POSTs settled; ${records.length} records. Submit still disabled and busy: ${ui}`,
    });
  } else if (reconnected && timedOut && after.disabled && !after.confirmation) {
    defects.push({
      kind: "recovery-failure", severity: "serious", selector: "#status",
      expected: `Resume the queued booking or enable retry within ${deadlineMs} ms of reconnecting.`,
      actual: `Demo reachable again; ${records.length} records. Submit still disabled: ${ui}`,
    });
  } else if (rows.length <= 1 && (
    records.length !== rows.length ||
    (first && (first.name !== before.name || first.seats !== before.seats || after.confirmation !== expectedBooking)) ||
    (!first && (after.confirmation || after.status === "Booking confirmed.")) ||
    (shouldSave && !first && !reconnected) || (!shouldSave && first)
  )) {
    defects.push({
      kind: "state-mismatch", severity: "critical", selector: "#confirmation",
      expected: shouldSave ? "One saved booking matching the input and displayed confirmation." : "No saved booking or confirmation.",
      actual: `Database: ${expectedBooking || "no matching booking"}. UI: ${ui}`,
    });
  }
  return defects;
}
