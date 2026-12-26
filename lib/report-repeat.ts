import type { Report } from "./types";

/** Thrown for a report the diver has filed already (lib/actions.ts addReport), with the one that was saved. */
export class ReportRepeat extends Error {
  override readonly name = "ReportRepeat";
  constructor(readonly report: Report) {
    super("This report is already saved.");
  }
}

export const isReportRepeat = (error: unknown): error is ReportRepeat => error instanceof Error && error.name === "ReportRepeat";
