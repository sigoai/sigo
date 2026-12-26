import { DOMAIN_CODES, isDaemonRpcError } from "@sigo/daemon-protocol";
import { useMutation, useQuery, useQueryClient, type UseQueryOptions } from "@tanstack/react-query";
import { useRef, useState } from "react";

import {
  cancelLocalTask,
  checkLendable,
  dismissLendProposal,
  editLocalTask,
  lendTerminal,
  listLendProposals,
  takeBackTerminal,
} from "../client.ts";
import {
  lendTaskView,
  lentTerminalKey,
  proposalView,
  type LendCandidate,
  type LendCardContext,
  type LendProblem,
  type LendProposal,
  type LendTaskView,
  type LentTerminal,
  type LocalTask,
  type ProposalView,
  type TerminalLendable,
  type TerminalOnScreen,
} from "../contract.ts";
import { BotReadOnlyError, botMutationPolicy, type BotActionTarget } from "./bot-actions.ts";
import { botMutationScope } from "./bot-cache.ts";
import { botQueryKeys } from "./bot-query-options.ts";
import { localTasksQueryOptions } from "./use-local-task-decisions.ts";

/** The computer that a terminal is on. */
export type LendingTarget = Pick<BotActionTarget, "environmentKey" | "rpc" | "mutationSignal">;

const LEND_TIMEOUT_MS = 25_000;

/** The computer said no, in contrast to no answer at all, after which nobody knows. */
const isRefusal = (error: unknown) =>
  isDaemonRpcError(error) &&
  error.domainCode !== undefined &&
  error.domainCode !== DOMAIN_CODES.CORE_UNAVAILABLE;

/** The same click keeps its ID until it is known what became of it, so it counts once. */
function useClickId(newOperationId: () => string) {
  const open = useRef<{ readonly key: string; readonly id: string }>(undefined);
  return {
    of(key: string) {
      if (open.current?.key !== key) open.current = { key, id: newOperationId() };
      return open.current.id;
    },
    settle() {
      open.current = undefined;
    },
  };
}

export interface LendDialogState {
  readonly lendable: TerminalLendable | undefined;
  readonly progress: "checking" | "ready" | "lending" | "unconfirmed";
  /** Calls `onLent` only when the computer confirmed it. */
  readonly lend: (botId: string, onLent: (task: LocalTask) => void) => void;
  /** Asks the computer about the terminal again. */
  readonly recheck: () => void;
}

