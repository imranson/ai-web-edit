// @vitest-environment jsdom
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import App from "../src/App";
import { createDoc, STORAGE_KEY } from "../src/documents";
import { readDocuments, writeDocuments } from "../src/storage";
vi.mock("../src/storage", () => ({
  readDocuments: vi.fn(),
  writeDocuments: vi.fn(),
}));
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});
it("imports legacy documents once, preserves originals and saves to IndexedDB", async () => {
  const old = createDoc();
  old.title = "Legacy";
  localStorage.setItem(STORAGE_KEY, JSON.stringify([old]));
  vi.mocked(readDocuments).mockResolvedValue([]);
  vi.mocked(writeDocuments).mockResolvedValue();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(JSON.stringify({ model: "test", contextCapacity: 65536 }))),
  );
  render(<App />);
  fireEvent.click(await screen.findByText("Import old localStorage documents"));
  await screen.findByText(/Imported 1 documents/);
  expect(writeDocuments).toHaveBeenCalledWith([], [old]);
  expect(localStorage.getItem(STORAGE_KEY)).toBe(JSON.stringify([old]));
  fireEvent.click(screen.getByText("Import old localStorage documents"));
  await screen.findByText("No additional legacy documents to import.");
  expect(writeDocuments).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByLabelText("Document title"), {
    target: { value: "Updated" },
  });
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(writeDocuments).toHaveBeenCalledTimes(2));
  expect(vi.mocked(writeDocuments).mock.calls[1][1][0].title).toBe("Updated");
});
it("reports storage startup failures", async () => {
  vi.mocked(readDocuments).mockRejectedValue(Error("unavailable"));
  render(<App />);
  await screen.findByRole("alert");
  expect(screen.getByRole("alert").textContent).toContain(
    "Unable to open browser storage",
  );
});
