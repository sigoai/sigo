use clap::error::{ContextKind, ContextValue, ErrorKind};
use clap::{ColorChoice, CommandFactory, Parser, Subcommand};
use serde::Serialize;
use sigo_types::secret::SecretString;

use crate::ProcessCommandRunner;
use crate::codes::{ErrorCode, ExitCode};
use crate::completion_scripts::{self, CompletionShell};
use crate::daemon::DaemonServiceAction;
use crate::open_place::OpenFlags;
use crate::output::{CliError, OutputWriter};
use crate::{
    account, agent, api, attempt_report, computer, daemon, device, doctor, document, explainer,
    explainer_answer, inbox, project, status, task, terminal, terminal_attach, update, version,
    workbench, workspace,
};

#[derive(Debug, Parser)]
#[command(
    name = "sigo",
    about = "Sigo CLI",
    long_about = "Run any command with --json to get versioned output. Run sigo without arguments for a local overview.",
    disable_help_subcommand = true,
    disable_version_flag = true
)]
struct Cli {
    /// Emit single-line versioned JSON output on stdout.
    #[arg(long, global = true)]
    json: bool,

    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Sign in to your Sigo account.
    Login {
        #[arg(long)]
        token: Option<SecretString>,
        #[arg(long)]
        token_stdin: bool,
        #[arg(long)]
        no_browser: bool,
    },
    /// Show the effective Sigo account.
    Whoami,
    /// Clear the stored Sigo account credential.
    Logout,
    /// Read and control Terminals across Computers.
    Terminal {
        #[command(subcommand)]
        command: TerminalCommand,
    },
    /// List and open Spaces across Computers.
    Space {
        #[command(subcommand)]
        command: SpaceCommand,
    },
    /// Browse Workspaces and select a default.
    Workspace {
        #[command(subcommand)]
        command: WorkspaceCommand,
    },
    /// Read and write Workspace Tasks.
    Task {
        #[command(subcommand)]
        command: TaskCommand,
    },
    /// Read and edit Workspace Documents.
    Document {
        #[command(subcommand)]
        command: DocumentCommand,
    },
    /// Publish and discuss private Explainers.
    Explainer {
        #[command(subcommand)]
        command: ExplainerCommand,
    },
    /// Read and write Workspace Projects.
    Project {
        #[command(subcommand)]
        command: ProjectCommand,
    },
    /// Follow and answer agents.
    Agent {
        #[command(subcommand)]
        command: AgentCommand,
    },
    /// Report on work that Sigo gave to a coding agent.
    Attempt {
        #[command(subcommand)]
        command: AttemptCommand,
    },
    /// Call a typed native procedure with JSON input on stdin.
    Api {
        procedure: String,
        #[arg(long)]
        yes: bool,
    },
    /// List agents that need you across Computers.
    Inbox {
        #[arg(long)]
        computer: Option<String>,
    },
    /// Manage Computers linked to your account.
    Computer {
        #[command(subcommand)]
        command: ComputerCommand,
    },
    /// Unlink this computer from its account.
    #[command(hide = true)]
    Unlink {
        #[arg(long)]
        yes: bool,
    },
    /// Show the computer's account link and Host daemon status.
    Status,
    /// Diagnose the Host daemon and this computer's connections.
    Doctor {
        #[arg(long)]
        offline: bool,
    },
    /// Print this Sigo build's version.
    Version,
    /// Verify and install the current signed Sigo release.
    Update {
        #[arg(long)]
        bootstrap: bool,
        #[arg(long)]
        install_command: bool,
        #[arg(long)]
        bin_dir: Option<String>,
        #[arg(long)]
        computer: Option<String>,
    },
    /// Print a shell completion script.
    Completion {
        /// Shell name.
        shell: CompletionShell,
    },
    /// Show the local computer using cached state.
    #[command(hide = true)]
    Overview,
    /// Open Sigo Desktop, or Sigo in the browser where Desktop is not installed.
    Open {
        /// Always use the browser.
        #[arg(long)]
        web: bool,
        /// Print the link instead of opening it.
        #[arg(long)]
        print: bool,
    },
    /// Manage the local Host daemon.
    Daemon {
        #[command(subcommand)]
        command: DaemonCommand,
    },
    /// Start the Host daemon in the foreground.
    #[command(hide = true)]
    Start,
    /// Manage devices that can access this computer.
    Device {
        #[command(subcommand)]
        command: DeviceCommand,
    },
}

