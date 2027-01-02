use super::{
    AgentCommand, AttemptCommand, Command, ComputerCommand, DeviceCommand, DocumentCommand,
    ExplainerCommand, ProjectCommand, SpaceCommand, TaskCommand, TerminalCommand, WorkspaceCommand,
};
use crate::codes::{ErrorCode, ExitCode};
use crate::open_place::OpenFlags;
use crate::output::{CliError, OutputWriter};
use crate::{
    account, agent, api, attempt_report, computer, daemon, device, doctor, document, explainer,
    explainer_answer, inbox, project, task, terminal, terminal_attach, update, workbench,
    workspace,
};

pub(super) async fn run(command: Command, output: &mut OutputWriter<'_>) -> ExitCode {
    let is_workspace_command = matches!(
        command,
        Command::Workspace { .. }
            | Command::Task { .. }
            | Command::Document { .. }
            | Command::Project { .. }
    );
    let result = match command {
        Command::Login {
            token,
            token_stdin,
            no_browser,
        } => account::run_login(token, token_stdin, no_browser, output).await,
        Command::Whoami => account::run_whoami(output).await,
        Command::Logout => account::run_logout(output).await,
        Command::Computer { command } => match command {
            ComputerCommand::List => computer::run_list(output).await,
            ComputerCommand::View {
                computer: target,
                open,
                web,
            } => computer::run_view(target.as_deref(), open_flags(open, web), output).await,
            ComputerCommand::Rename {
                computer_or_name,
                name,
            } => computer::run_rename(&computer_or_name, name.as_deref(), output).await,
            ComputerCommand::Unlink {
                computer: target,
                yes,
            } => computer::run_computer_unlink(target.as_deref(), yes, output).await,
            ComputerCommand::Link {
                token,
                token_stdin,
                device_code,
                replace,
            } => computer::run_link(token, token_stdin, device_code, replace, output).await,
            ComputerCommand::Connect { computer } => computer::run_connect(&computer, output).await,
            ComputerCommand::Update { computer } => {
                computer::run_update_remote(&computer, output).await
            }
        },
        Command::Unlink { yes } => computer::run_unlink(yes, output).await,
        Command::Device { command } => match command {
            DeviceCommand::List { computer: target } => {
                device::run_device_list(target.as_deref(), output).await
            }
            DeviceCommand::Approve {
                device: target,
                yes,
                computer: comp,
            } => {
                device::run_device_change(
                    "approve",
                    target.as_deref(),
                    yes,
                    comp.as_deref(),
                    output,
                )
                .await
            }
            DeviceCommand::Revoke {
                device: target,
                yes,
                computer: comp,
            } => {
                device::run_device_change("revoke", target.as_deref(), yes, comp.as_deref(), output)
                    .await
            }
            DeviceCommand::Confirm {
                device: target,
                yes,
                computer: comp,
            } => {
                device::run_device_change(
                    "confirm",
                    target.as_deref(),
                    yes,
                    comp.as_deref(),
                    output,
                )
                .await
            }
            DeviceCommand::Deny {
                device: target,
                yes,
                computer: comp,
            } => {
                device::run_device_change("deny", target.as_deref(), yes, comp.as_deref(), output)
                    .await
            }
            DeviceCommand::Restore {
                device: target,
                yes,
                computer: comp,
            } => {
                device::run_device_change(
                    "restore",
                    target.as_deref(),
                    yes,
                    comp.as_deref(),
                    output,
                )
                .await
            }
            DeviceCommand::Approval { policy, yes } => {
                device::run_device_approval(&policy, yes, output).await
            }
        },
        Command::Update {
            bootstrap,
            bin_dir,
            computer,
        } => {
            return update::run_update(bootstrap, bin_dir, computer, output).await;
        }
        Command::Terminal { command } => {
            return match command {
                TerminalCommand::List { computer } => {
                    workbench::run_terminal_list(computer.as_deref(), output).await
                }
                TerminalCommand::Attach { reference } => {
                    terminal_attach::run_attach(reference.as_deref(), output).await
                }
                TerminalCommand::View {
                    reference,
                    open,
                    web,
                } => {
                    workbench::run_terminal_view(
                        reference.as_deref(),
                        open_flags(open, web),
                        output,
                    )
                    .await
                }
                TerminalCommand::Send { reference, text } => {
                    terminal::run_send(&reference, text, output).await
                }
                TerminalCommand::Exec { args } => terminal::run_exec(&args, output).await,
            };
        }
        Command::Space { command } => {
            return match command {
                SpaceCommand::List { computer } => {
                    workbench::run_space_list(computer.as_deref(), output).await
                }
                SpaceCommand::Open {
                    reference,
                    web,
                    print,
                } => {
                    workbench::run_space_open(
                        reference.as_deref(),
                        OpenFlags { web, print },
                        output,
                    )
                    .await
                }
            };
        }
        Command::Api { procedure, yes } => return api::run_api(&procedure, yes, output).await,
        Command::Workspace { command } => match command {
            WorkspaceCommand::List => workspace::run_list(output).await,
            WorkspaceCommand::Use {
                workspace_arg,
                workspace,
            } => workspace::run_use(workspace_arg.as_deref(), workspace.as_deref(), output).await,
            WorkspaceCommand::View {
                workspace_arg,
                workspace,
                web,
            } => {
                workspace::run_view(workspace_arg.as_deref(), workspace.as_deref(), web, output)
                    .await
            }
            WorkspaceCommand::Recovery {
                workspace_arg,
                workspace,
            } => {
                workspace::run_recovery(workspace_arg.as_deref().or(workspace.as_deref()), output)
                    .await
            }
            WorkspaceCommand::Unsent { discard, yes } => {
                workspace::run_unsent(discard, yes, output).await
            }
        },
        Command::Task { command } => command.run(output).await,
        Command::Document { command } => command.run(output).await,
        Command::Explainer { command } => return command.run(output).await,
        Command::Project { command } => command.run(output).await,
        Command::Attempt {
            command: AttemptCommand::Report(args),
        } => return attempt_report::run(args, output).await,
        Command::Agent { command } => return command.run(output).await,
        Command::Inbox { computer } => return inbox::run_inbox(computer.as_deref(), output).await,
        Command::Doctor { offline } => return doctor::run_doctor(offline, output).await,
        Command::Open { web, print } => {
            return daemon::run_open(OpenFlags { web, print }, output).await;
        }
        Command::Version
        | Command::Completion { .. }
        | Command::Overview
        | Command::Status
        | Command::Start
        | Command::Daemon { .. } => {
            return output.failure(&CliError::new(
                ErrorCode::Failed,
                "Could not dispatch the command.",
                "Check the command with sigo --help.",
            ));
        }
    };
    if is_workspace_command && result.is_ok() {
        workspace::announce_unsent(output).await;
    }
    output.finish(result)
}

