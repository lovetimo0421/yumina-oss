import { create } from "zustand";

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

interface InstallState {
  prompt: InstallPrompt | null;
  installed: boolean;
  dismissed: boolean;
}

const installedKey = "yumina.install.confirmed";

export const useAppInstall = create<InstallState>(() => ({
  prompt: null, installed: false, dismissed: false,
}));

export function confirmInstalled() {
  try { localStorage.setItem(installedKey, "1"); } catch { /* The current session still updates. */ }
  useAppInstall.setState({ installed: true, prompt: null });
}

export function dismissInstallCard() {
  useAppInstall.setState({ dismissed: true });
}

export function listenForAppInstall() {
  try {
    useAppInstall.setState({ installed: localStorage.getItem(installedKey) === "1" });
  } catch { /* Private browsing may disable storage. */ }
  if (matchMedia("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone) confirmInstalled();

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    // A new offer also lets a player install again after uninstalling.
    try { localStorage.removeItem(installedKey); } catch { /* Storage is optional. */ }
    useAppInstall.setState({ installed: false, prompt: event as InstallPrompt });
  });
  window.addEventListener("appinstalled", confirmInstalled);
  window.addEventListener("storage", (event) => {
    if (event.key === installedKey) useAppInstall.setState({ installed: event.newValue === "1" });
  });
}

export async function requestAppInstall() {
  const { prompt } = useAppInstall.getState();
  if (!prompt) return "manual";
  useAppInstall.setState({ prompt: null });
  try {
    await prompt.prompt();
    const { outcome } = await prompt.userChoice;
    if (outcome === "accepted") confirmInstalled();
    return outcome;
  } catch {
    return "manual";
  }
}
