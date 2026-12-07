/** Short messages shown at the bottom of the page for a few seconds, instead of alert boxes. */

export interface Notice {
  id: number;
  message: string;
  kind: "info" | "error";
}

let notices: Notice[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function notify(message: string, kind: Notice["kind"] = "info") {
  const notice = { id: nextId++, message, kind };
  notices = [...notices.slice(-2), notice];
  emit();
  setTimeout(() => dismiss(notice.id), kind === "error" ? 7000 : 4000);
}

export function dismiss(id: number) {
  if (!notices.some((n) => n.id === id)) return;
  notices = notices.filter((n) => n.id !== id);
  emit();
}

export function subscribeNotices(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const currentNotices = () => notices;
