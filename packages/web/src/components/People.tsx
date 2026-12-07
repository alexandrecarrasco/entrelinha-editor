import { Bot, LogOut, Monitor, Moon, Sun } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { currentTheme, setTheme, subscribeTheme } from "../theme.js";
import { api, type Me } from "../api.js";
import { userColor } from "./colors.js";
import { AssistantDialog } from "./AssistantDialog.js";
import { Popover } from "./Popover.js";

export interface Person {
  id: string;
  /** "You" for the person looking. */
  name: string;
  /** Their own name, for initials. */
  realName: string;
  agent: boolean;
}

export function initials(name: string) {
  return name
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

/** A round badge for a person (initials) or an AI agent (a robot), in that user's colour. */
export function Avatar({
  id,
  name,
  agent = false,
  color,
  small = false,
  realName,
}: {
  id: string;
  name: string;
  realName?: string;
  agent?: boolean;
  color?: string;
  small?: boolean;
}) {
  return (
    <span
      className={`avatar${small ? " small" : ""}${agent ? " agent" : ""}`}
      style={{ background: color ?? userColor(id) }}
      title={name}
      aria-hidden="true"
    >
      {agent ? <Bot size={small ? 13 : 15} strokeWidth={2.2} /> : initials(realName ?? name)}
    </span>
  );
}

/** The signed-in person's avatar; opens a small menu with their name and Log out. */
export function AccountMenu({ me }: { me: Me }) {
  const [assistant, setAssistant] = useState(false);
  return (
    <>
    {assistant && <AssistantDialog onClose={() => setAssistant(false)} />}
    <Popover
      label={`Account: ${me.display_name}`}
      tip="Account"
      align="right"
      className="account-button"
      button={<Avatar id={me.id} name={me.display_name} />}
    >
      {(close) => (
        <div role="menu" aria-label="Account">
          <div className="account-who">
            <strong>{me.display_name}</strong>
            {me.email && <span className="meta">{me.email}</span>}
          </div>
          <ThemeChoice />
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => {
              close();
              setAssistant(true);
            }}
          >
            <span className="menu-icon">
              <Bot size={18} strokeWidth={2} aria-hidden="true" />
            </span>
            <span className="menu-label">Connect an AI assistant</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => void api("/api/auth/logout", { method: "POST" }).then(() => location.assign("/"))}
          >
            <span className="menu-icon">
              <LogOut size={18} strokeWidth={2} aria-hidden="true" />
            </span>
            <span className="menu-label">Log out</span>
          </button>
        </div>
      )}
    </Popover>
    </>
  );
}

const THEMES = [
  { key: "system", label: "System", icon: Monitor },
  { key: "light", label: "Light", icon: Sun },
  { key: "dark", label: "Dark", icon: Moon },
] as const;

function ThemeChoice() {
  const theme = useSyncExternalStore(subscribeTheme, currentTheme);
  return (
    <div className="theme-choice" role="group" aria-label="Appearance">
      {THEMES.map((t) => (
        <button key={t.key} type="button" className={theme === t.key ? "active" : ""} aria-pressed={theme === t.key} onClick={() => setTheme(t.key)}>
          <t.icon size={15} strokeWidth={2} aria-hidden="true" />
          {t.label}
        </button>
      ))}
    </div>
  );
}