#[derive(Debug, Subcommand)]
enum DaemonCommand {
    /// Start the Host daemon in the foreground.
    Run,
    /// Register and start the Host daemon as a user service.
    Install,
    /// Stop and remove the Host daemon user service.
    Uninstall,
    /// Start the installed Host daemon service.
    Start,
    /// Stop the installed Host daemon service.
    Stop,
    /// Restart the installed Host daemon service.
    Restart,
    /// Show the Host daemon service status.
    Status,
    /// Show the latest Host daemon service logs.
    Logs,
}

#[derive(Debug, Subcommand)]
enum ComputerCommand {
    /// List Computers linked to your account and their online status.
    List,
    /// Show the account link and online status of a Computer, or open it.
    View {
        computer: Option<String>,
        /// Open it in Sigo Desktop, or in the browser where Desktop is not installed.
        #[arg(long)]
        open: bool,
        /// Open it in the browser.
        #[arg(long)]
        web: bool,
    },
    /// Connect to another Computer through the Relay.
    Connect { computer: String },
    /// Request a signed runtime update on another Computer.
    Update { computer: String },
    /// Rename this Computer, or pass a Computer reference followed by its new name.
    Rename {
        computer_or_name: String,
        name: Option<String>,
    },
    /// Unlink a Computer from your account.
    Unlink {
        computer: Option<String>,
        #[arg(long)]
        yes: bool,
    },
    /// Link this computer to an account.
    Link {
        #[arg(long)]
        token: Option<SecretString>,
        #[arg(long)]
        token_stdin: bool,
        #[arg(long)]
        device_code: bool,
        /// Replace the running Sigo that is already linked as this computer.
        #[arg(long)]
        replace: bool,
    },
}

#[derive(Debug, Subcommand)]
enum DeviceCommand {
    /// List trusted devices, pending requests, and revoked devices.
    List {
        #[arg(long)]
        computer: Option<String>,
    },
    /// Confirm a trusted device.
    Confirm {
        device: Option<String>,
        #[arg(long)]
        yes: bool,
        #[arg(long)]
        computer: Option<String>,
    },
    /// End this device's access and active sessions.
    Revoke {
        device: Option<String>,
        #[arg(long)]
        yes: bool,
        #[arg(long)]
        computer: Option<String>,
    },
    /// Allow a revoked or denied device to connect again.
    Restore {
        device: Option<String>,
        #[arg(long)]
        yes: bool,
        #[arg(long)]
        computer: Option<String>,
    },
    /// Approve a pending device after matching its verification code.
    Approve {
        device: Option<String>,
        #[arg(long)]
        yes: bool,
        #[arg(long)]
        computer: Option<String>,
    },
    /// Deny a pending device and prevent it from connecting again.
    Deny {
        device: Option<String>,
        #[arg(long)]
        yes: bool,
        #[arg(long)]
        computer: Option<String>,
    },
    /// Set whether new devices require approval.
    Approval {
        policy: String,
        #[arg(long)]
        yes: bool,
    },
}

#[derive(Debug, Subcommand)]
enum TerminalCommand {
    /// List Terminals, including Remote machines.
    List {
        #[arg(long)]
        computer: Option<String>,
    },
    /// Attach to a Terminal. Type to take control.
    Attach { reference: Option<String> },
    /// Print the current Terminal screen, or open it.
    View {
        reference: Option<String>,
        /// Open it in Sigo Desktop, or in the browser where Desktop is not installed.
        #[arg(long)]
        open: bool,
        /// Open it in the browser.
        #[arg(long)]
        web: bool,
    },
    /// Send exact text to a Terminal.
    Send { reference: String, text: String },
    /// Execute a program in a Terminal's working directory.
    Exec {
        #[arg(required = true, num_args = 2.., trailing_var_arg = true, allow_hyphen_values = true)]
        args: Vec<String>,
    },
}

