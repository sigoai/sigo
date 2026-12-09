import { writeFile } from "node:fs/promises";

export default class TestFilesReporter {
  async onTestRunEnd(testModules) {
    const files = testModules.map((module) => ({
      file: module.moduleId,
      projectName: module.project.name,
      timing: module.diagnostic(),
    }));
    await writeFile(process.env.SIGO_VITEST_REPORT, JSON.stringify(files));
  }
}
