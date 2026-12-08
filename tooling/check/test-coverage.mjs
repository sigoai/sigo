import path from "node:path";

export function auditDiscoveryParity(taskId, root, execution) {
  const rootByName = new Map(root.map(({ name, files }) => [name, new Set(files)]));
  const executionByName = new Map(execution.map(({ name, files }) => [name, new Set(files)]));
  const problems = [];
  for (const name of new Set([...rootByName.keys(), ...executionByName.keys()])) {
    const rootFiles = rootByName.get(name);
    const executionFiles = executionByName.get(name);
    const project = `${taskId} (${name})`;
    if (!rootFiles || !executionFiles) {
      problems.push(`${project}: missing from ${rootFiles ? "task" : "root"} discovery`);
      continue;
    }
    const rootOnly = [...rootFiles.difference(executionFiles)].sort((a, b) => a.localeCompare(b));
    const taskOnly = [...executionFiles.difference(rootFiles)].sort((a, b) => a.localeCompare(b));
    if (rootOnly.length) problems.push(`${project}: root only: ${rootOnly.join(", ")}`);
    if (taskOnly.length) problems.push(`${project}: task only: ${taskOnly.join(", ")}`);
  }
  return problems;
}

export function auditTestCoverage({ files, projects, tasks }) {
  const tasksById = new Map(
    tasks
      .filter(({ command }) => command && command !== "<NONEXISTENT>")
      .map((task) => [
        task.taskId,
        {
          ...task,
          hashedFiles: new Set(
            Object.keys(task.inputs ?? {}).map((input) => path.posix.join(task.directory, input)),
          ),
        },
      ]),
  );
  const projectsByTask = new Map();
  const ownersByFile = new Map();
  const problems = [];

  for (const project of projects) {
    const { taskId, name } = project;
    if (projectsByTask.has(taskId)) problems.push(`${taskId}: multiple Vitest projects`);
    projectsByTask.set(taskId, project);

    const task = tasksById.get(taskId);
    if (!task) {
      problems.push(`${name}: missing executable Turbo task ${taskId}`);
    } else if (project.command && task.command !== project.command) {
      problems.push(`${taskId}: expected "${project.command}", found "${task.command}"`);
    }

    for (const file of new Set(project.files)) {
      const owners = ownersByFile.get(file) ?? [];
      owners.push(taskId);
      ownersByFile.set(file, owners);
    }
  }

  for (const taskId of tasksById.keys()) {
    if (!projectsByTask.has(taskId)) problems.push(`${taskId}: missing Vitest project`);
  }
  for (const file of new Set([...files, ...ownersByFile.keys()])) {
    const owners = ownersByFile.get(file) ?? [];
    if (owners.length !== 1) {
      problems.push(`${file}: expected one execution owner, found ${owners.length}`);
    } else if (!tasksById.get(owners[0])?.hashedFiles.has(file)) {
      problems.push(`${file}: missing from ${owners[0]} inputs`);
    }
  }
  return problems;
}
