// GitHub step summary and output-file helpers for the release CLI.
import { appendFileSync } from "node:fs";

export function summary(line: string) {
  console.log(line);
  const file = process.env["GITHUB_STEP_SUMMARY"];
  if (file) appendFileSync(file, `${line}\n`);
}

export function setOutput(name: string, value: string) {
  const file = process.env["GITHUB_OUTPUT"];
  if (file) appendFileSync(file, `${name}=${value}\n`);
  else console.log(value);
}