#[derive(Debug, Subcommand)]
enum SpaceCommand {
    /// List Spaces, including Remote machines.
    List {
        #[arg(long)]
        computer: Option<String>,
    },
    /// Open a Space in Sigo Desktop, or in the browser where Desktop is not installed.
    Open {
        reference: Option<String>,
        /// Always use the browser.
        #[arg(long)]
        web: bool,
        /// Print the link instead of opening it.
        #[arg(long)]
        print: bool,
    },
}

#[derive(Debug, Subcommand)]
enum AgentCommand {
    /// List agents and their latest state.
    List {
        #[arg(long)]
        computer: Option<String>,
    },
    /// Show an agent's state and current Request, or open it.
    View {
        agent: Option<String>,
        #[arg(long)]
        computer: Option<String>,
        /// Open it in Sigo Desktop, or in the browser where Desktop is not installed.
        #[arg(long)]
        open: bool,
        /// Open it in the browser.
        #[arg(long)]
        web: bool,
    },
    /// Answer an agent's current Request.
    Reply {
        agent: Option<String>,
        text_arg: Option<String>,
        #[arg(long)]
        computer: Option<String>,
        #[arg(long)]
        text: Option<String>,
        #[arg(long)]
        key: Option<String>,
    },
    /// Stop an agent's current turn.
    Stop {
        agent: Option<String>,
        #[arg(long)]
        computer: Option<String>,
        #[arg(long)]
        yes: bool,
    },
    /// Follow an agent until it reports Done.
    Wait {
        agent: Option<String>,
        #[arg(long)]
        computer: Option<String>,
        #[arg(long)]
        until: String,
        #[arg(long, default_value = "300")]
        timeout: String,
    },
}

#[derive(Debug, Subcommand)]
enum WorkspaceCommand {
    /// List Workspaces from the local replica.
    List,
    /// Save the default Workspace.
    Use {
        workspace_arg: Option<String>,
        #[arg(long)]
        workspace: Option<String>,
    },
    /// Show Workspace details from the local replica.
    View {
        workspace_arg: Option<String>,
        #[arg(long)]
        workspace: Option<String>,
        #[arg(long)]
        web: bool,
    },
}

#[derive(Debug, Subcommand)]
enum TaskCommand {
    /// List Tasks from the local replica.
    List {
        #[arg(long)]
        workspace: Option<String>,
        #[arg(long)]
        status: Option<String>,
        #[arg(long)]
        priority: Option<String>,
        #[arg(long)]
        owner: Option<String>,
        #[arg(long)]
        search: Option<String>,
    },
    /// Show a Task by its number, such as PAY-41.
    View {
        task: Option<String>,
        #[arg(long)]
        workspace: Option<String>,
        #[arg(long)]
        web: bool,
    },
    /// Create a Task in a Workspace.
    Create {
        title: String,
        #[arg(long)]
        workspace: Option<String>,
        #[arg(long)]
        no_wait: bool,
        #[arg(long)]
        status: Option<String>,
        #[arg(long)]
        priority: Option<String>,
        #[arg(long)]
        owner: Option<String>,
        #[arg(long)]
        due_date: Option<String>,
    },
    /// Edit Task fields.
    Edit {
        task: String,
        #[arg(long)]
        workspace: Option<String>,
        #[arg(long)]
        no_wait: bool,
        #[arg(long)]
        title: Option<String>,
        #[arg(long)]
        status: Option<String>,
        #[arg(long)]
        priority: Option<String>,
        #[arg(long)]
        owner: Option<String>,
        #[arg(long)]
        due_date: Option<String>,
    },
    /// Move a Task to the status that holds the accepted role.
    #[command(alias = "close")]
    Done {
        task: String,
        #[arg(long)]
        workspace: Option<String>,
        #[arg(long)]
        no_wait: bool,
    },
    /// Post a comment on a Task.
    Comment {
        task: String,
        text: String,
        #[arg(long)]
        workspace: Option<String>,
        #[arg(long)]
        no_wait: bool,
    },
}

#[derive(Debug, Subcommand)]
enum DocumentCommand {
    /// List Documents in a Workspace.
    List {
        #[arg(long)]
        workspace: Option<String>,
    },
    /// Print a Document as Markdown.
    View {
        document: Option<String>,
        #[arg(long)]
        workspace: Option<String>,
        #[arg(long)]
        web: bool,
    },
    /// Create an empty Document.
    Create {
        title: String,
        #[arg(long)]
        workspace: Option<String>,
        #[arg(long)]
        no_wait: bool,
        #[arg(long)]
        parent: Option<String>,
    },
    /// Edit the Document in your editor or read Markdown from standard input.
    Edit {
        document: String,
        #[arg(long)]
        workspace: Option<String>,
        #[arg(long)]
        stdin: bool,
    },
}

