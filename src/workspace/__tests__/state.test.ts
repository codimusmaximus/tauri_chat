// Focus rules and history for the panel's two drivers (user + LLM).
// docs/WORKSPACE_PANEL.md "Display model — one screen, two drivers".

import { beforeEach, describe, expect, it } from "vitest";

import { setCurrentThreadId } from "@/lib/thinking";
import {
  _resetForTests,
  getPanelState,
  goBack,
  goForward,
  isFolderExpanded,
  openInPanel,
  setBrowserVisible,
  setCurrentViewer,
  setPanelOpen,
  setPinned,
  setRunActive,
  toggleFolder,
} from "../state";

beforeEach(() => {
  _resetForTests();
  setCurrentThreadId("t1");
});

const entry = (path: string) => ({ path });

describe("openInPanel", () => {
  it("user open takes the screen and grows history", () => {
    expect(openInPanel(entry("/a.csv"), "user")).toBe(true);
    expect(openInPanel(entry("/b.csv"), "user")).toBe(true);
    const s = getPanelState();
    expect(s.open).toBe(true);
    expect(s.stack.map((e) => e.path)).toEqual(["/a.csv", "/b.csv"]);
    expect(s.index).toBe(1);
  });

  it("llm open takes the screen when no run conflict", () => {
    expect(openInPanel(entry("/a.csv"), "llm")).toBe(true);
    expect(getPanelState().stack).toHaveLength(1);
  });

  it("llm open takes the screen during a run while the user has not navigated", () => {
    setRunActive(true);
    expect(openInPanel(entry("/a.csv"), "llm")).toBe(true);
    expect(openInPanel(entry("/b.csv"), "llm")).toBe(true);
    expect(getPanelState().index).toBe(1);
  });

  it("user navigation during a run takes the wheel — llm opens are dropped", () => {
    setRunActive(true);
    openInPanel(entry("/a.csv"), "llm");
    openInPanel(entry("/mine.bin"), "user"); // user grabs the wheel
    expect(openInPanel(entry("/b.csv"), "llm")).toBe(false);
    const s = getPanelState();
    expect(s.stack.map((e) => e.path)).toEqual(["/a.csv", "/mine.bin"]);
    expect(s.index).toBe(1);
  });

  it("run end returns the wheel", () => {
    setRunActive(true);
    openInPanel(entry("/mine.bin"), "user");
    expect(openInPanel(entry("/a.csv"), "llm")).toBe(false);
    setRunActive(false);
    setRunActive(true); // next run
    expect(openInPanel(entry("/a.csv"), "llm")).toBe(true);
  });

  it("back/forward during a run also takes the wheel", () => {
    openInPanel(entry("/a.csv"), "user");
    openInPanel(entry("/b.csv"), "user");
    setRunActive(true);
    goBack();
    expect(openInPanel(entry("/c.csv"), "llm")).toBe(false);
  });

  it("pin blocks llm opens even outside a run; user opens still work", () => {
    openInPanel(entry("/a.csv"), "user");
    setPinned(true);
    expect(openInPanel(entry("/b.csv"), "llm")).toBe(false);
    expect(openInPanel(entry("/c.csv"), "user")).toBe(true);
  });

  it("re-opening the current entry is a no-op apart from visibility", () => {
    openInPanel(entry("/a.csv"), "user");
    setPanelOpen(false);
    openInPanel(entry("/a.csv"), "user");
    const s = getPanelState();
    expect(s.stack).toHaveLength(1);
    expect(s.open).toBe(true);
  });
});

describe("history", () => {
  it("back and forward move the index without losing entries", () => {
    openInPanel(entry("/a.csv"), "user");
    openInPanel(entry("/b.csv"), "user");
    openInPanel(entry("/c.csv"), "user");
    goBack();
    goBack();
    expect(getPanelState().index).toBe(0);
    goForward();
    expect(getPanelState().stack[getPanelState().index]!.path).toBe("/b.csv");
  });

  it("a new open truncates the forward branch", () => {
    openInPanel(entry("/a.csv"), "user");
    openInPanel(entry("/b.csv"), "user");
    goBack();
    openInPanel(entry("/c.csv"), "user");
    const s = getPanelState();
    expect(s.stack.map((e) => e.path)).toEqual(["/a.csv", "/c.csv"]);
    expect(s.index).toBe(1);
  });

  it("back at the start and forward at the end are no-ops", () => {
    openInPanel(entry("/a.csv"), "user");
    goBack();
    goForward();
    expect(getPanelState().index).toBe(0);
  });

  it("setCurrentViewer replaces in place instead of pushing", () => {
    openInPanel(entry("/a.csv"), "user");
    setCurrentViewer("file");
    const s = getPanelState();
    expect(s.stack).toHaveLength(1);
    expect(s.stack[0]!.viewerId).toBe("file");
  });
});

describe("browser slice (file tree)", () => {
  it("is independent of the viewer history", () => {
    setBrowserVisible(false);
    toggleFolder("/forensics");
    expect(getPanelState().stack).toHaveLength(0);
    openInPanel(entry("/a.csv"), "user");
    const s = getPanelState();
    expect(s.browser.visible).toBe(false);
    expect(isFolderExpanded("/forensics")).toBe(false);
  });

  it("folders default to expanded; toggling flips and persists per folder", () => {
    expect(isFolderExpanded("/anything")).toBe(true);
    toggleFolder("/anything");
    expect(isFolderExpanded("/anything")).toBe(false);
    expect(isFolderExpanded("/other")).toBe(true);
    toggleFolder("/anything");
    expect(isFolderExpanded("/anything")).toBe(true);
  });

  it("is per thread like the rest of the panel state", () => {
    setBrowserVisible(false);
    setCurrentThreadId("t2");
    expect(getPanelState().browser.visible).toBe(true);
    setCurrentThreadId("t1");
    expect(getPanelState().browser.visible).toBe(false);
  });
});

describe("per-thread isolation", () => {
  it("threads have independent panel state", () => {
    openInPanel(entry("/a.csv"), "user");
    setCurrentThreadId("t2");
    expect(getPanelState().stack).toHaveLength(0);
    openInPanel(entry("/other.csv"), "user");
    setCurrentThreadId("t1");
    expect(getPanelState().stack.map((e) => e.path)).toEqual(["/a.csv"]);
  });
});
