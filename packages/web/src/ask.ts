/** A yes/no question asked inside the page, instead of the browser's confirm box. */

export interface Question {
  title: string;
  body?: string;
  /** The label of the button that goes ahead. */
  confirm: string;
  /** Style the confirm button as destructive. */
  danger?: boolean;
  answer: (yes: boolean) => void;
}

let current: Question | null = null;
const listeners = new Set<() => void>();

export function ask(question: Omit<Question, "answer">): Promise<boolean> {
  current?.answer(false);
  return new Promise((resolve) => {
    current = {
      ...question,
      answer(yes) {
        current = null;
        for (const listener of listeners) listener();
        resolve(yes);
      },
    };
    for (const listener of listeners) listener();
  });
}

export function subscribeQuestion(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const currentQuestion = () => current;