#[derive(Debug, Subcommand)]
enum ExplainerCommand {
    /// List the Explainers in your Account.
    List,
    /// Read an Explainer by its ID or Sigo link.
    View {
        reference: String,
        #[arg(long)]
        version: Option<u32>,
    },
    /// Share an Explainer with a Workspace or request a public review.
    Share {
        reference: String,
        #[arg(long, required_unless_present = "public", conflicts_with = "public")]
        workspace: Option<String>,
        #[arg(long)]
        public: bool,
    },
    /// Delete an Explainer. It can be restored for 30 days.
    Delete {
        reference: String,
        #[arg(long)]
        yes: bool,
    },

    /// Submit an explicit answer or clarifying question from the assigned follow-up agent terminal.
    Answer {
        /// Read the answer or clarifying question from standard input.
        #[arg(long, required = true)]
        stdin: bool,
        /// Ask the owner a clarifying question instead of finishing the follow-up.
        #[arg(long, alias = "clarify")]
        needs_you: bool,
        /// Optional quick-reply choice label when asking the owner a clarifying question (up to 4).
        #[arg(long = "choice", value_name = "LABEL", requires = "needs_you")]
        choices: Vec<String>,
        /// Confirm that the Explainer still holds against current code without changes.
        #[arg(long, alias = "verified", conflicts_with = "needs_you")]
        checked: bool,
    },
    /// Publish a self-contained HTML file to your private Explainer list.
    Publish {
        /// Path to the UTF-8 HTML file, up to 16 MiB.
        file: std::path::PathBuf,
        /// Required note on what you relied on, ruled out, and were unsure about.
        #[arg(long)]
        source_note: Option<String>,
        /// Repository-relative file the Explainer relies on. Repeat for each file.
        #[arg(long = "source-file", value_name = "PATH")]
        source_files: Vec<String>,
        /// Full Git commit ID the agent read. Defaults to HEAD in the source checkout.
        #[arg(long, requires = "source_files")]
        source_commit: Option<String>,
        /// Title for the Explainer. Defaults to the file name without its extension.
        #[arg(long)]
        title: Option<String>,
        /// ID of an existing Explainer to update.
        #[arg(long)]
        id: Option<String>,
    },
}

#[derive(Debug, Subcommand)]
enum ProjectCommand {
    /// List Projects from the local replica.
    List {
        #[arg(long)]
        workspace: Option<String>,
    },
    /// Show a Project and its Markdown brief.
    View {
        project: Option<String>,
        #[arg(long)]
        workspace: Option<String>,
        #[arg(long)]
        web: bool,
    },
    /// Create a Project in a Workspace.
    Create {
        name: String,
        #[arg(long)]
        workspace: Option<String>,
        #[arg(long)]
        no_wait: bool,
        #[arg(long)]
        summary: Option<String>,
        #[arg(long)]
        icon: Option<String>,
        #[arg(long)]
        color: Option<String>,
        #[arg(long)]
        status: Option<String>,
        #[arg(long)]
        lead: Option<String>,
        #[arg(long)]
        target_date: Option<String>,
        #[arg(long)]
        repository: Option<String>,
    },
    /// Edit a Project's metadata.
    Edit {
        project: String,
        #[arg(long)]
        workspace: Option<String>,
        #[arg(long)]
        no_wait: bool,
        #[arg(long)]
        name: Option<String>,
        #[arg(long)]
        summary: Option<String>,
        #[arg(long)]
        icon: Option<String>,
        #[arg(long)]
        color: Option<String>,
        #[arg(long)]
        status: Option<String>,
        #[arg(long)]
        lead: Option<String>,
        #[arg(long)]
        target_date: Option<String>,
        #[arg(long)]
        repository: Option<String>,
    },
    /// Delete a Project. It can be restored for 30 days.
    Delete {
        project: String,
        #[arg(long)]
        workspace: Option<String>,
        #[arg(long)]
        no_wait: bool,
        #[arg(long)]
        yes: bool,
    },
    /// Restore a deleted Project.
    Restore {
        project: String,
        #[arg(long)]
        workspace: Option<String>,
        #[arg(long)]
        no_wait: bool,
    },
}

