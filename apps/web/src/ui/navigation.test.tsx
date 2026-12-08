import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "./accordion.tsx";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "./breadcrumb.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./collapsible.tsx";
import {
  NavigationMenu,
  NavigationMenuContent,
  NavigationMenuItem,
  NavigationMenuLink,
  NavigationMenuList,
  NavigationMenuTrigger,
} from "./navigation-menu.tsx";
import { Pagination } from "./pagination.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs.tsx";

describe("Tabs", () => {
  test("点击页签切换内容", async () => {
    const user = userEvent.setup();
    render(
      <Tabs defaultValue="output">
        <TabsList aria-label="Terminal views">
          <TabsTrigger value="output">Output</TabsTrigger>
          <TabsTrigger value="reply">Reply</TabsTrigger>
        </TabsList>
        <TabsContent value="output">Terminal output</TabsContent>
        <TabsContent value="reply">Reply draft</TabsContent>
      </Tabs>,
    );
    await user.click(screen.getByRole("tab", { name: "Reply" }));

    expect(screen.getByRole("tab", { name: "Reply" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Reply draft")).toBeVisible();
    expect(screen.queryByText("Terminal output")).not.toBeInTheDocument();
  });

  test("键盘方向键在页签间移动并激活", async () => {
    const user = userEvent.setup();
    render(
      <Tabs defaultValue="output">
        <TabsList aria-label="Terminal views">
          <TabsTrigger value="output">Output</TabsTrigger>
          <TabsTrigger value="reply">Reply</TabsTrigger>
        </TabsList>
        <TabsContent value="output">Terminal output</TabsContent>
        <TabsContent value="reply">Reply draft</TabsContent>
      </Tabs>,
    );
    const output = screen.getByRole("tab", { name: "Output" });
    await user.click(output);
    await user.keyboard("{ArrowRight}");

    const reply = screen.getByRole("tab", { name: "Reply" });
    expect(reply).toHaveAttribute("aria-selected", "true");
    expect(reply).toHaveFocus();
  });
});

describe("Breadcrumb", () => {
  test("导航语义、当前页与装饰分隔符", () => {
    render(
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink href="/">All terminals</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>probe</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>,
    );

    expect(screen.getByRole("navigation", { name: "breadcrumb" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "All terminals" })).toHaveAttribute("href", "/");
    const current = screen.getByText("probe");
    expect(current).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("presentation", { hidden: true })).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });
});

describe("Pagination", () => {
  test("上一页、下一页和页码唤起回调", async () => {
    const user = userEvent.setup();
    const change = vi.fn();
    render(<Pagination total={10} current={5} onPageChange={change} />);

    await user.click(screen.getByRole("link", { name: "Go to previous page" }));
    expect(change).toHaveBeenLastCalledWith(4);
    await user.click(screen.getByRole("link", { name: "Go to next page" }));
    expect(change).toHaveBeenLastCalledWith(6);
    await user.click(screen.getByRole("link", { name: "4" }));
    expect(change).toHaveBeenLastCalledWith(4);

    expect(screen.getByText("5")).toHaveAttribute("aria-current", "page");
    expect(screen.getAllByText("More pages")).toHaveLength(2);
  });

  test("键盘 Enter 激活无 href 的页码", async () => {
    const user = userEvent.setup();
    const change = vi.fn();
    render(<Pagination total={3} current={1} onPageChange={change} />);
    const page = screen.getByRole("link", { name: "2" });
    page.focus();
    await user.keyboard("{Enter}");
    expect(change).toHaveBeenCalledWith(2);
  });

  test("只有一页时不渲染", () => {
    const { container } = render(<Pagination total={1} current={1} onPageChange={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("NavigationMenu", () => {
  test("触发器展开内容并可访问链接", async () => {
    const user = userEvent.setup();
    render(
      <NavigationMenu viewport={false} delayDuration={0}>
        <NavigationMenuList>
          <NavigationMenuItem>
            <NavigationMenuTrigger>Terminals</NavigationMenuTrigger>
            <NavigationMenuContent>
              <NavigationMenuLink href="/">All terminals</NavigationMenuLink>
            </NavigationMenuContent>
          </NavigationMenuItem>
        </NavigationMenuList>
      </NavigationMenu>,
    );
    await user.hover(screen.getByRole("button", { name: "Terminals" }));
    expect(await screen.findByRole("link", { name: "All terminals" })).toBeVisible();
  });
});

describe("Accordion", () => {
  test("点击触发器展开与收起内容", async () => {
    const user = userEvent.setup();
    render(
      <Accordion type="single" collapsible>
        <AccordionItem value="keys">
          <AccordionTrigger>Keyboard shortcuts</AccordionTrigger>
          <AccordionContent>Enter focuses terminal input.</AccordionContent>
        </AccordionItem>
      </Accordion>,
    );
    const trigger = screen.getByRole("button", { name: "Keyboard shortcuts" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Enter focuses terminal input.")).toBeVisible();

    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await waitFor(() =>
      expect(screen.queryByText("Enter focuses terminal input.")).not.toBeInTheDocument(),
    );
  });
});

describe("Collapsible", () => {
  test("触发器切换内容", async () => {
    const user = userEvent.setup();
    render(
      <Collapsible>
        <CollapsibleTrigger>Advanced</CollapsibleTrigger>
        <CollapsibleContent>Socket overrides</CollapsibleContent>
      </Collapsible>,
    );
    const trigger = screen.getByRole("button", { name: "Advanced" });
    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Socket overrides")).toBeVisible();

    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });
});
