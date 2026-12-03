import { createContext, useContext, useEffect, useRef } from "react";

export interface ComposerAction {
  id: string;
  label: string;
  run: () => void;
  disabled?: boolean;
}

export const ComposerActionsContext = createContext<(actions: ComposerAction[]) => () => void>(() => () => {});

// A custom card can omit the composer. Publish its local commands only while it is mounted.
export function ComposerSettingsActions({ actions }: { actions: ComposerAction[] }) {
  const register = useContext(ComposerActionsContext);
  const current = useRef(actions);
  current.current = actions;
  const signature = JSON.stringify(actions.map(({ id, label, disabled }) => [id, label, !!disabled]));
  useEffect(() => register(current.current.map(({ id, label, disabled }) => ({
    id, label, disabled, run: () => current.current.find(action => action.id === id && !action.disabled)?.run(),
  }))), [register, signature]);
  return null;
}