#[derive(Debug, Subcommand)]
enum AttemptCommand {
    /// Tell Sigo that you finished the Task it gave you, or that you cannot finish it.
    #[command(long_about = attempt_report::LONG_HELP)]
    Report(attempt_report::ReportArgs),
}

#[derive(Serialize)]
struct HelpRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    text: &'a str,
}

/// Normalize arguments before passing to clap: extract `--json` before `--`,
/// rewrite `sigo help` to `sigo --help`, and alias `sigo devices` to `sigo device`.
pub fn preprocess_args(raw: &[String]) -> (bool, Vec<String>) {
    let separator = raw.iter().position(|arg| arg == "--");
    let (before_sep, after_sep) = match separator {
        Some(idx) => raw.split_at_checked(idx).unwrap_or((raw, &[])),
        None => (raw, &[][..]),
    };

    let json = before_sep.iter().any(|arg| arg == "--json");
    let mut normalized: Vec<String> = Vec::with_capacity(raw.len() + 2);
    normalized.push("sigo".to_owned());

    let mut filtered: Vec<String> = before_sep
        .iter()
        .filter(|arg| arg.as_str() != "--json")
        .cloned()
        .collect();

    let second_is_link = filtered.get(1).is_some_and(|second| second == "link");
    match filtered.first_mut() {
        None => filtered.push("overview".to_owned()),
        Some(first) if first == "help" => "--help".clone_into(first),
        Some(first) if first == "device" || first == "devices" => {
            "device".clone_into(first);
            if filtered.len() == 1 {
                filtered.push("list".to_owned());
            }
        }
        Some(first) if first == "login" || (first == "computer" && second_is_link) => {
            for idx in 1..filtered.len() {
                let next_is_value = filtered
                    .get(idx + 1)
                    .is_some_and(|next| !next.starts_with('-'));
                let Some(flag) = filtered.get_mut(idx) else {
                    break;
                };
                if flag == "--token=" || (flag == "--token" && !next_is_value) {
                    "--token-stdin".clone_into(flag);
                }
            }
        }
        Some(_) => {}
    }

    for arg in filtered {
        normalized.push(arg);
    }
    for arg in after_sep {
        normalized.push(arg.clone());
    }

    (json, normalized)
}