/** The dialog between `Lend to a Bot…` and the loan. The computer is asked each time it opens. */
export function useLendDialog(
  target: LendingTarget,
  terminal: LentTerminal,
  options: {
    readonly offline: boolean;
    readonly deviceLabel: string;
    readonly newOperationId: () => string;
    /** Lends for a Task that exists. */
    readonly taskId?: string | undefined;
  },
): LendDialogState {
  const { deviceLabel, newOperationId, offline, taskId } = options;
  const click = useClickId(newOperationId);
  const check = useQuery({
    queryKey: [
      ...botQueryKeys.list(target.environmentKey),
      "lendable",
      lentTerminalKey(terminal),
    ] as const,
    queryFn: ({ signal }) => checkLendable(target.rpc, terminal, signal),
    enabled: !offline,
    // What an agent does without asking changes while it runs.
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const lend = useMutation({
    ...botMutationPolicy,
    mutationFn(botId: string) {
      if (offline) throw new BotReadOnlyError();
      return lendTerminal(
        target.rpc,
        {
          terminal,
          botId,
          ...(taskId !== undefined && { taskId }),
          deviceLabel,
          operationId: click.of(botId),
        },
        target.mutationSignal?.(LEND_TIMEOUT_MS),
      );
    },
    onError(error) {
      if (!isRefusal(error)) return;
      click.settle();
      void check.refetch();
    },
  });
  const unanswered = lend.isError ? !isRefusal(lend.error) : check.isError && !check.isFetching;
  return {
    lendable: check.data,
    progress: lend.isPending
      ? "lending"
      : unanswered
        ? "unconfirmed"
        : check.data === undefined || check.isFetching
          ? "checking"
          : "ready",
    lend(botId, onLent) {
      if (check.data === undefined) void check.refetch();
      else lend.mutate(botId, { onSuccess: onLent });
    },
    recheck: () => void check.refetch(),
  };
}

interface TakeBackThen {
  readonly onDone?: (() => void) | undefined;
  readonly onError?: (() => void) | undefined;
}

/** Takes a terminal back. It never asks first: the agent goes on as it was. */
export function useTakeBack(
  newOperationId: () => string,
): (target: LendingTarget, terminal: LentTerminal, then: TakeBackThen) => void {
  const client = useQueryClient();
  const click = useClickId(newOperationId);
  const { mutate } = useMutation({
    ...botMutationPolicy,
    mutationFn: ({ target, terminal }: { target: LendingTarget; terminal: LentTerminal }) =>
      takeBackTerminal(
        target.rpc,
        { terminal, operationId: click.of(lentTerminalKey(terminal)) },
        target.mutationSignal?.(LEND_TIMEOUT_MS),
      ),
    onSuccess: () => click.settle(),
    onSettled: (_reply, _error, { target }) =>
      client.invalidateQueries({ queryKey: botQueryKeys.allLocalTasks(target.environmentKey) }),
  });
  return (target, terminal, { onDone, onError }) =>
    mutate({ target, terminal }, { onSuccess: () => onDone?.(), onError: () => onError?.() });
}

export type LendCard = { readonly key: string } & (
  | { readonly kind: "proposal"; readonly proposal: LendProposal; readonly view: ProposalView }
  | { readonly kind: "task"; readonly task: LocalTask; readonly view: LendTaskView }
);

/** What became of `Save` in a card. */
export type SaveTaskResult = "saved" | "conflict" | "failed";

export interface LendCards {
  /** The oldest first, as the conversation reads. */
  readonly cards: readonly LendCard[];
  readonly lend: (proposal: LendProposal, terminal: LentTerminal) => void;
  readonly dismiss: (proposal: LendProposal) => void;
  readonly takeBack: (task: LocalTask, onError: () => void) => void;
  readonly save: (
    task: LocalTask,
    /** `conflict` when the Task was changed after this version. */
    version: number,
    words: { readonly title: string; readonly description: string },
  ) => Promise<SaveTaskResult>;
  readonly cancel: (task: LocalTask, onError: () => void) => void;
}

export function lendProposalsQueryOptions(
  target: BotActionTarget,
  botId: string,
): UseQueryOptions<readonly LendProposal[]> {
  return {
    queryKey: botQueryKeys.lendProposals(target.environmentKey, botId),
    queryFn: ({ signal }) => listLendProposals(target.rpc, botId, signal),
  };
}

/** The proposals of a Bot and the Tasks of the terminals it looks after. */
export function useLendCards(
  target: BotActionTarget,
  botId: string,
  context: LendCardContext & { readonly live: boolean },
  newOperationId: () => string,
  terminalOnScreen: (candidate: LendCandidate) => TerminalOnScreen | undefined,
): LendCards {
  const client = useQueryClient();
  const { live, offline } = context;
  const { environmentKey, rpc } = target;
  const tasksKey = botQueryKeys.localTasks(environmentKey, botId);
  const proposalsKey = botQueryKeys.lendProposals(environmentKey, botId);
  const current = botMutationScope(client, environmentKey);
  const tasks = useQuery({ ...localTasksQueryOptions(target, botId), enabled: live });
  const proposals = useQuery({ ...lendProposalsQueryOptions(target, botId), enabled: live });
  const click = useClickId(newOperationId);
  const [problems, setProblems] = useState<ReadonlyMap<string, LendProblem>>(new Map());

  const signal = () => target.mutationSignal?.(LEND_TIMEOUT_MS);
  const refresh = () => {
    if (!current()) return;
    void client.invalidateQueries({ queryKey: tasksKey, exact: true });
    void client.invalidateQueries({ queryKey: proposalsKey, exact: true });
  };
  const show = (task: LocalTask) => {
    if (!current()) return;
    client.setQueryData<readonly LocalTask[]>(tasksKey, (shown = []) =>
      shown.some(({ id }) => id === task.id)
        ? shown.map((other) => (other.id === task.id ? task : other))
        : [task, ...shown],
    );
  };

  const lend = useMutation({
    ...botMutationPolicy,
    mutationFn({ proposal, terminal }: { proposal: LendProposal; terminal: LentTerminal }) {
      if (offline) throw new BotReadOnlyError();
      return lendTerminal(
        rpc,
        {
          terminal,
          botId,
          proposalId: proposal.id,
          deviceLabel: context.deviceLabel,
          operationId: click.of(`${proposal.id}:${lentTerminalKey(terminal)}`),
        },
        signal(),
      );
    },
    onSuccess(task) {
      click.settle();
      show(task);
    },
    async onError(error, { terminal }) {
      let problem: LendProblem = {
        text: `Not lent. ${context.computer} did not confirm it. Try again.`,
        final: false,
      };
      if (isRefusal(error)) {
        click.settle();
        problem = await whyNotLent(target, terminal);
      }
      setProblems((known) => new Map(known).set(lentTerminalKey(terminal), problem));
    },
    onSettled: refresh,
  });
  const dismiss = useMutation({
    ...botMutationPolicy,
    mutationFn: (proposal: LendProposal) =>
      dismissLendProposal(rpc, { botId, proposalId: proposal.id }, signal()),
    onSettled: refresh,
  });
  const takeBack = useTakeBack(newOperationId);
  const cancel = useMutation({
    ...botMutationPolicy,
    mutationFn: (task: LocalTask) =>
      cancelLocalTask(
        rpc,
        { taskId: task.id, operationId: click.of(`cancel:${task.id}`) },
        signal(),
      ),
    onSuccess(task) {
      click.settle();
      show(task);
    },
    onSettled: refresh,
  });

  const taskList = tasks.data ?? [];
  const cards: (LendCard & { readonly at: number })[] = [];
  for (const proposal of proposals.data ?? []) {
    const task = taskList.find(({ id }) => id === proposal.taskId);
    const view = proposalView(proposal, context, {
      task,
      problems,
      terminal: terminalOnScreen,
      lending: lend.isPending ? lend.variables.terminal : undefined,
    });
    cards.push({
      key: `lend:${proposal.id}`,
      kind: "proposal",
      proposal,
      view,
      at: proposal.createdAt,
    });
  }
  for (const task of taskList) {
    const view = lendTaskView(task, context);
    if (view && task.lent)
      cards.push({ key: `lent:${task.id}`, kind: "task", task, view, at: task.lent.lentAt });
  }

  return {
    cards: cards.toSorted((a, b) => a.at - b.at),
    lend: (proposal, terminal) => lend.mutate({ proposal, terminal }),
    dismiss: (proposal) => dismiss.mutate(proposal),
    takeBack: (task, onError) => {
      if (task.lent) takeBack(target, task.lent.terminal, { onError });
    },
    async save(task, requirementsVersion, words) {
      try {
        const request = { taskId: task.id, requirementsVersion, ...words };
        show(await editLocalTask(rpc, request, signal()));
        return "saved";
      } catch (error) {
        refresh();
        return isDaemonRpcError(error) && error.domainCode === DOMAIN_CODES.VERSION_CONFLICT
          ? "conflict"
          : "failed";
      }
    },
    cancel: (task, onError) => cancel.mutate(task, { onError }),
  };
}

async function whyNotLent(target: LendingTarget, terminal: LentTerminal): Promise<LendProblem> {
  try {
    const { loan, reason } = await checkLendable(target.rpc, terminal);
    if (reason === "noAgent") return { text: "Not lent. This terminal has ended.", final: true };
    if (loan) return { text: `Not lent. ${loan.botName} looks after it already.`, final: true };
    if (reason === "noConversation")
      return { text: "Not lent. This agent has not been told what to do.", final: false };
  } catch {
    // The row says that it was not lent either way.
  }
  return { text: "Not lent. Look at the terminal and try again.", final: false };
}
