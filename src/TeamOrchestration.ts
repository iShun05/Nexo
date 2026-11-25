/**
 * Small UI-side controller for a provider/team run.
 *
 * The backend owns execution and emits checkpoint/activity events; this
 * module keeps the controls and event projection consistent without allowing
 * the UI to invent or mutate stage results.
 */

export type TeamCheckpoint = {
  id: string;
  label: string;
  state: "paused" | "resumed";
};

export type TeamStageState = {
  id: string;
  label: string;
  status: "pending" | "running" | "done" | "error" | "paused" | "skipped";
};

export type TeamRunSnapshot = {
  threadId: string;
  paused: boolean;
  cancelled: boolean;
  stages: TeamStageState[];
  checkpoint?: TeamCheckpoint;
};

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

export function createTeamRunController(
  invoke: Invoke,
  threadId: string,
  onChange: (snapshot: TeamRunSnapshot) => void,
) {
  const snapshot: TeamRunSnapshot = {
    threadId,
    paused: false,
    cancelled: false,
    stages: [],
  };

  const publish = () => onChange({ ...snapshot, stages: snapshot.stages.map((stage) => ({ ...stage })) });

  return {
    snapshot: () => ({ ...snapshot, stages: snapshot.stages.map((stage) => ({ ...stage })) }),
    consume(event: {
      threadId?: string;
      kind?: string;
      id?: string;
      label?: string;
      state?: TeamCheckpoint["state"];
      cancelled?: boolean;
      activity?: { id?: string; label?: string; status?: string; category?: string };
    }) {
      if (event.threadId && event.threadId !== threadId) return;
      if (event.kind === "checkpoint" && event.id && event.label && event.state) {
        snapshot.paused = event.state === "paused";
        snapshot.checkpoint = { id: event.id, label: event.label, state: event.state };
        publish();
        return;
      }
      if (event.kind === "done") {
        snapshot.cancelled = event.cancelled === true;
        publish();
        return;
      }
      if (event.kind !== "activity" || !event.activity?.id) return;
      const activity = event.activity;
      const id = event.activity.id;
      const status = ["running", "done", "error", "paused", "skipped"].includes(activity.status || "")
        ? (activity.status as TeamStageState["status"])
        : "pending";
      const index = snapshot.stages.findIndex((stage) => stage.id === activity.id);
      const stage: TeamStageState = { id, label: activity.label || id, status };
      if (index < 0) snapshot.stages.push(stage);
      else snapshot.stages[index] = { ...snapshot.stages[index], ...stage };
      publish();
    },
    pause: () => invoke<void>("provider_pause", { threadId }),
    resume: () => invoke<void>("provider_resume", { threadId }),
    cancel: () => invoke<void>("provider_cancel", { threadId }),
  };
}
