import { create } from "zustand";

/**
 * A room of a card's own that asks for a password, reached from the platform
 * (an invite, 好友在玩 · 加入): the platform asks for it, once per try, and
 * passes it to the join. Resolves null when the player backs out.
 */
interface RoomPasswordState {
  /** `id`: one per question, so the field starts empty each time. */
  ask: { id: number; wrong: boolean; resolve: (password: string | null) => void } | null;
}

let passwordAsks = 0;

export const useRoomPassword = create<RoomPasswordState>()(() => ({ ask: null }));

export function askRoomPassword(wrong: boolean): Promise<string | null> {
  return new Promise((resolve) => {
    useRoomPassword.getState().ask?.resolve(null);
    useRoomPassword.setState({ ask: { id: ++passwordAsks, wrong, resolve } });
  });
}

export function answerRoomPassword(password: string | null): void {
  const ask = useRoomPassword.getState().ask;
  useRoomPassword.setState({ ask: null });
  ask?.resolve(password);
}