/// What `--open` and `--web` ask a view command for; without either it prints.
fn open_flags(open: bool, web: bool) -> Option<OpenFlags> {
    (open || web).then_some(OpenFlags { web, print: false })
}

impl TaskCommand {
    async fn run(self, output: &mut OutputWriter<'_>) -> Result<(), CliError> {
        match self {
            TaskCommand::List { options } => task::run_list(options, output).await,
            TaskCommand::View {
                task: selector,
                workspace,
                web,
            } => task::run_view(selector.as_deref(), workspace.as_deref(), web, output).await,
            TaskCommand::Next { task, workspace } => {
                task::run_next(&task, workspace.as_deref(), output).await
            }
            TaskCommand::Start {
                task,
                workspace,
                via,
                take_over,
            } => {
                let options = task::TaskStartOptions {
                    workspace,
                    via,
                    take_over,
                };
                task::run_start(&task, &options, output).await
            }
            TaskCommand::Create { options } => task::run_create(*options, output).await,
            TaskCommand::Edit { task, options } => task::run_edit(task, *options, output).await,
            TaskCommand::Done { task, options } => task::run_done(task, options, output).await,
            TaskCommand::Comment {
                task: selector,
                options,
            } => task::run_comment(selector, options, output).await,
        }
    }
}

impl DocumentCommand {
    async fn run(self, output: &mut OutputWriter<'_>) -> Result<(), CliError> {
        match self {
            DocumentCommand::List { workspace } => {
                document::run_list(workspace.as_deref(), output).await
            }
            DocumentCommand::View {
                document: selector,
                workspace,
                web,
            } => document::run_view(selector.as_deref(), workspace.as_deref(), web, output).await,
            DocumentCommand::Create {
                title,
                workspace,
                no_wait,
                parent,
            } => {
                document::run_create(
                    title,
                    document::DocumentCreateOptions {
                        workspace,
                        no_wait,
                        parent,
                    },
                    output,
                )
                .await
            }
            DocumentCommand::Edit {
                document: selector,
                workspace,
                stdin,
            } => {
                document::run_edit(
                    &selector,
                    document::DocumentEditOptions { workspace, stdin },
                    output,
                )
                .await
            }
        }
    }
}

