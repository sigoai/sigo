import { createKeyedStore, createStore } from "@sigo/state";
import { useKeyedStore, useShallow, useStore } from "@sigo/state/react";
import { createTestQueryClient, TestQueryProvider } from "@sigo/state/testing";
import { useQuery } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const preferences = createStore(() => "default", { register: true });

it("renders an updated preference during the test", () => {
  function Preference() {
    const preference = useStore(preferences, (value) => value);
    return <span>{preference}</span>;
  }
  localStorage.setItem("preference", "dark");
  preferences.setState("dark", true);
  render(<Preference />);
  expect(screen.getByText("dark")).toBeVisible();
});

it("starts the following test with the registered default and empty storage", () => {
  expect(preferences.getState()).toBe("default");
  expect(localStorage.getItem("preference")).toBeNull();
});

it("rerenders only the affected terminal among mounted keyed subscribers", () => {
  const store = createKeyedStore<number, { title: string }>();
  const rendered = vi.fn();
  const keys = Array.from({ length: 36 }, (_, key) => key);
  for (const key of keys) store.set(key, { title: `Terminal ${key}` });

  function Terminal({ id, enabled = true }: { id: number; enabled?: boolean }) {
    const title = useKeyedStore(store, id, (terminal) => terminal.title, enabled);
    rendered(id);
    return <span>{title}</span>;
  }
  render(
    <>
      {keys.map((key) => (
        <Terminal key={key} id={key} />
      ))}
      <Terminal id={36} enabled={false} />
    </>,
  );
  rendered.mockClear();

  act(() => {
    store.batch(() => {
      store.set(0, { title: "Intermediate title" });
      store.set(0, { title: "New title" });
      store.set(1, { title: "Terminal 1" });
      store.set(36, { title: "Hidden title" });
    });
  });

  expect(screen.getByText("New title")).toBeVisible();
  expect(screen.queryByText("Hidden title")).toBeNull();
  expect(rendered).toHaveBeenCalledExactlyOnceWith(0);
});

it("uses the supplied QueryClient through the shared test provider", () => {
  const client = createTestQueryClient();
  client.setQueryData(["example"], "Cached value");

  function QueryResult() {
    const { data } = useQuery({
      queryKey: ["example"],
      queryFn: () => "Fetched value",
      enabled: false,
    });
    return <span>{data}</span>;
  }

  render(
    <TestQueryProvider client={client}>
      <QueryResult />
    </TestQueryProvider>,
  );
  expect(screen.getByText("Cached value")).toBeVisible();
});

it("keeps a shallow composite snapshot stable when unrelated state changes", () => {
  const store = createStore(() => ({ title: "Terminal", count: 0 }));
  const rendered = vi.fn();
  function Title() {
    const { title } = useStore(
      store,
      useShallow((value) => ({ title: value.title })),
    );
    rendered();
    return <span>{title}</span>;
  }
  render(<Title />);
  act(() => store.setState({ count: 1 }));
  expect(screen.getByText("Terminal")).toBeVisible();
  expect(rendered).toHaveBeenCalledTimes(1);
});
