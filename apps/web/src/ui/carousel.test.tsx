import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Carousel, CarouselNext, CarouselPrevious } from "./carousel.tsx";

const emblaMock = vi.hoisted(() => {
  type CarouselEvent = "select" | "reInit";
  type CarouselListener = () => void;

  const navigation = { canScrollPrev: false, canScrollNext: true };
  const listeners: Record<CarouselEvent, Set<CarouselListener>> = {
    select: new Set(),
    reInit: new Set(),
  };
  const carouselRef = vi.fn();
  const api = {
    canScrollPrev: vi.fn(() => navigation.canScrollPrev),
    canScrollNext: vi.fn(() => navigation.canScrollNext),
    scrollPrev: vi.fn(),
    scrollNext: vi.fn(),
    on: vi.fn((event: CarouselEvent, listener: CarouselListener) => {
      listeners[event].add(listener);
    }),
    off: vi.fn((event: CarouselEvent, listener: CarouselListener) => {
      listeners[event].delete(listener);
    }),
  };
  const useEmblaCarousel = vi.fn(() => [carouselRef, api]);

  return {
    api,
    listeners,
    navigation,
    useEmblaCarousel,
    emit(event: CarouselEvent) {
      listeners[event].forEach((listener) => listener());
    },
  };
});

vi.mock("embla-carousel-react", () => ({
  default: emblaMock.useEmblaCarousel,
}));

function renderCarousel() {
  return render(
    <Carousel>
      <CarouselPrevious />
      <CarouselNext />
    </Carousel>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  emblaMock.navigation.canScrollPrev = false;
  emblaMock.navigation.canScrollNext = true;
  emblaMock.listeners.select.clear();
  emblaMock.listeners.reInit.clear();
});

describe("Carousel navigation", () => {
  it("按 Embla 初始快照设置按钮状态", () => {
    renderCarousel();

    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Previous slide" }).disabled).toBe(
      true,
    );
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Next slide" }).disabled).toBe(
      false,
    );
  });

  it.each(["select", "reInit"] as const)("%s 后按最新 Embla 快照更新按钮状态", (event) => {
    renderCarousel();
    emblaMock.navigation.canScrollPrev = true;
    emblaMock.navigation.canScrollNext = false;

    act(() => emblaMock.emit(event));

    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Previous slide" }).disabled).toBe(
      false,
    );
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Next slide" }).disabled).toBe(
      true,
    );
  });

  it("点击按钮调用 Embla 滚动", () => {
    renderCarousel();
    screen.getByRole("button", { name: "Next slide" }).click();
    expect(emblaMock.api.scrollNext).toHaveBeenCalledTimes(1);
  });

  it("卸载时取消 select 和 reInit 订阅", () => {
    const { unmount } = renderCarousel();

    expect(emblaMock.listeners.select.size).toBe(1);
    expect(emblaMock.listeners.reInit.size).toBe(1);

    unmount();

    expect(emblaMock.api.off).toHaveBeenCalledWith("select", expect.any(Function));
    expect(emblaMock.api.off).toHaveBeenCalledWith("reInit", expect.any(Function));
    expect(emblaMock.listeners.select.size).toBe(0);
    expect(emblaMock.listeners.reInit.size).toBe(0);
  });
});
