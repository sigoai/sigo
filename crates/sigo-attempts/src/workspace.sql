CREATE TABLE attempt_workspace_tasks (
    task_id TEXT PRIMARY KEY REFERENCES attempt_work(task_id) ON DELETE CASCADE,
    service TEXT NOT NULL,
    account_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    remote_task_id TEXT NOT NULL,
    environment_id TEXT NOT NULL,
    UNIQUE(service, account_id, workspace_id, remote_task_id)
);

CREATE TABLE attempt_workspace_requirements (
    task_id TEXT NOT NULL REFERENCES attempt_workspace_tasks(task_id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    summary TEXT,
    PRIMARY KEY(task_id, version)
);

CREATE TABLE attempt_workspace_writes (
    position INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL REFERENCES attempt_workspace_tasks(task_id),
    mutation_id TEXT NOT NULL UNIQUE,
    mutation TEXT NOT NULL,
    payload TEXT NOT NULL
);
