import { useEffect, useSyncExternalStore } from "react";
import { currentQuestion, subscribeQuestion } from "../ask.js";

export function AskDialog() {
  const question = useSyncExternalStore(subscribeQuestion, currentQuestion);
  useEffect(() => {
    if (!question) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") question.answer(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [question]);
  if (!question) return null;
  return (
    <div className="dialog-backdrop" onClick={() => question.answer(false)}>
      <div className="dialog ask" role="alertdialog" aria-modal="true" aria-label={question.title} onClick={(e) => e.stopPropagation()}>
        <h2>{question.title}</h2>
        {question.body && <p className="meta">{question.body}</p>}
        <div className="actions">
          <button type="button" onClick={() => question.answer(false)}>
            Cancel
          </button>
          <button type="button" autoFocus className={question.danger ? "primary danger" : "primary"} onClick={() => question.answer(true)}>
            {question.confirm}
          </button>
        </div>
      </div>
    </div>
  );
}
