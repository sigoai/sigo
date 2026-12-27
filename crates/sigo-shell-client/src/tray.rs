//! Pure menu policy for the Desktop tray (DF-06).

/// A row that Rust runs by itself. TSX runs the others, which open something in the window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayCommand {
    Open,
    TurnOff,
    TurnOn,
    Reconnect,
    Quit,
}

impl TrayCommand {
    pub fn parse(selection: &str) -> Option<Self> {
        Some(match selection {
            "Open Sigo" | "open-sigo" => Self::Open,
            "Turn off on this computer" | "turn-off" => Self::TurnOff,
            "Turn on" | "turn-on" => Self::TurnOn,
            "Reconnect" | "reconnect" => Self::Reconnect,
            "Quit Sigo" | "quit-sigo" => Self::Quit,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayStatus {
    Starting,
    Updating,
    TurnedOff,
    StartFailed,
    UpdateFailed,
    Blocked,
    UpdateDesktop,
    Unreachable,
    Running,
}

impl TrayStatus {
    pub const fn opens_workbench(self) -> bool {
        matches!(self, Self::Running | Self::Unreachable)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayAction {
    None,
    OpenWindow,
    TurnOff,
    TurnOn,
    Reconnect,
    SignIn,
    NewAgent,
    Quit,
}

pub struct TrayRow {
    pub id: &'static str,
    pub label: &'static str,
    pub action: TrayAction,
}

fn item(id: &'static str, label: &'static str, action: TrayAction) -> TrayRow {
    TrayRow { id, label, action }
}

/// The first line, and the one step that belongs to it.
fn head(service: TrayStatus, signed_in: bool) -> (&'static str, Option<TrayRow>) {
    match service {
        TrayStatus::Starting => ("Starting\u{2026}", None),
        TrayStatus::Updating => ("Updating\u{2026}", None),
        TrayStatus::TurnedOff => (
            "Sigo is turned off on this computer",
            Some(item("turn-on", "Turn on", TrayAction::TurnOn)),
        ),
        TrayStatus::StartFailed => ("Sigo could not start on this computer", None),
        TrayStatus::UpdateFailed => ("Sigo could not finish its update", None),
        TrayStatus::Blocked => ("Allow Sigo to run in the background", None),
        TrayStatus::UpdateDesktop => ("Update Sigo to open your terminals", None),
        TrayStatus::Unreachable if signed_in => (
            "Your phone cannot reach it",
            Some(item("reconnect", "Reconnect", TrayAction::Reconnect)),
        ),
        TrayStatus::Running | TrayStatus::Unreachable => {
            if signed_in {
                ("Online", None)
            } else {
                (
                    "Sign in to reach it from your phone",
                    Some(item("sign-in", "Sign in\u{2026}", TrayAction::SignIn)),
                )
            }
        }
    }
}

pub struct Tray {
    pub status: &'static str,
    pub rows: Vec<TrayRow>,
}

/// The rows of the menu. `reached` tells whether the other devices reach this computer now.
pub fn project(service: TrayStatus, signed_in: bool, reached: bool) -> Tray {
    let separator = || item("separator", "---", TrayAction::None);
    let (status, step) = head(service, signed_in);
    let mut rows = vec![item("status", status, TrayAction::None)];
    rows.extend(step);
    rows.extend([
        separator(),
        item("open-sigo", "Open Sigo", TrayAction::OpenWindow),
    ]);
    if service != TrayStatus::TurnedOff {
        rows.push(item("new-agent", "New agent", TrayAction::NewAgent));
    }
    rows.push(separator());
    if service.opens_workbench() {
        rows.push(item(
            "turn-off",
            "Turn off on this computer",
            TrayAction::TurnOff,
        ));
    }
    let stays_online = service.opens_workbench() && signed_in && reached;
    rows.push(item(
        "quit-sigo",
        if stays_online {
            "Quit Sigo (Stays online)"
        } else {
            "Quit Sigo"
        },
        TrayAction::Quit,
    ));
    Tray { status, rows }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn labels(service: TrayStatus, signed_in: bool, reached: bool) -> Vec<&'static str> {
        project(service, signed_in, reached)
            .rows
            .into_iter()
            .map(|row| row.label)
            .collect()
    }

    #[test]
    fn every_state_has_the_rows_of_its_board() {
        assert_eq!(
            labels(TrayStatus::TurnedOff, true, true),
            [
                "Sigo is turned off on this computer",
                "Turn on",
                "---",
                "Open Sigo",
                "---",
                "Quit Sigo"
            ]
        );
        for (service, head) in [
            (TrayStatus::Starting, "Starting\u{2026}"),
            (TrayStatus::Updating, "Updating\u{2026}"),
        ] {
            assert_eq!(
                labels(service, true, true),
                [head, "---", "Open Sigo", "New agent", "---", "Quit Sigo"]
            );
        }
        assert_eq!(
            labels(TrayStatus::Unreachable, true, false),
            [
                "Your phone cannot reach it",
                "Reconnect",
                "---",
                "Open Sigo",
                "New agent",
                "---",
                "Turn off on this computer",
                "Quit Sigo"
            ]
        );
        assert_eq!(
            labels(TrayStatus::Running, false, false)[..2],
            ["Sign in to reach it from your phone", "Sign in\u{2026}"]
        );
    }

    #[test]
    fn every_enabled_row_has_somebody_who_runs_it() {
        let lost = TrayStatus::Unreachable;
        for (service, signed_in) in [
            (TrayStatus::Running, false),
            (TrayStatus::Running, true),
            (TrayStatus::TurnedOff, true),
            (lost, true),
        ] {
            for row in project(service, signed_in, true).rows {
                let of_tsx = [TrayAction::NewAgent, TrayAction::SignIn];
                assert!(
                    row.action == TrayAction::None
                        || of_tsx.contains(&row.action)
                        || TrayCommand::parse(row.id).is_some(),
                    "nothing runs {}",
                    row.id
                );
            }
        }
    }

    #[test]
    fn quit_says_stays_online_only_while_other_devices_reach_this_computer() {
        let quit = |service, signed_in, reached| {
            labels(service, signed_in, reached).pop().expect("quit row")
        };
        assert_eq!(
            quit(TrayStatus::Running, true, true),
            "Quit Sigo (Stays online)"
        );
        assert_eq!(quit(TrayStatus::Running, true, false), "Quit Sigo");
        assert_eq!(quit(TrayStatus::Running, false, true), "Quit Sigo");
        assert_eq!(quit(TrayStatus::TurnedOff, true, true), "Quit Sigo");
    }
}