pub fn dispatch(
    args: &[String],
    output: &mut OutputWriter<'_>,
    runner: &dyn ProcessCommandRunner,
) -> ExitCode {
    let color = if output.no_color() || output.is_json() {
        ColorChoice::Never
    } else {
        ColorChoice::Auto
    };

    let cmd = Cli::command().color(color);
    let matches = match cmd.try_get_matches_from(args) {
        Ok(matches) => matches,
        Err(err) => {
            if err.use_stderr()
                && let Some(error) = attempt_report::unreadable(args, &err)
            {
                return output.failure(&error);
            }
            return handle_clap_error(&err, output);
        }
    };

    let parsed = match <Cli as clap::FromArgMatches>::from_arg_matches(&matches) {
        Ok(cli) => cli,
        Err(err) => return handle_clap_error(&err, output),
    };

    match parsed.command.unwrap_or(Command::Overview) {
        Command::Login {
            token,
            token_stdin,
            no_browser,
        } => account::run_login(token, token_stdin, no_browser, output),
        Command::Whoami => account::run_whoami(output),
        Command::Logout => account::run_logout(output),
        Command::Computer { command } => match command {
            ComputerCommand::List => computer::run_list(output),
            ComputerCommand::View {
                computer: target,
                open,
                web,
            } => computer::run_view(target.as_deref(), open_flags(open, web), output),
            ComputerCommand::Rename {
                computer_or_name,
                name,
            } => computer::run_rename(&computer_or_name, name.as_deref(), output),
            ComputerCommand::Unlink {
                computer: target,
                yes,
            } => computer::run_computer_unlink(target.as_deref(), yes, output),
            ComputerCommand::Link {
                token,
                token_stdin,
                device_code,
                replace,
            } => computer::run_link(token, token_stdin, device_code, replace, output),
            ComputerCommand::Connect { computer } => computer::run_connect(&computer, output),
            ComputerCommand::Update { computer } => computer::run_update_remote(&computer, output),
        },
        Command::Unlink { yes } => computer::run_unlink(yes, output),
        Command::Device { command } => match command {
            DeviceCommand::List { computer: target } => {
                device::run_device_list(target.as_deref(), output)
            }
            DeviceCommand::Approve {
                device: target,
                yes,
                computer: comp,
            } => device::run_device_change(
                "approve",
                target.as_deref(),
                yes,
                comp.as_deref(),
                output,
            ),
            DeviceCommand::Revoke {
                device: target,
                yes,
                computer: comp,
            } => {
                device::run_device_change("revoke", target.as_deref(), yes, comp.as_deref(), output)
            }
            DeviceCommand::Confirm {
                device: target,
                yes,
                computer: comp,
            } => device::run_device_change(
                "confirm",
                target.as_deref(),
                yes,
                comp.as_deref(),
                output,
            ),
            DeviceCommand::Deny {
                device: target,
                yes,
                computer: comp,
            } => device::run_device_change("deny", target.as_deref(), yes, comp.as_deref(), output),
            DeviceCommand::Restore {
                device: target,
                yes,
                computer: comp,
            } => device::run_device_change(
                "restore",
                target.as_deref(),
                yes,
                comp.as_deref(),
                output,
            ),
            DeviceCommand::Approval { policy, yes } => {
                device::run_device_approval(&policy, yes, output)
            }
        },
        Command::Version => {
            version::run(output);
            ExitCode::Success
        }
        Command::Update {
            bootstrap,
            install_command,
            bin_dir,
            computer,
        } => update::run_update(bootstrap, install_command, bin_dir, computer, output),
        Command::Completion { shell } => {
            completion_scripts::run(shell, output);
            ExitCode::Success
        }
        Command::Terminal { command } => match command {
            TerminalCommand::List { computer } => {
                workbench::run_terminal_list(computer.as_deref(), output)
            }
            TerminalCommand::Attach { reference } => {
                terminal_attach::run_attach(reference.as_deref(), output)
            }
            TerminalCommand::View {
                reference,
                open,
                web,
            } => workbench::run_terminal_view(reference.as_deref(), open_flags(open, web), output),
            TerminalCommand::Send { reference, text } => {
                terminal::run_send(&reference, text, output)
            }
            TerminalCommand::Exec { args } => terminal::run_exec(&args, output),
        },
        Command::Space { command } => match command {
            SpaceCommand::List { computer } => {
                workbench::run_space_list(computer.as_deref(), output)
            }
            SpaceCommand::Open {
                reference,
                web,
                print,
            } => workbench::run_space_open(reference.as_deref(), OpenFlags { web, print }, output),
        },
        Command::Api { procedure, yes } => api::run_api(&procedure, yes, output),
        Command::Workspace { command } => match command {
            WorkspaceCommand::List => workspace::run_list(output),
            WorkspaceCommand::Use {
                workspace_arg,
                workspace,
            } => workspace::run_use(workspace_arg.as_deref(), workspace.as_deref(), output),
            WorkspaceCommand::View {
                workspace_arg,
                workspace,
                web,
            } => workspace::run_view(workspace_arg.as_deref(), workspace.as_deref(), web, output),
        },
        Command::Task { command } => match command {
            TaskCommand::List {
                workspace,
                status,
                priority,
                owner,
                search,
            } => task::run_list(
                task::TaskListOptions {
                    workspace,
                    status,
                    priority,
                    owner,
                    search,
                },
                output,
            ),
            TaskCommand::View {
                task: selector,
                workspace,
                web,
            } => task::run_view(selector.as_deref(), workspace.as_deref(), web, output),
            TaskCommand::Create {
                title,
                workspace,
                no_wait,
                status,
                priority,
                owner,
                due_date,
            } => task::run_create(
                title,
                task::TaskCreateOptions {
                    workspace,
                    no_wait,
                    status,
                    priority,
                    owner,
                    due_date,
                },
                output,
            ),
            TaskCommand::Edit {
                task: selector,
                workspace,
                no_wait,
                title,
                status,
                priority,
                owner,
                due_date,
            } => task::run_edit(
                selector,
                task::TaskEditOptions {
                    workspace,
                    no_wait,
                    title,
                    status,
                    priority,
                    owner,
                    due_date,
                },
                output,
            ),
            TaskCommand::Done {
                task: selector,
                workspace,
                no_wait,
            } => task::run_done(selector, workspace.as_deref(), no_wait, output),
            TaskCommand::Comment {
                task: selector,
                text,
                workspace,
                no_wait,
            } => task::run_comment(selector, text, workspace.as_deref(), no_wait, output),
        },
        Command::Document { command } => match command {
            DocumentCommand::List { workspace } => document::run_list(workspace.as_deref(), output),
            DocumentCommand::View {
                document: selector,
                workspace,
                web,
            } => document::run_view(selector.as_deref(), workspace.as_deref(), web, output),
            DocumentCommand::Create {
                title,
                workspace,
                no_wait,
                parent,
            } => document::run_create(
                title,
                document::DocumentCreateOptions {
                    workspace,
                    no_wait,
                    parent,
                },
                output,
            ),
            DocumentCommand::Edit {
                document: selector,
                workspace,
                stdin,
            } => document::run_edit(
                &selector,
                document::DocumentEditOptions { workspace, stdin },
                output,
            ),
        },
        Command::Explainer { command } => match command {
            ExplainerCommand::List => crate::explainer_access::run(
                sigo_protocol::conversations::v1::NativeExplainerAction::List,
                None,
                None,
                None,
                false,
                output,
            ),
            ExplainerCommand::View { reference, version } => crate::explainer_access::run(
                sigo_protocol::conversations::v1::NativeExplainerAction::View,
                Some(&reference),
                version,
                None,
                false,
                output,
            ),
            ExplainerCommand::Share {
                reference,
                workspace,
                public,
            } => crate::explainer_access::run(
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
            ),
            ExplainerCommand::Delete { reference, yes } => crate::explainer_access::run(
                sigo_protocol::conversations::v1::NativeExplainerAction::Delete,
                Some(&reference),
                None,
                None,
                yes,
                output,
            ),
            ExplainerCommand::Answer {
                needs_you,
                choices,
                checked,
                ..
            } => explainer_answer::run(needs_you, choices, checked, output),
            ExplainerCommand::Publish {
                file,
                source_note,
                source_files,
                source_commit,
                title,
                id,
            } => explainer::run_publish(
                &file,
                source_note.as_deref(),
                title.as_deref(),
                id.as_deref(),
                explainer::PublishSources {
                    files: &source_files,
                    commit: source_commit.as_deref(),
                },
                output,
            ),
        },
        Command::Project { command } => match command {
            ProjectCommand::List { workspace } => project::run_list(workspace.as_deref(), output),
            ProjectCommand::View {
                project: selector,
                workspace,
                web,
            } => project::run_view(selector.as_deref(), workspace.as_deref(), web, output),
            ProjectCommand::Create {
                name,
                workspace,
                no_wait,
                summary,
                icon,
                color,
                status,
                lead,
                target_date,
                repository,
            } => project::run_create(
                name,
                project::ProjectFieldOptions {
                    workspace,
                    no_wait,
                    summary,
                    icon,
                    color,
                    status,
                    lead,
                    target_date,
                    repository,
                },
                output,
            ),
            ProjectCommand::Edit {
                project: selector,
                workspace,
                no_wait,
                name,
                summary,
                icon,
                color,
                status,
                lead,
                target_date,
                repository,
            } => project::run_edit(
                &selector,
                project::ProjectEditOptions {
                    fields: project::ProjectFieldOptions {
                        workspace,
                        no_wait,
                        summary,
                        icon,
                        color,
                        status,
                        lead,
                        target_date,
                        repository,
                    },
                    name,
                },
                output,
            ),
            ProjectCommand::Delete {
                project: selector,
                workspace,
                no_wait,
                yes,
            } => project::run_delete(&selector, workspace.as_deref(), no_wait, yes, output),
            ProjectCommand::Restore {
                project: selector,
                workspace,
                no_wait,
            } => project::run_restore(&selector, workspace.as_deref(), no_wait, output),
        },
        Command::Attempt {
            command: AttemptCommand::Report(args),
        } => attempt_report::run(args, output),
        Command::Agent { command } => match command {
            AgentCommand::List { computer } => agent::run_list(computer.as_deref(), output),
            AgentCommand::View {
                agent: selector,
                computer,
                open,
                web,
            } => agent::run_view(
                selector.as_deref(),
                computer.as_deref(),
                open_flags(open, web),
                output,
            ),
            AgentCommand::Reply {
                agent: selector,
                text_arg,
                computer,
                text,
                key,
            } => agent::run_reply(
                selector.as_deref(),
                text_arg,
                computer.as_deref(),
                text,
                key,
                output,
            ),
            AgentCommand::Stop {
                agent: selector,
                computer,
                yes,
            } => agent::run_stop(selector.as_deref(), computer.as_deref(), yes, output),
            AgentCommand::Wait {
                agent: selector,
                computer,
                until,
                timeout,
            } => agent::run_wait(
                selector.as_deref(),
                computer.as_deref(),
                &until,
                &timeout,
                output,
            ),
        },
        Command::Inbox { computer } => inbox::run_inbox(computer.as_deref(), output),
        Command::Status => status::run_status(output),
        Command::Doctor { offline } => doctor::run_doctor(offline, output),
        Command::Overview => {
            status::run_overview(output);
            ExitCode::Success
        }
        Command::Open { web, print } => daemon::run_open(OpenFlags { web, print }, output),
        Command::Start => runner.run_foreground(output),
        Command::Daemon { command } => match command {
            DaemonCommand::Run => runner.run_foreground(output),
            DaemonCommand::Install => {
                daemon::run_service_action(DaemonServiceAction::Install, output)
            }
            DaemonCommand::Uninstall => {
                daemon::run_service_action(DaemonServiceAction::Uninstall, output)
            }
            DaemonCommand::Start => daemon::run_service_action(DaemonServiceAction::Start, output),
            DaemonCommand::Stop => daemon::run_service_action(DaemonServiceAction::Stop, output),
            DaemonCommand::Restart => {
                daemon::run_service_action(DaemonServiceAction::Restart, output)
            }
            DaemonCommand::Status => {
                daemon::run_service_action(DaemonServiceAction::Status, output)
            }
            DaemonCommand::Logs => daemon::run_service_action(DaemonServiceAction::Logs, output),
        },
    }
}

