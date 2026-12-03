/** A notice belongs to one task. Only data from that task clears it. */
export function monitorStudioConnection(onChange: (recovering: boolean) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let visible = false;
  let closed = false;
  let offline = typeof navigator !== "undefined" && navigator.onLine === false;

  function show() {
    if (closed || visible) return;
    visible = true;
    onChange(true);
  }
  function waiting() {
    if (!closed && !visible && timer === undefined) timer = setTimeout(show, 2_000);
  }
  function received() {
    if (offline || closed) return;
    clearTimeout(timer);
    timer = undefined;
    if (visible) onChange(false);
    visible = false;
  }
  const onOffline = () => { offline = true; waiting(); };
  const onOnline = () => { offline = false; };
  window.addEventListener("offline", onOffline);
  window.addEventListener("online", onOnline);
  if (offline) waiting();
  return {
    waiting, received,
    failed() { if (offline) waiting(); else show(); },
    close() {
      closed = true;
      clearTimeout(timer);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    },
  };
}
