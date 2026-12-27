import { bold, dim, options, panel, request, span } from "./chat-samples.ts";

const arrow = (key: string) => ({ key, label: "" });
/** The agent's own screens on `ChatPanel`. */
export const PANELS = {
  menu: panel(
    [
      [bold("Select model")],
      [dim("Your pick is the default for new sessions. For other models, use --model.")],
      "",
      [
        span("  1. Default (recommended)   "),
        dim("Opus 5.6 · For complex work and everyday tasks"),
      ],
      [bold("❯ 2. Opus 5.6                "), dim("For complex work and everyday tasks")],
      [span("  3. Fable 5.2               "), dim("For your toughest challenges")],
      "",
      [span("● High effort "), dim("←/→ to adjust")],
    ],
    {
      keys: [
        ...["up", "down", "left", "right"].map(arrow),
        { key: "s", label: "Use this session only" },
        { key: "enter", label: "Save" },
        { key: "esc", label: "Cancel" },
      ],
    },
  ),
  page: panel(
    [
      [dim("Settings  "), bold("Status"), dim("  Config  Usage  Stats")],
      "",
      [bold("Version:            "), span("2.1.358")],
      [bold("cwd:                "), span("~/code/sigo")],
      [bold("Model:              "), span("opus (claude-opus-5-6)")],
    ],
    { keys: [arrow("left"), arrow("right"), { key: "esc", label: "Close" }] },
  ),
  password: panel([[span("● sudo powermetrics -n 1")], "  Password: "], {
    screen: {
      lines: [{ spans: [span("● sudo powermetrics -n 1")] }, { spans: [span("  Password: ")] }],
      cursorLine: 1,
      cursorColumn: 12,
    },
    secret: true,
    keys: [{ key: "esc", label: "Cancel" }],
  }),
  signIn: panel(
    [[bold("Login")], "", "Open this address to sign in:", [dim("https://claude.com/cai/oauth…")]],
    { link: "https://claude.com/cai/oauth", keys: [{ key: "esc", label: "Cancel" }] },
  ),
  stop: panel(
    [
      [bold("● "), span("Bash(pnpm check)")],
      [dim("     @sigo/desktop:test: running")],
      "",
      [bold("✻ "), span("Running the full check… "), dim("(1m 12s · esc to interrupt)")],
    ],
    {
      title: "Stop did not take effect",
      text: "Claude Code still works. These are its own keys.",
      keys: [
        { key: "esc", label: "Interrupt" },
        { key: "ctrl+b", label: "Run in the background" },
      ],
    },
  ),
  whole: panel([
    [dim("❯ Wrap up SIGO-13: merge what is left, run check, then tick acceptance.")],
    "",
    [bold("● "), span("All four sub-tickets are merged and check passes.")],
    "  Android was only tested up to the pairing page.",
    "",
    [dim("✻ Worked for 4m 12s")],
  ]),
} as const;

export const DONE = "Mark the Android items as unverified and move on to done?";
/** What the agent asks on `RequestCard`. */
export const REQUESTS = {
  options: request([
    { text: DONE, options: options("Mark as unverified", "Wait for Android", "Leave it open") },
  ]),
  question: request([
    {
      text: DONE,
      options: options(
        ["Mark as unverified", "The ticket closes, and a new one says what is left."],
        ["Wait for Android", "The ticket stays open until somebody has a phone."],
      ),
    },
  ]),
  longOptions: request([
    {
      text: "Two shortcuts differ from the keymap. Which one is right?",
      options: options(
        "The keymap is right: change split left and reopen closed tab in the app",
        "The app is right: change the keymap, the settings page and the docs to match it",
      ),
    },
  ]),
  many: request([
    {
      text: "Which Android checks should I run first?",
      several: true,
      options: options("Watching a terminal", "Taking control of it", "Typing on the screen"),
    },
  ]),
  several: request([
    { text: "Which build should I use?", options: options("Debug", "Release") },
    { text: "Which phone should I use?", options: options("Pixel 9", "Galaxy S25") },
  ]),
  longList: request([
    {
      text: "Which language should I check first?",
      options: options(
        "German",
        "French",
        "Finnish",
        "Japanese",
        "Korean",
        "Polish",
        "Dutch",
        "Thai",
      ),
    },
  ]),
  permission: request(
    [
      {
        text: "Allow this command?",
        options: options("Yes", "Yes, and do not ask again for gh pr", "No"),
      },
    ],
    {
      about: "Merge the pull request of SIGO-13",
      command: "gh pr merge 45 --squash --delete-branch",
    },
  ),
  longPermission: request(
    [
      {
        text: "Would you like to run the following command?",
        options: options(
          "Yes, proceed",
          "Yes, and don't ask again for commands that start like this one",
          "No, and tell Codex what to do differently",
        ),
      },
    ],
    {
      about: "Allow a read-only check of the containers and the free disk space on the server?",
      command: `ssh -o BatchMode=yes -o ConnectTimeout=8 deploy@example.com 'hostname; date -Is; docker ps --filter name=app --format "{{.ID}} {{.Image}} {{.Status}} {{.Names}}"; docker compose version; df -h / /var/lib/docker'`,
    },
  ),
} as const;