/// What `--open` and `--web` ask a view command for; without either it prints.
fn open_flags(open: bool, web: bool) -> Option<OpenFlags> {
    (open || web).then_some(OpenFlags { web, print: false })
}

fn handle_clap_error(err: &clap::Error, output: &mut OutputWriter<'_>) -> ExitCode {
    match err.kind() {
        ErrorKind::DisplayHelp | ErrorKind::DisplayHelpOnMissingArgumentOrSubcommand => {
            let rendered = err.render().to_string();
            let trimmed = rendered.trim_end();
            output.result(
                &HelpRecord {
                    record_type: "help",
                    text: trimmed,
                },
                &rendered,
            );
            ExitCode::Success
        }
        ErrorKind::InvalidSubcommand => {
            let invalid = err
                .get(ContextKind::InvalidSubcommand)
                .map(ToString::to_string)
                .unwrap_or_default();
            let suggestions: Vec<String> = match err.get(ContextKind::SuggestedSubcommand) {
                Some(ContextValue::Strings(list)) => list.clone(),
                Some(ContextValue::String(item)) => vec![item.clone()],
                _ => Vec::new(),
            }
            .into_iter()
            .filter(|name| !matches!(name.as_str(), "start" | "unlink" | "overview"))
            .collect();
            let message = if suggestions.is_empty() {
                format!("Unknown command: {invalid}.")
            } else {
                format!(
                    "Unknown command: {invalid}. Did you mean {}?",
                    suggestions.join(" or ")
                )
            };
            output.failure(&CliError::new(ErrorCode::Usage, message, "sigo --help"))
        }
        _ => {
            let rendered = err.render().to_string();
            let first_line = rendered
                .lines()
                .next()
                .unwrap_or("Invalid arguments.")
                .trim_start_matches("error: ")
                .trim();
            output.failure(&CliError::new(ErrorCode::Usage, first_line, "sigo --help"))
        }
    }
}