impl ExplainerCommand {
    async fn run(self, output: &mut OutputWriter<'_>) -> ExitCode {
        match self {
            ExplainerCommand::List => {
                crate::explainer_access::run(
                    sigo_protocol::conversations::v1::NativeExplainerAction::List,
                    None,
                    None,
                    None,
                    false,
                    output,
                )
                .await
            }
            ExplainerCommand::View { reference, version } => {
                crate::explainer_access::run(
                    sigo_protocol::conversations::v1::NativeExplainerAction::View,
                    Some(&reference),
                    version,
                    None,
                    false,
                    output,
                )
                .await
            }
            ExplainerCommand::Share {
                reference,
                workspace,
                public,
            } => {
                crate::explainer_access::run(
                    if public {
                        sigo_protocol::conversations::v1::NativeExplainerAction::Public
                    } else {
                        sigo_protocol::conversations::v1::NativeExplainerAction::Share
                    },
                    Some(&reference),
                    None,
                    workspace,
                    false,
                    output,
                )
                .await
            }
            ExplainerCommand::Delete { reference, yes } => {
                crate::explainer_access::run(
                    sigo_protocol::conversations::v1::NativeExplainerAction::Delete,
                    Some(&reference),
                    None,
                    None,
                    yes,
                    output,
                )
                .await
            }
            ExplainerCommand::Answer {
                needs_you,
                choices,
                checked,
                ..
            } => explainer_answer::run(needs_you, choices, checked, output).await,
            ExplainerCommand::Publish {
                file,
                source_note,
                source_files,
                source_commit,
                title,
                id,
            } => {
                explainer::run_publish(
                    &file,
                    source_note.as_deref(),
                    title.as_deref(),
                    id.as_deref(),
                    explainer::PublishSources {
                        files: &source_files,
                        commit: source_commit.as_deref(),
                    },
                    output,
                )
                .await
            }
        }
    }
}

impl ProjectCommand {
    async fn run(self, output: &mut OutputWriter<'_>) -> Result<(), CliError> {
        match self {
            ProjectCommand::Decision(args) => project::run_decision(args, output).await,
            ProjectCommand::Outcome(args) => project::run_outcome(args, output).await,
            ProjectCommand::Finish(args) => {
                project::run_lifecycle(args, project::Lifecycle::Finish, output).await
            }
            ProjectCommand::Pause(args) => {
                project::run_lifecycle(args, project::Lifecycle::Pause, output).await
            }
            ProjectCommand::Cancel(args) => {
                project::run_lifecycle(args, project::Lifecycle::Cancel, output).await
            }
            ProjectCommand::Reopen(args) => {
                project::run_lifecycle(args, project::Lifecycle::Reopen, output).await
            }
            ProjectCommand::Continue(args) => {
                project::run_lifecycle(args, project::Lifecycle::Continue, output).await
            }
            ProjectCommand::Evidence(args) => project::run_evidence(args, output).await,
            ProjectCommand::List { workspace } => {
                project::run_list(workspace.as_deref(), output).await
            }
            ProjectCommand::View {
                project: selector,
                workspace,
                web,
            } => project::run_view(selector.as_deref(), workspace.as_deref(), web, output).await,
            ProjectCommand::Create {
                name,
                workspace,
                no_wait,
                via,
                summary,
                icon,
                color,
                status,
                lead,
                target_date,
                repository,
            } => {
                project::run_create(
                    name,
                    project::ProjectFieldOptions {
                        workspace,
                        no_wait,
                        summary,
                        icon,
                        color,
                        status,
                        via,
                        lead,
                        target_date,
                        repository,
                    },
                    output,
                )
                .await
            }
            ProjectCommand::Edit {
                project: selector,
                workspace,
                no_wait,
                via,
                name,
                summary,
                icon,
                color,
                status,
                lead,
                target_date,
                repository,
            } => {
                project::run_edit(
                    &selector,
                    project::ProjectEditOptions {
                        fields: project::ProjectFieldOptions {
                            workspace,
                            no_wait,
                            summary,
                            icon,
                            color,
                            status,
                            via,
                            lead,
                            target_date,
                            repository,
                        },
                        name,
                    },
                    output,
                )
                .await
            }
            ProjectCommand::Delete {
                project: selector,
                workspace,
                no_wait,
                via,
                yes,
            } => {
                project::run_delete(
                    &selector,
                    workspace.as_deref(),
                    no_wait,
                    yes,
                    via.as_deref(),
                    output,
                )
                .await
            }
            ProjectCommand::Restore {
                project: selector,
                workspace,
                no_wait,
                via,
            } => {
                project::run_restore(
                    &selector,
                    workspace.as_deref(),
                    no_wait,
                    via.as_deref(),
                    output,
                )
                .await
            }
        }
    }
}

impl AgentCommand {
    async fn run(self, output: &mut OutputWriter<'_>) -> ExitCode {
        match self {
            AgentCommand::List { computer } => agent::run_list(computer.as_deref(), output).await,
            AgentCommand::View {
                agent: selector,
                computer,
                open,
                web,
            } => {
                agent::run_view(
                    selector.as_deref(),
                    computer.as_deref(),
                    open_flags(open, web),
                    output,
                )
                .await
            }
            AgentCommand::Reply {
                agent: selector,
                text_arg,
                computer,
                text,
                key,
            } => {
                agent::run_reply(
                    selector.as_deref(),
                    text_arg,
                    computer.as_deref(),
                    text,
                    key,
                    output,
                )
                .await
            }
            AgentCommand::Stop {
                agent: selector,
                computer,
                yes,
            } => agent::run_stop(selector.as_deref(), computer.as_deref(), yes, output).await,
            AgentCommand::Wait {
                agent: selector,
                computer,
                until,
                timeout,
            } => {
                agent::run_wait(
                    selector.as_deref(),
                    computer.as_deref(),
                    &until,
                    &timeout,
                    output,
                )
                .await
            }
        }
    }
}
