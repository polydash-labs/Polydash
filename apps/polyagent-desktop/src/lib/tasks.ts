import type { ApprovalDecision } from "./approvals";
import type { TaskRecord } from "./memory";
import { describeCron, routineDue } from "./routines";

/** Plain words for a saved task's schedule, matching the picker that created it. */
export function describeTaskSchedule(task: Pick<TaskRecord, "kind" | "cron" | "runAt">): string {
  if (task.kind === "background") return "Runs now, in the background";
  if (task.kind === "once") {
    if (task.runAt == null) return "Once, at a set time";
    return `Once, on ${new Date(task.runAt).toLocaleString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    })}`;
  }
  if (task.kind === "cron") return task.cron ? describeCron(task.cron) : "On a schedule";
  return "On a schedule";
}

/**
 * The desktop scheduler only starts rows whose runner is "local", and only
 * while this app (including the tray) is open. A future server-side runner on
 * the cloud computer would claim rows with runner "cloud" and write status
 * back into the same table. This process does not start those rows.
 */
export function taskDue(
  task: Pick<TaskRecord, "kind" | "status" | "enabled" | "cron" | "runAt" | "lastRunAt" | "runner">,
  now: Date,
): boolean {
  if (!task.enabled) return false;
  if (task.runner !== "local") return false;
  if (task.status === "running" || task.status === "waiting") return false;
  if (task.kind === "background") return task.status === "queued";
  if (task.kind === "once") {
    if (task.status !== "queued") return false;
    return task.runAt == null || task.runAt <= now.getTime();
  }
  if (task.kind === "cron") {
    if (!task.cron) return false;
    try {
      return routineDue({ cron: task.cron, lastRunAt: task.lastRunAt, enabled: true }, now);
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Background and scheduled runs use the same approval gate as chat.
 * Reads pass. Anything that needs approval waits in the dialog queue.
 * Nothing is pre-approved for a task.
 */
export function taskToolPolicy(decision: Pick<ApprovalDecision, "requiresApproval">): "allow" | "wait" {
  return decision.requiresApproval ? "wait" : "allow";
}
