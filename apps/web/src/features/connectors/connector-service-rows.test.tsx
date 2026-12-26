import type { ConnectionView } from "@sigo/connectors/contract";
import { CONNECTOR_CATALOG, type BotServiceRow } from "@sigo/connectors/headless";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { ConnectorAuthForm } from "./connector-auth-form.tsx";
import { ConnectorServiceRows, GrantSelector } from "./connector-service-rows.tsx";
import type { useBotConnectors } from "./connectors-api.ts";

test("GrantSelector offers the three levels and nothing else", async () => {
  const onChangeLevel = vi.fn();
  render(
    <GrantSelector kind="catalog" level="read" disabled={false} onChangeLevel={onChangeLevel} />,
  );
  const group = screen.getByRole("radiogroup", { name: "Access" });
  expect(within(group).getAllByRole("radio")).toHaveLength(3);
  expect(screen.queryByRole("switch")).toBeNull();
  await userEvent.click(screen.getByRole("radio", { name: "Read and write" }));
  expect(onChangeLevel).toHaveBeenCalledWith("write");
});

describe("ConnectorServiceRows", () => {
  const mutation = () => ({ mutate: vi.fn(), isPending: false });

  function setup(rows: readonly BotServiceRow[]) {
    const api = {
      signIn: mutation(),
      connectToken: mutation(),
      disconnect: mutation(),
      setGrant: mutation(),
    };
    render(
      <ConnectorServiceRows
        api={api as unknown as ReturnType<typeof useBotConnectors>}
        environmentId="env"
        rows={rows}
        botId="bot_1"
      />,
    );
    return api;
  }

  function row(connectorId: string, status?: ConnectionView["status"]): BotServiceRow {
    const entry = CONNECTOR_CATALOG.find((item) => item.id === connectorId);
    return {
      connectorId,
      name: entry?.name ?? "Sentry (@alice)",
      entry,
      connection: status && {
        id: `conn_${connectorId}`,
        environmentId: "env",
        connectorId,
        kind: "catalog",
        displayName: connectorId,
        externalAccountId: "1",
        externalAccountLabel: "@alice",
        scopes: [],
        status,
        updatedAt: 1,
      },
      grant: undefined,
      connectedForBot: false,
    };
  }

  test("an expired sign-in is reconnected in place with a pasted token", async () => {
    const api = setup([row("github", "reauth_required")]);
    expect(screen.getByText("@alice · Sign-in expired")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    await userEvent.click(screen.getByRole("button", { name: "Use an API token instead" }));
    await userEvent.type(screen.getByLabelText("API token"), "gh-token");
    await userEvent.click(screen.getByRole("button", { name: "Save token" }));
    expect(api.connectToken.mutate).toHaveBeenCalledWith(
      {
        connectorId: "github",
        botId: "bot_1",
        reconnectConnectionId: "conn_github",
        token: "gh-token",
      },
      expect.anything(),
    );
  });

  test("a service that signs in by OAuth opens its own page", async () => {
    const linear = row("linear", "reauth_required");
    const api = setup([linear]);
    await userEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    await userEvent.click(screen.getByRole("button", { name: "Connect with Linear" }));
    expect(api.signIn.mutate).toHaveBeenCalledWith(linear);
  });

  test("a sign-in to a service that is not listed yet shows its state without a dead button", () => {
    setup([row("sentry", "reauth_required")]);
    expect(screen.getByText("@alice · Sign-in expired")).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
  });

  test("the level of a connected service changes from its details", async () => {
    const api = setup([row("github", "active")]);
    await userEvent.click(screen.getByRole("button", { name: /GitHub/ }));
    await userEvent.click(screen.getByRole("radio", { name: "Read" }));
    expect(api.setGrant.mutate).toHaveBeenCalledWith({
      connectionId: "conn_github",
      level: "read",
    });
  });
});

describe("ConnectorAuthForm", () => {
  function renderForm(signIn: readonly ("oauth" | "token")[]) {
    const handlers = { onOAuth: vi.fn(), onSaveToken: vi.fn(), onCancel: vi.fn() };
    render(
      <ConnectorAuthForm
        name="Linear"
        signIn={signIn}
        oauthPending={false}
        tokenPending={false}
        {...handlers}
      />,
    );
    return handlers;
  }

  test("leads with OAuth and hides the token field until asked", async () => {
    const { onOAuth, onSaveToken } = renderForm(["oauth", "token"]);
    expect(screen.queryByLabelText("API token")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Connect with Linear" }));
    expect(onOAuth).toHaveBeenCalledOnce();

    await userEvent.click(screen.getByRole("button", { name: "Use an API token instead" }));
    const save = screen.getByRole("button", { name: "Save token" });
    expect(save).toBeDisabled();
    await userEvent.type(screen.getByLabelText("API token"), "  lin_api_123  ");
    await userEvent.click(save);
    expect(onSaveToken).toHaveBeenCalledWith("lin_api_123");
  });

  test("opens on the token when the service takes nothing else", () => {
    renderForm(["token"]);
    expect(screen.getByLabelText("API token")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Connect with/ })).toBeNull();
  });
});
