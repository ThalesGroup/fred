// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { useProjectHasProcess } from "./useProjectHasProcess";

const query = vi.hoisted(() => ({
  answer: { isError: false } as { currentData?: unknown; isError: boolean; error?: unknown },
  args: vi.fn(),
}));
vi.mock("../../../slices/controlPlane/controlPlaneApiEnhancements", () => ({
  useProcessGetProjectQuery: (args: unknown, options: unknown) => {
    query.args(args, options);
    return query.answer;
  },
}));

let seen: ReturnType<typeof useProjectHasProcess> | undefined;
function Probe({ projectId }: { projectId?: string }) {
  seen = useProjectHasProcess(projectId);
  return null;
}
const probe = (projectId?: string) => {
  renderToStaticMarkup(<Probe projectId={projectId} />);
  return seen;
};

beforeEach(() => query.args.mockClear());

it("knows a project follows a process once the server answers with it", () => {
  query.answer = { isError: false };
  expect(probe("p1")).toEqual({ settled: false });
  query.answer = { isError: false, currentData: { applied_yaml: "" } };
  expect(probe("p1")).toEqual({ hasProcess: true, settled: true });
  expect(query.args).toHaveBeenLastCalledWith({ spaceId: "p1" }, { skip: false });
});

it("reads a 404 as no process, and another failure as settled but unknown", () => {
  query.answer = { isError: true, error: { status: 404, data: {} } };
  expect(probe("p1")).toEqual({ hasProcess: false, settled: true });
  query.answer = { isError: true, error: { status: 503, data: {} } };
  expect(probe("p1")).toEqual({ settled: true });
});

it("asks nothing without a project", () => {
  query.answer = { isError: false };
  probe();
  expect(query.args).toHaveBeenLastCalledWith({ spaceId: "" }, { skip: true });
});
