import type { DoctorCheck } from "./contract.ts";

type Failed = Extract<DoctorCheck, { status: "fail" }>;
type Passed = Extract<DoctorCheck, { status: "pass" }>;
type Skipped = Extract<DoctorCheck, { status: "skip" }>;

export function pass(id: DoctorCheck["id"], code: string, message: string): Passed {
  return { id, status: "pass", code, message };
}

export function fail(id: DoctorCheck["id"], code: string, message: string, next: string): Failed {
  return { id, status: "fail", code, message, next };
}

export function skip(id: DoctorCheck["id"], code: string, message: string, next: string): Skipped {
  return { id, status: "skip", code, message, next };
}
