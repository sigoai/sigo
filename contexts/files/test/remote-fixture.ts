import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Local test repository fixture helper for `contexts/files` Vitest suites (keeps package boundaries clean).

const MINIMAL_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
    "0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

export interface TestRepoFixture {
  readonly baseDir: string;
  readonly repoDir: string;
  readonly outsideDir: string;
  readonly nonRepoDir: string;
  readonly nestedDir: string;
  readonly paths: {
    readonly readme: string;
    readonly added: string;
    readonly deleted: string;
    readonly untracked: string;
    readonly ignoredDir: string;
    readonly ignoredFile: string;
    readonly insideSymlink: string;
    readonly outsideFileSymlink: string;
    readonly outsideDirSymlink: string;
    readonly binary: string;
    readonly image: string;
    readonly oversized: string;
    readonly envFile: string;
    readonly cjkFile: string;
  };
  cleanup(): void;
}

function runGit(cwd: string, args: readonly string[]): void {
  execFileSync("git", [...args], {
    cwd,
    stdio: "ignore",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Sigo Fixture",
      GIT_AUTHOR_EMAIL: "fixture@sigo.local",
      GIT_COMMITTER_NAME: "Sigo Fixture",
      GIT_COMMITTER_EMAIL: "fixture@sigo.local",
    },
  });
}

export function createTestRepoFixture(prefix = "sigo-files-test-"): TestRepoFixture {
  const baseDir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  const repoDir = join(baseDir, "repo");
  const outsideDir = join(baseDir, "outside");
  const nonRepoDir = join(baseDir, "plain-folder");

  mkdirSync(repoDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  mkdirSync(nonRepoDir, { recursive: true });

  writeFileSync(join(outsideDir, "secret.txt"), "outside-secret\n");
  writeFileSync(join(nonRepoDir, "plain.txt"), "outside git repo\n");

  runGit(repoDir, ["init", "-b", "main"]);
  runGit(repoDir, ["config", "user.email", "fixture@sigo.local"]);
  runGit(repoDir, ["config", "user.name", "Sigo Fixture"]);

  writeFileSync(join(repoDir, ".gitignore"), "ignored-dir/\n*.log\n");
  writeFileSync(join(repoDir, "README.md"), "# Fixture Repo\n\nInitial line.\n");
  mkdirSync(join(repoDir, "src"), { recursive: true });
  writeFileSync(join(repoDir, "src", "deleted.ts"), "export const legacy = true;\n");
  mkdirSync(join(repoDir, "apps", "web", "src"), { recursive: true });
  writeFileSync(join(repoDir, "apps", "web", "src", "index.ts"), "export const app = 'sigo';\n");

  mkdirSync(join(repoDir, "packages", "deep", "nested", "chain"), { recursive: true });
  writeFileSync(
    join(repoDir, "packages", "deep", "nested", "chain", "leaf.ts"),
    "export const leaf = 1;\n",
  );

  const deepChainSegments = Array.from(
    { length: 12 },
    (_, index) => `l${String(index + 1).padStart(2, "0")}`,
  );
  mkdirSync(join(repoDir, "deepchain", ...deepChainSegments), { recursive: true });
  writeFileSync(join(repoDir, "deepchain", ...deepChainSegments, "end.txt"), "deep leaf\n");

  mkdirSync(join(repoDir, "assets"), { recursive: true });
  writeFileSync(
    join(repoDir, "assets", "sample.bin"),
    Buffer.from([0x00, 0x01, 0x02, 0x7f, 0x80, 0xff, 0x00, 0xde, 0xad, 0xbe, 0xef]),
  );
  writeFileSync(join(repoDir, "assets", "pixel.png"), MINIMAL_PNG);

  mkdirSync(join(repoDir, "data"), { recursive: true });
  const oversizedLines: string[] = [];
  for (let i = 1; i <= 2_600; i += 1) {
    oversizedLines.push(`line ${String(i).padStart(4, "0")}: ${"x".repeat(220)}`);
  }
  writeFileSync(join(repoDir, "data", "large.txt"), `${oversizedLines.join("\n")}\n`);

  writeFileSync(join(repoDir, ".env"), "DEMO_PLACEHOLDER=1\n");
  mkdirSync(join(repoDir, "notes with spaces"), { recursive: true });
  writeFileSync(join(repoDir, "notes with spaces", "中文笔记.md"), "# 中文标题\n\n内容。\n");

  mkdirSync(join(repoDir, "links"), { recursive: true });
  symlinkSync(join(repoDir, "README.md"), join(repoDir, "links", "to-readme"));
  symlinkSync(join(outsideDir, "secret.txt"), join(repoDir, "links", "to-outside"));
  symlinkSync(outsideDir, join(repoDir, "links", "outside-dir"));

  runGit(repoDir, ["add", "-A"]);
  runGit(repoDir, ["commit", "-m", "initial fixture commit"]);

  writeFileSync(join(repoDir, "README.md"), "# Fixture Repo\n\nInitial line.\nModified line.\n");
  writeFileSync(join(repoDir, "src", "added.ts"), "export const added = true;\n");
  runGit(repoDir, ["add", "src/added.ts"]);
  rmSync(join(repoDir, "src", "deleted.ts"));
  writeFileSync(join(repoDir, "src", "untracked.ts"), "export const untracked = true;\n");

  mkdirSync(join(repoDir, "ignored-dir"), { recursive: true });
  writeFileSync(join(repoDir, "ignored-dir", "cache.txt"), "ignored\n");
  writeFileSync(join(repoDir, "runtime.log"), "ignored log\n");

  return {
    baseDir,
    repoDir,
    outsideDir,
    nonRepoDir,
    nestedDir: join(repoDir, "apps", "web", "src"),
    paths: {
      readme: "README.md",
      added: "src/added.ts",
      deleted: "src/deleted.ts",
      untracked: "src/untracked.ts",
      ignoredDir: "ignored-dir",
      ignoredFile: "runtime.log",
      insideSymlink: "links/to-readme",
      outsideFileSymlink: "links/to-outside",
      outsideDirSymlink: "links/outside-dir",
      binary: "assets/sample.bin",
      image: "assets/pixel.png",
      oversized: "data/large.txt",
      envFile: ".env",
      cjkFile: "notes with spaces/中文笔记.md",
    },
    cleanup() {
      rmSync(baseDir, { recursive: true, force: true });
    },
  };
}
