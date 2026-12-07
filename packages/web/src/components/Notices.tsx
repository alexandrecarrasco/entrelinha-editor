import { X } from "lucide-react";
import { useSyncExternalStore } from "react";
import { currentNotices, dismiss, subscribeNotices } from "../notify.js";

export function Notices() {
  const notices = useSyncExternalStore(subscribeNotices, currentNotices);
  return (
    <div className="notices" role="status" aria-live="polite">
      {notices.map((n) => (
        <div key={n.id} className={`notice ${n.kind}`}>
          <span>{n.message}</span>
          <button type="button" aria-label="Dismiss" onClick={() => dismiss(n.id)}>
            <X size={14} strokeWidth={2.5} aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}
