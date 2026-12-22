import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// jsdom has no canvas, layout, media queries or modal dialogs.
vi.mock("lightweight-charts", async () => (await import("./fakes")).chartModule);

class FakeResizeObserver {
  constructor(private callback: ResizeObserverCallback) {}
  observe() {
    this.callback([], this);
  }
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", FakeResizeObserver);
vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));

HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
HTMLDialogElement.prototype.close = function () {
  this.open = false;
};
Element.prototype.scrollIntoView = () => {};
Object.defineProperty(HTMLElement.prototype, "clientWidth", { get: () => 400 });
Object.defineProperty(HTMLElement.prototype, "clientHeight", { get: () => 200 });

afterEach(cleanup);
