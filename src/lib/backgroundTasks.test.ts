import { describe, expect, it } from "vitest";
import { clock, lastLine, readBackground, readTail, runningTasks, span, waitOf, type BackgroundState } from "./backgroundTasks";

const line = (event: object) => JSON.stringify(event);
const ASK = line({ type: "user", isReplay: true, uuid: "0", message: { content: [] } });
const SAID = line({ type: "user", isReplay: true, uuid: "1", message: { content: [] } });
const NOTE = line({ type: "user", isReplay: true, origin: { kind: "task-notification" }, message: { content: "…" } });
const CALL = line({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "pnpm test", run_in_background: true } }] } });
const LISTED = line({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "b1", task_type: "local_bash", description: "Pruebas" }] });
const STARTED = line({ type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "t1", description: "Pruebas", is_backgrounded: true, task_type: "local_bash" });
const FAILED = line({ type: "system", subtype: "task_notification", task_id: "b1", status: "failed", summary: "…" });
const NONE = line({ type: "system", subtype: "background_tasks_changed", tasks: [] });
const INIT = line({ type: "system", subtype: "init" });
const RESULT = line({ type: "result", is_error: false, result: "ok" });

const read = (lines: string[], from?: BackgroundState) => lines.reduce<BackgroundState | undefined>((state, raw, i) => readBackground(state, raw, (i + 1) * 1000), from);

describe("backgroundTasks", () => {
  it("follows a process from its call to its end, in the order the CLI prints it", () => {
    const waiting = read([INIT, ASK, CALL, LISTED, STARTED, RESULT])!;
    expect(waiting.tasks).toMatchObject([{ id: "b1", label: "Pruebas", command: "pnpm test", agent: false, status: "running", startedAt: 4000 }]);
    expect(waiting).toMatchObject({ settled: true, answers: 1, read: 0 });

    const talking = read([INIT, SAID], waiting)!;
    expect(talking).toMatchObject({ settled: false, read: 1 });
    expect(read([RESULT], talking)).toMatchObject({ settled: true, answers: 2 });

    const reporting = read([FAILED, NONE, INIT, NOTE], waiting)!;
    expect(reporting.tasks[0]).toMatchObject({ status: "failed", endedAt: 1000 });
    expect(reporting).toMatchObject({ settled: false, read: 0 });
    // Once it has settled, the last answer closes it too: nothing is being written any more.
    expect(read([RESULT], reporting)).toMatchObject({ settled: true, answers: 2 });
  });

  it("reads the engines the app speaks for (`beside.rs`) the same way", () => {
    const started = line({ type: "system", subtype: "task_started", task_id: "e1", description: "pnpm test", command: "pnpm test", task_type: "local_bash", is_backgrounded: true });
    const ended = line({ type: "system", subtype: "task_notification", task_id: "e1", status: "failed", duration_ms: 30000 });
    const waiting = read([started, RESULT])!;
    expect(waiting).toMatchObject({ settled: true, tasks: [{ id: "e1", command: "pnpm test", agent: false, status: "running" }] });
    expect(read([INIT, SAID, RESULT, ended, INIT, RESULT], waiting)).toMatchObject({ settled: true, read: 1, answers: 3, tasks: [{ status: "failed" }] });
  });

  it("an ordinary turn never settles, and a foreground command is not a process", () => {
    const foreground = line({ type: "system", subtype: "task_started", task_id: "c1", description: "ls", task_type: "local_bash" });
    expect(read([ASK, foreground, RESULT])).toMatchObject({ settled: false, followed: false, tasks: [] });
    expect(readBackground(undefined, '{"type":"assistant","message":{"content":[]}}', 1)).toBeUndefined();
  });

  it("a process the CLI stops listing is over", () => {
    expect(runningTasks(read([STARTED, NONE]))).toHaveLength(0);
  });

  it("its output is a sign of life, and moves the limit", () => {
    const state = readTail(read([STARTED, RESULT])!, "b1", "uno\ndos\n", 10_000);
    expect(lastLine(state.tasks[0])).toBe("dos");
    expect(waitOf(state, 1200, 10_000 + 3_000_000)).toMatchObject({ quiet: 3000, base: 3600, limit: 3600, left: 600, last: false });
    expect(waitOf(state, 1200, 10_000 + 3_400_000)).toMatchObject({ left: 200, last: true });
    expect(waitOf({ ...state, limitSecs: null }, 1200, 1e9)).toMatchObject({ limit: null, left: null, last: false });
    expect(waitOf(state, null, 1e9)).toMatchObject({ base: null, last: false });
    expect(waitOf(state, 60, 10_000)).toMatchObject({ limit: 180, lastCall: 45, last: false });
  });

  it("says times the way they are read", () => {
    expect([span(40), span(1140), span(3600), span(3900)]).toEqual(["40 s", "19 min", "1 h", "1 h 5 min"]);
    expect([clock(65), clock(3725)]).toEqual(["1:05", "1:02:05"]);
  });
});
