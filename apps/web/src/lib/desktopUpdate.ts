// The desktop app's updates in the window: state and buttons come from the
// main process (apps/desktop/src/updates.ts). In a plain browser there is no
// bridge — the core is updated where it runs, not from a beltpack.
import { useSyncExternalStore } from "react";
import type { DesktopUpdateState } from "@broadcast/shared";

export interface DesktopUpdateBridge {
  get(): Promise<DesktopUpdateState>;
  check(): Promise<void>;
  download(): Promise<void>;
  cancel(): Promise<void>;
  install(): Promise<void>;
  page(): Promise<void>;
  onState(handler: (state: DesktopUpdateState) => void): () => void;
  onOpen(handler: () => void): () => void;
}

export const updateBridge = window.intercomDesktop?.updates;

let update: DesktopUpdateState | null = null;
let open = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

if (updateBridge) {
  const take = (state: DesktopUpdateState) => {
    update = state;
    emit();
  };
  updateBridge.onState(take);
  updateBridge.onOpen(() => showUpdate(true));
  void updateBridge.get().then(take);
}

export function showUpdate(show: boolean): void {
  open = show;
  emit();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export const useUpdate = () => useSyncExternalStore(subscribe, () => update);
export const useUpdateOpen = () => useSyncExternalStore(subscribe, () => open);
